"""Génère build/icon.png (512×512) : icône originale de l'application, sans dépendance externe.

Fond bleu arrondi, écran blanc stylisé et curseur. Relancer après modification :
    python apps/desktop/scripts/make-icon.py
"""

import struct
import zlib
from pathlib import Path

SIZE = 512
BG = (37, 99, 235)
WHITE = (255, 255, 255)
SCREEN = (219, 234, 254)


def inside_rounded(x: float, y: float, x0: float, y0: float, x1: float, y1: float, r: float) -> bool:
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


# Pointeur de souris classique (coordonnées unitaires), placé en bas à droite de l'écran.
ARROW = [(0, 0), (0, 17), (4, 13), (7, 20), (9.5, 19), (6.5, 12), (12, 12)]


def inside_polygon(x: float, y: float, poly) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def arrow(scale: float, ox: float, oy: float):
    return [(ox + px * scale, oy + py * scale) for px, py in ARROW]


CURSOR = arrow(10, 300, 236)
# Liseré d'épaisseur constante : tout point à moins de 12 px du pointeur.
RING = [(12 * dx, 12 * dy) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (0.7, 0.7), (-0.7, 0.7), (0.7, -0.7), (-0.7, -0.7))]


def pixel(x: float, y: float):
    if not inside_rounded(x, y, 16, 16, 496, 496, 112):
        return None
    # Curseur au premier plan, avec un liseré bleu pour le détacher de l'écran.
    if inside_polygon(x, y, CURSOR):
        return WHITE
    if any(inside_polygon(x + dx, y + dy, CURSOR) for dx, dy in RING):
        return BG
    # Écran : cadre blanc, dalle claire, pied.
    if inside_rounded(x, y, 88, 112, 424, 344, 28):
        return SCREEN if inside_rounded(x, y, 112, 136, 400, 320, 12) else WHITE
    if 226 <= x <= 286 and 344 <= y <= 392:
        return WHITE
    if inside_rounded(x, y, 176, 384, 336, 408, 12):
        return WHITE
    return BG


def main() -> None:
    rows = []
    for j in range(SIZE):
        row = bytearray([0])
        for i in range(SIZE):
            # Suréchantillonnage 2×2 pour adoucir les bords.
            acc = [0, 0, 0, 0]
            for dx in (0.25, 0.75):
                for dy in (0.25, 0.75):
                    c = pixel(i + dx, j + dy)
                    if c is not None:
                        acc[0] += c[0]
                        acc[1] += c[1]
                        acc[2] += c[2]
                        acc[3] += 255
            n = acc[3] // 255
            row += bytes((acc[0] // n, acc[1] // n, acc[2] // n, acc[3] // 4) if n else (0, 0, 0, 0))
        rows.append(bytes(row))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF)

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', SIZE, SIZE, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(b''.join(rows), 9))
    png += chunk(b'IEND', b'')
    out = Path(__file__).resolve().parent.parent / 'build' / 'icon.png'
    out.write_bytes(png)
    print(f'Icône écrite : {out}')


if __name__ == '__main__':
    main()
