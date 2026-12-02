"""Génère les icônes PNG de la PWA sans dépendance (stdlib). Usage : uv run app/tools/make_icons.py"""

import struct
import zlib
from pathlib import Path

OUT = Path(__file__).parent.parent / "web" / "icons"
BG = (0x1E, 0x1B, 0x2E)
CARD = (0x8B, 0x7C, 0xF6)
LINE = (0xEC, 0xE9, 0xF6)


def pixel(x, y, n):
    """Fond sombre, carte violette centrée (zone sûre maskable), deux lignes de texte stylisées."""
    u, v = x / n, y / n
    if 0.25 <= u <= 0.75 and 0.3 <= v <= 0.7:
        if 0.33 <= u <= 0.67 and 0.42 <= v <= 0.46:
            return LINE
        if 0.33 <= u <= 0.58 and 0.53 <= v <= 0.57:
            return LINE
        return CARD
    return BG


def png(n):
    rows = b"".join(b"\x00" + bytes(c for x in range(n) for c in pixel(x, y, n)) for y in range(n))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    ihdr = struct.pack(">IIBBBBB", n, n, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (180, 192, 512):
        (OUT / f"icon-{size}.png").write_bytes(png(size))
        print(f"icons/icon-{size}.png")
