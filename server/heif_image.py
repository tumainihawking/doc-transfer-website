"""HEIF primary-image conversion; never auto-detect unrelated Pillow formats."""
import argparse
import json
import sys
import warnings
from PIL import Image, ImageOps
import pillow_heif

Image.MAX_IMAGE_PIXELS = 40_000_000
warnings.simplefilter('error', Image.DecompressionBombWarning)
pillow_heif.register_heif_opener(decode_threads=2, thumbnails=False, depth_images=False, aux_images=False)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input')
    parser.add_argument('output')
    parser.add_argument('--mode', choices=['decode', 'encode'], required=True)
    parser.add_argument('--quality', type=int, default=85)
    parser.add_argument('--keep-metadata', action='store_true')
    args = parser.parse_args()
    try:
        with Image.open(args.input, formats=['HEIF'] if args.mode == 'decode' else ['PNG']) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError('图片超过 4000 万像素，请先缩小图片。')
            image = ImageOps.exif_transpose(image)
            image.load()
            image = image.convert('RGBA' if 'A' in image.getbands() else 'RGB')
            metadata = {key: image.info[key] for key in ['exif', 'icc_profile'] if key in image.info} if args.keep_metadata else {}
            if args.mode == 'decode':
                image.save(args.output, format='PNG', **metadata)
            else:
                image.save(args.output, format='HEIF', quality=args.quality,
                           enc_params={'preset': 'fast', 'x265:pools': '1', 'x265:frame-threads': '1'}, **metadata)
        return 0
    except Exception as error:
        message = '图片超过 4000 万像素，请先缩小图片。' if 'pixel' in str(error).lower() or '4000' in str(error) else 'HEIC / HEIF 转换失败：文件可能损坏，或使用了暂不支持的编码。'
        print(json.dumps({'error': message}, ensure_ascii=False), flush=True)
        return 1


if __name__ == '__main__':
    sys.exit(main())
