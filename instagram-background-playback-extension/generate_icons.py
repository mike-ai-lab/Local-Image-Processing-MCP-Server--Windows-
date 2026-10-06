"""
Generate minimal PNG icons for the extension.
Run once: python generate_icons.py
Requires no third-party packages — uses only stdlib struct + zlib.
"""
import struct, zlib, os

def make_png(size, r, g, b):
    """Return raw bytes of a solid-colour PNG at the given square size."""
    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)  # 8-bit RGB
    row = b'\x00' + bytes([r, g, b]) * size
    raw = row * size
    idat = zlib.compress(raw)

    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', ihdr)
        + chunk(b'IDAT', idat)
        + chunk(b'IEND', b'')
    )

icons_dir = os.path.join(os.path.dirname(__file__), 'icons')
os.makedirs(icons_dir, exist_ok=True)

for size in (16, 48, 128):
    path = os.path.join(icons_dir, f'icon{size}.png')
    # Instagram-ish purple/gradient approximation: solid #833AB4
    with open(path, 'wb') as f:
        f.write(make_png(size, 0x83, 0x3A, 0xB4))
    print(f'Created {path}')

print('Icons generated.')
