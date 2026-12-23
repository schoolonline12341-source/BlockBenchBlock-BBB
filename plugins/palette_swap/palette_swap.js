// BBB-native clean-room reimplementation of the *idea* of Blockbench's
// "Palette Swap" plugin (upstream by Cmetanochkaa / Cmetanochka
// Creations): recolours a whole family of shades at once.
// No upstream code was copied (licences differ; BBB is MIT).
//
// Texture shape (BBB-wide convention): {width, height, data} with RGBA
// bytes (Uint8Array / Uint8ClampedArray / plain array accepted; a fresh
// Uint8Array is returned, the input is never mutated).
// An AI agent may use this only with the requester's consent — see
// plugins/README.md ("AI consent rule").

const parseHex = (hex) => {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || ''));
  if (!m) throw new Error(`bad colour "${hex}" (expected #RRGGBB)`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function checkTexture(tex) {
  if (!tex || !(tex.width > 0) || !(tex.height > 0) || !tex.data || tex.data.length < tex.width * tex.height * 4) {
    throw new Error('expected a texture {width, height, data: RGBA bytes}');
  }
  return { width: tex.width, height: tex.height, data: Uint8Array.from(tex.data) };
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx ? d / mx : 0, mx];
}

function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let rgb = [0, 0, 0];
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map((n) => Math.round((n + m) * 255));
}

export default {
  id: 'palette_swap',
  title: 'Palette Swap',
  version: '1.0.0',
  group: 'Nice for textures',
  description: 'Recolours a whole family of shades at once (exact colour map + hue/saturation/value shift).',
  upstream: { author: 'Cmetanochkaa (Cmetanochka Creations)', url: 'https://github.com/JannisX11/blockbench-plugins/tree/master/plugins/palette_swap' },
  actions: [
    {
      id: 'swapColors',
      title: 'Swap exact colours',
      kind: 'texture',
      description: 'params.map maps "#RRGGBB" -> "#RRGGBB"; every pixel with that exact RGB (alpha preserved, unless the pixel is fully transparent) is recoloured. Unmapped colours are untouched.',
      params: { map: {} },
      run(input, params = {}) {
        const tex = checkTexture(input && input.texture);
        const map = new Map();
        for (const [from, to] of Object.entries(params.map || {})) {
          map.set(parseHex(from).join(','), parseHex(to));
        }
        if (!map.size) throw new Error('swapColors needs params.map with at least one entry, e.g. {"#7a5c3e": "#3e7a5c"}');
        const counts = {};
        for (let i = 0; i < tex.data.length; i += 4) {
          if (tex.data[i + 3] === 0) continue;
          const key = `${tex.data[i]},${tex.data[i + 1]},${tex.data[i + 2]}`;
          const to = map.get(key);
          if (!to) continue;
          tex.data[i] = to[0]; tex.data[i + 1] = to[1]; tex.data[i + 2] = to[2];
          counts[key] = (counts[key] || 0) + 1;
        }
        const total = Object.values(counts).reduce((a, b) => a + b, 0);
        return {
          texture: tex,
          report: { pixelsChanged: total, perColor: counts },
          summary: `Palette swap recoloured ${total} pixel(s) across ${Object.keys(counts).length} colour(s)`,
        };
      },
    },
    {
      id: 'shiftHsv',
      title: 'Shift hue/saturation/value',
      kind: 'texture',
      description: 'Rotate every opaque pixel by params.hue degrees (0..360), multiply saturation by params.saturation and value by params.value, in HSV space. Whole-family recolour without an exact map.',
      params: { hue: 180, saturation: 1, value: 1 },
      run(input, params = {}) {
        const tex = checkTexture(input && input.texture);
        const p = { hue: 180, saturation: 1, value: 1, ...params };
        let changed = 0;
        for (let i = 0; i < tex.data.length; i += 4) {
          if (tex.data[i + 3] === 0) continue;
          const [h, s, v] = rgbToHsv(tex.data[i], tex.data[i + 1], tex.data[i + 2]);
          const [r, g, b] = hsvToRgb(h + p.hue, Math.min(1, Math.max(0, s * p.saturation)), Math.min(1, Math.max(0, v * p.value)));
          if (r !== tex.data[i] || g !== tex.data[i + 1] || b !== tex.data[i + 2]) changed++;
          tex.data[i] = r; tex.data[i + 1] = g; tex.data[i + 2] = b;
        }
        return {
          texture: tex,
          report: { hue: p.hue, saturation: p.saturation, value: p.value, pixelsChanged: changed },
          summary: `HSV shift (hue ${p.hue}, saturation x${p.saturation}, value x${p.value}) changed ${changed} pixel(s)`,
        };
      },
    },
  ],
};
