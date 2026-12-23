#!/usr/bin/env python3
"""Generate the bundled example textures (deterministic, stdlib only).

Run: python3 tools/make_textures.py
Writes PNGs into examples/textures/.
"""
import os
import random
import struct
import zlib

OUT = os.path.join(os.path.dirname(__file__), "..", "examples", "textures")


def write_png(path, w, h, pixels):
    """pixels: list of rows, each row a list of (r,g,b,a) tuples."""
    raw = b""
    for row in pixels:
        raw += b"\x00" + b"".join(bytes(p) for p in row)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
    print("wrote", path)


def stone(w=16, h=16, seed=7):
    rng = random.Random(seed)
    rows = []
    for y in range(h):
        row = []
        for x in range(w):
            base = 118 + rng.randint(-16, 16)
            if (x * 7 + y * 13) % 29 == 0:
                base -= 34
            if (x + y * 3) % 17 == 0:
                base += 18
            row.append((base, base, base + 4, 255))
        rows.append(row)
    return rows


def planks(w, h, seed=11):
    rng = random.Random(seed)
    rows = []
    for y in range(h):
        row = []
        band = (y // 4) % 2
        for x in range(w):
            base = 156 + band * 14 + rng.randint(-9, 9)
            if y % 4 == 3:
                base -= 52  # plank groove
            seam = (x + band * 8) % 16
            if seam == 0:
                base -= 40
            row.append((base, int(base * 0.72), int(base * 0.42), 255))
        rows.append(row)
    return rows


def frame(rows, x0, y0, w, h, color=(92, 62, 34, 255), t=2):
    for y in range(y0, y0 + h):
        for x in range(x0, x0 + w):
            if x < x0 + t or x >= x0 + w - t or y < y0 + t or y >= y0 + h - t:
                if 0 <= y < len(rows) and 0 <= x < len(rows[0]):
                    rows[y][x] = color


def crate_tex(w=64, h=64):
    rows = planks(w, h)
    # Body cube [14,14,14] box-UV rects at uv (0,0)
    rects = [(14, 0, 14, 14), (28, 0, 14, 14), (0, 14, 14, 14),
             (14, 14, 14, 14), (28, 14, 14, 14), (42, 14, 14, 14)]
    for (x, y, rw, rh) in rects:
        frame(rows, x, y, rw, rh)
    # Lid top rect at (32,32,16,16)
    frame(rows, 32, 32, 16, 16, t=2)
    return rows


def main():
    os.makedirs(OUT, exist_ok=True)
    write_png(os.path.join(OUT, "stone.png"), 16, 16, stone())
    write_png(os.path.join(OUT, "planks.png"), 64, 32, planks(64, 32))
    write_png(os.path.join(OUT, "crate.png"), 64, 64, crate_tex())


if __name__ == "__main__":
    main()
