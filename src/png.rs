//! PNG encode/decode + DEFLATE inflate — std-only.
//!
//! Encoding uses stored (uncompressed) DEFLATE blocks inside a zlib stream:
//! slightly larger files, but zero compression code and deterministic output.
//! Decoding implements full DEFLATE (stored/fixed/dynamic Huffman) plus PNG
//! unfiltering for 8/16-bit grey, RGB, palette, grey+alpha and RGBA images.
//! Interlaced (Adam7) images are rejected with a clear error.

#[derive(Clone, Debug, PartialEq)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    /// RGBA8, row-major, `width * height * 4` bytes.
    pub data: Vec<u8>,
}

// ------------------------------------------------------------------ CRC32 --
fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    crc ^ 0xFFFF_FFFF
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b): (u32, u32) = (1, 0);
    for chunk in data.chunks(5552) {
        for &x in chunk {
            a += x as u32;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}

// ----------------------------------------------------------------- encode --
fn chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

pub fn encode(img: &Image) -> Vec<u8> {
    let mut raw_data: Vec<u8> = Vec::with_capacity((img.width as usize * 4 + 1) * img.height as usize);
    let stride = img.width as usize * 4;
    for y in 0..img.height as usize {
        raw_data.push(0); // filter: none
        raw_data.extend_from_slice(&img.data[y * stride..(y + 1) * stride]);
    }
    // zlib stream of stored blocks
    let mut zlib: Vec<u8> = vec![0x78, 0x01];
    if raw_data.is_empty() {
        zlib.push(1);
        zlib.extend_from_slice(&0u16.to_le_bytes());
        zlib.extend_from_slice(&0xFFFFu16.to_le_bytes());
    } else {
        let mut chunks = raw_data.chunks(65535).peekable();
        while let Some(c) = chunks.next() {
            let last = chunks.peek().is_none();
            zlib.push(if last { 1 } else { 0 });
            let len = c.len() as u16;
            zlib.extend_from_slice(&len.to_le_bytes());
            zlib.extend_from_slice(&(!len).to_le_bytes());
            zlib.extend_from_slice(c);
        }
    }
    zlib.extend_from_slice(&adler32(&raw_data).to_be_bytes());

    let mut out: Vec<u8> = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&img.width.to_be_bytes());
    ihdr.extend_from_slice(&img.height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &zlib);
    chunk(&mut out, b"IEND", &[]);
    out
}

// ------------------------------------------------------------------ inflate --
struct BitReader<'a> {
    data: &'a [u8],
    byte_pos: usize,
    bit_buf: u32,
    bit_len: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        BitReader { data, byte_pos: 0, bit_buf: 0, bit_len: 0 }
    }
    fn bits(&mut self, n: u32) -> Result<u32, String> {
        while self.bit_len < n {
            let b = *self.data.get(self.byte_pos).ok_or("unexpected end of deflate stream")?;
            self.byte_pos += 1;
            self.bit_buf |= (b as u32) << self.bit_len;
            self.bit_len += 8;
        }
        let v = self.bit_buf & ((1u32 << n) - 1);
        self.bit_buf >>= n;
        self.bit_len -= n;
        Ok(v)
    }
    fn align_byte(&mut self) {
        let drop = self.bit_len % 8;
        self.bit_buf >>= drop;
        self.bit_len -= drop;
    }
    fn byte(&mut self) -> Result<u8, String> {
        self.align_byte();
        self.bits(8).map(|v| v as u8)
    }
}

struct Huffman {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl Huffman {
    fn new(lengths: &[u8]) -> Huffman {
        let mut counts = [0u16; 16];
        for &l in lengths {
            counts[l as usize] += 1;
        }
        counts[0] = 0;
        let mut offs = [0u16; 16];
        for i in 1..16 {
            offs[i] = offs[i - 1] + counts[i - 1];
        }
        let mut symbols = vec![0u16; lengths.len()];
        for (sym, &l) in lengths.iter().enumerate() {
            if l != 0 {
                symbols[offs[l as usize] as usize] = sym as u16;
                offs[l as usize] += 1;
            }
        }
        Huffman { counts, symbols }
    }
    fn decode(&self, br: &mut BitReader) -> Result<u16, String> {
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: i32 = 0;
        for len in 1..16 {
            code |= br.bits(1)? as i32;
            let count = self.counts[len] as i32;
            if code - count < first {
                return Ok(self.symbols[(index + (code - first)) as usize]);
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("invalid huffman code in deflate stream".to_string())
    }
}

const LENGTH_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LENGTH_EXTRA: [u32; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u32; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

pub fn inflate(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut br = BitReader::new(data);
    let mut out: Vec<u8> = Vec::new();
    loop {
        let bfinal = br.bits(1)?;
        let btype = br.bits(2)?;
        match btype {
            0 => {
                br.align_byte();
                let len = (br.byte()? as usize) | ((br.byte()? as usize) << 8);
                let _nlen = (br.byte()? as usize) | ((br.byte()? as usize) << 8);
                for _ in 0..len {
                    out.push(br.byte()?);
                }
            }
            1 | 2 => {
                let (lit, dist) = if btype == 1 {
                    let mut ll = [0u8; 288];
                    for (i, v) in ll.iter_mut().enumerate() {
                        *v = match i {
                            0..=143 => 8,
                            144..=255 => 9,
                            256..=279 => 7,
                            _ => 8,
                        };
                    }
                    (Huffman::new(&ll), Huffman::new(&[5u8; 30]))
                } else {
                    let hlit = br.bits(5)? as usize + 257;
                    let hdist = br.bits(5)? as usize + 1;
                    let hclen = br.bits(4)? as usize + 4;
                    const ORDER: [usize; 19] = [
                        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
                    ];
                    let mut clen = [0u8; 19];
                    for i in 0..hclen {
                        clen[ORDER[i]] = br.bits(3)? as u8;
                    }
                    let cl_decoder = Huffman::new(&clen);
                    let total = hlit + hdist;
                    let mut lengths = vec![0u8; total];
                    let mut i = 0;
                    while i < total {
                        let sym = cl_decoder.decode(&mut br)?;
                        match sym {
                            0..=15 => {
                                lengths[i] = sym as u8;
                                i += 1;
                            }
                            16 => {
                                if i == 0 {
                                    return Err("repeat with no previous length".to_string());
                                }
                                let prev = lengths[i - 1];
                                let rep = 3 + br.bits(2)? as usize;
                                for _ in 0..rep {
                                    if i >= total {
                                        return Err("length overflow in dynamic block".to_string());
                                    }
                                    lengths[i] = prev;
                                    i += 1;
                                }
                            }
                            17 => {
                                let rep = 3 + br.bits(3)? as usize;
                                i += rep;
                            }
                            18 => {
                                let rep = 11 + br.bits(7)? as usize;
                                i += rep;
                            }
                            _ => return Err("bad code-length symbol".to_string()),
                        }
                    }
                    if i > total {
                        return Err("code lengths overflow".to_string());
                    }
                    (
                        Huffman::new(&lengths[..hlit]),
                        Huffman::new(&lengths[hlit..]),
                    )
                };
                loop {
                    let sym = lit.decode(&mut br)?;
                    match sym {
                        0..=255 => out.push(sym as u8),
                        256 => break,
                        257..=285 => {
                            let idx = (sym - 257) as usize;
                            let len = LENGTH_BASE[idx] as usize + br.bits(LENGTH_EXTRA[idx])? as usize;
                            let dsym = dist.decode(&mut br)? as usize;
                            if dsym > 29 {
                                return Err("bad distance symbol".to_string());
                            }
                            let distance = DIST_BASE[dsym] as usize + br.bits(DIST_EXTRA[dsym])? as usize;
                            if distance > out.len() {
                                return Err("deflate distance too far back".to_string());
                            }
                            let start = out.len() - distance;
                            for k in 0..len {
                                let b = out[start + k];
                                out.push(b);
                            }
                        }
                        _ => return Err("bad literal/length symbol".to_string()),
                    }
                }
            }
            _ => return Err("reserved deflate block type".to_string()),
        }
        if bfinal == 1 {
            break;
        }
    }
    Ok(out)
}

// ----------------------------------------------------------------- decode --
fn paeth(a: i32, b: i32, c: i32) -> u8 {
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

pub fn decode(bytes: &[u8]) -> Result<Image, String> {
    if bytes.len() < 8 || bytes[0..8] != [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return Err("not a PNG file".to_string());
    }
    let mut pos = 8usize;
    let (mut w, mut h) = (0u32, 0u32);
    let (mut bit_depth, mut color_type, mut interlace) = (8u8, 6u8, 0u8);
    let mut palette: Vec<[u8; 3]> = Vec::new();
    let mut trns: Vec<u8> = Vec::new();
    let mut idat: Vec<u8> = Vec::new();
    let mut seen_ihdr = false;
    while pos + 8 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let tag = &bytes[pos + 4..pos + 8];
        let start = pos + 8;
        let end = start + len;
        if end + 4 > bytes.len() {
            return Err("truncated PNG chunk".to_string());
        }
        let data = &bytes[start..end];
        match tag {
            b"IHDR" => {
                if len < 13 {
                    return Err("short IHDR".to_string());
                }
                w = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
                h = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
                bit_depth = data[8];
                color_type = data[9];
                interlace = data[12];
                seen_ihdr = true;
            }
            b"PLTE" => {
                for c in data.chunks(3) {
                    if c.len() == 3 {
                        palette.push([c[0], c[1], c[2]]);
                    }
                }
            }
            b"tRNS" => trns = data.to_vec(),
            b"IDAT" => idat.extend_from_slice(data),
            b"IEND" => break,
            _ => {}
        }
        pos = end + 4;
    }
    if !seen_ihdr || w == 0 || h == 0 {
        return Err("PNG missing IHDR".to_string());
    }
    if interlace != 0 {
        return Err("interlaced (Adam7) PNGs are not supported".to_string());
    }
    if idat.len() < 2 {
        return Err("PNG missing IDAT".to_string());
    }
    if idat[0] & 0x0F != 8 {
        return Err("unsupported zlib compression method".to_string());
    }
    let raw = inflate(&idat[2..])?;

    let channels: usize = match color_type {
        0 => 1,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        other => return Err(format!("unsupported PNG color type {}", other)),
    };
    let row_bytes = ((w as usize * channels * bit_depth as usize) + 7) / 8;
    let bpp = ((channels * bit_depth as usize) + 7) / 8;
    let expected = (row_bytes + 1) * h as usize;
    if raw.len() < expected {
        return Err(format!("PNG pixel data too short ({} < {})", raw.len(), expected));
    }

    // Unfilter into `unfiltered`
    let mut unfiltered = vec![0u8; row_bytes * h as usize];
    for y in 0..h as usize {
        let filter = raw[y * (row_bytes + 1)];
        let row_start = y * (row_bytes + 1) + 1;
        for x in 0..row_bytes {
            let val = raw[row_start + x] as i32;
            let left = if x >= bpp {
                unfiltered[y * row_bytes + x - bpp] as i32
            } else {
                0
            };
            let up = if y > 0 { unfiltered[(y - 1) * row_bytes + x] as i32 } else { 0 };
            let up_left = if y > 0 && x >= bpp {
                unfiltered[(y - 1) * row_bytes + x - bpp] as i32
            } else {
                0
            };
            let recon = match filter {
                0 => val,
                1 => val + left,
                2 => val + up,
                3 => val + (left + up) / 2,
                4 => val + paeth(left, up, up_left) as i32,
                other => return Err(format!("unknown PNG filter {}", other)),
            };
            unfiltered[y * row_bytes + x] = (recon & 0xFF) as u8;
        }
    }

    // Convert to RGBA8
    let mut out = vec![0u8; w as usize * h as usize * 4];
    let sample = |row: usize, idx: usize| -> u8 {
        // idx = sample index within row (per channel accounting done by caller)
        let bit = idx * bit_depth as usize;
        let byte = unfiltered[row * row_bytes + bit / 8];
        if bit_depth == 8 {
            byte
        } else if bit_depth == 16 {
            byte // high byte (big-endian samples): first byte is most significant
        } else {
            // sub-byte depths 1/2/4
            let shift = 8 - bit_depth as usize - (bit % 8);
            let mask = ((1u16 << bit_depth) - 1) as u8;
            let v = (byte >> shift) & mask;
            // scale up to 8-bit range
            let max: u16 = (1u16 << bit_depth) - 1;
            ((v as u16 * 255) / max) as u8
        }
    };
    let sample_raw = |row: usize, idx: usize| -> u16 {
        // returns the unscaled sample value (for palette indices)
        let bit = idx * bit_depth as usize;
        let byte = unfiltered[row * row_bytes + bit / 8];
        if bit_depth == 8 {
            byte as u16
        } else if bit_depth == 16 {
            ((byte as u16) << 8) | unfiltered[row * row_bytes + bit / 8 + 1] as u16
        } else {
            let shift = 8 - bit_depth as usize - (bit % 8);
            let mask = ((1u16 << bit_depth) - 1) as u8;
            ((byte >> shift) & mask) as u16
        }
    };
    for y in 0..h as usize {
        for x in 0..w as usize {
            let dst = (y * w as usize + x) * 4;
            match color_type {
                0 => {
                    let g = sample(y, x);
                    out[dst] = g;
                    out[dst + 1] = g;
                    out[dst + 2] = g;
                    out[dst + 3] = 255;
                }
                2 => {
                    out[dst] = sample(y, x * 3);
                    out[dst + 1] = sample(y, x * 3 + 1);
                    out[dst + 2] = sample(y, x * 3 + 2);
                    out[dst + 3] = 255;
                }
                3 => {
                    let idx = sample_raw(y, x) as usize;
                    let c = palette.get(idx).copied().unwrap_or([255, 0, 255]);
                    out[dst] = c[0];
                    out[dst + 1] = c[1];
                    out[dst + 2] = c[2];
                    out[dst + 3] = if idx < trns.len() { trns[idx] } else { 255 };
                }
                4 => {
                    let g = sample(y, x * 2);
                    out[dst] = g;
                    out[dst + 1] = g;
                    out[dst + 2] = g;
                    out[dst + 3] = sample(y, x * 2 + 1);
                }
                _ => {
                    out[dst] = sample(y, x * 4);
                    out[dst + 1] = sample(y, x * 4 + 1);
                    out[dst + 2] = sample(y, x * 4 + 2);
                    out[dst + 3] = sample(y, x * 4 + 3);
                }
            }
        }
    }
    Ok(Image { width: w, height: h, data: out })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inflate_dynamic_fixture() {
        // zlib raw-deflate (dynamic Huffman) produced by Python zlib level 9.
        let comp = crate::base64::decode(
            "FchJDoAgEATAr/QHTNyX6/xEmI4kIiQDF3+v3ColMftbmHyQpk5E4Kj2G64NLuaH1V4EnhpZCoxJaTRUlop+GKd5Wbf9+AA=",
        )
        .unwrap();
        let out = inflate(&comp).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "BlockBenchBlock-BBB bedrock block geometry headless renderer test 0123456789"
        );
    }

    #[test]
    fn decode_filtered_png_fixture() {
        // 4x2 RGBA PNG (filter Sub on row 1) produced by Python.
        let png = crate::base64::decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAHUlEQVR42mP4z8DwHwwZ/oMBI5eI3H85OTkGGAYABxcMQSMX4LYAAAAASUVORK5CYII=",
        )
        .unwrap();
        let img = decode(&png).unwrap();
        assert_eq!((img.width, img.height), (4, 2));
        // row 1, pixel 2 was (70,80,90,255)
        let i = (1 * 4 + 2) * 4;
        assert_eq!(&img.data[i..i + 4], &[70, 80, 90, 255]);
        // row 0, pixel 3 was white
        let i = 3 * 4;
        assert_eq!(&img.data[i..i + 4], &[255, 255, 255, 255]);
    }

    #[test]
    fn encode_decode_roundtrip() {
        let img = Image {
            width: 3,
            height: 2,
            data: vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 40, 50, 60, 70, 80,
                90, 100, 110, 120,
            ],
        };
        let back = decode(&encode(&img)).unwrap();
        assert_eq!(back, img);
    }
}
