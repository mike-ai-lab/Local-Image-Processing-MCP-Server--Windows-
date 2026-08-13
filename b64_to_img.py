"""
b64_to_img.py - Convert a base64 string (from a file) to an image.

Usage:
    python b64_to_img.py <input_b64_file> [output_image]

    input_b64_file : path to a .txt file containing ONLY the base64 string
    output_image   : optional output path (default: IMAGES/screenshot.png)

Example:
    python b64_to_img.py b64.txt
    python b64_to_img.py b64.txt IMAGES/cam1.jpg
"""

import sys
import base64
import os

def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    b64_file = sys.argv[1]
    out_file = sys.argv[2] if len(sys.argv) > 2 else os.path.join("IMAGES", "screenshot.png")

    # Read the base64 string
    with open(b64_file, "r") as f:
        b64_data = f.read().strip()

    # Strip data URI prefix if present (e.g. "data:image/png;base64,...")
    if "," in b64_data:
        b64_data = b64_data.split(",", 1)[1]

    # Decode and write
    os.makedirs(os.path.dirname(out_file) or ".", exist_ok=True)
    with open(out_file, "wb") as f:
        f.write(base64.b64decode(b64_data))

    print(f"Saved: {out_file}")

if __name__ == "__main__":
    main()
