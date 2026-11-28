"""Decode a camera RAW to an 8-bit sRGB PNG in the job's own directory."""
import sys
import rawpy
from PIL import Image

if len(sys.argv) != 3:
    raise SystemExit("Usage: raw_decode.py input output.png")

with rawpy.imread(sys.argv[1]) as raw:
    if raw.sizes.width * raw.sizes.height > 40_000_000:
        raise ValueError("图片超过 4000 万像素，请先缩小图片。")
    pixels = raw.postprocess(use_camera_wb=True, output_bps=8, output_color=rawpy.ColorSpace.sRGB)
    Image.fromarray(pixels).save(sys.argv[2], format="PNG")
