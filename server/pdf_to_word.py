"""Local PDF-to-DOCX conversion. Progress is emitted as JSON lines for the worker."""
import argparse
import json
import logging
import os
import re
import sys

os.environ.setdefault('OMP_NUM_THREADS', '1')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')


def emit(**value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


class ConversionError(Exception):
    pass


def normalize_column_breaks(document):
    """Keep adjacent columns in one section to avoid rebalancing them onto a new page."""
    from docx.oxml.ns import qn
    from docx.enum.text import WD_BREAK
    from docx.text.paragraph import Paragraph
    from docx.shared import Pt

    def layout(section):
        result = [dict(section.find(qn(tag)).attrib) if section.find(qn(tag)) is not None else {}
                  for tag in ['w:pgSz', 'w:pgMar', 'w:cols']]
        columns = section.find(qn('w:cols'))
        result.append([dict(column.attrib) for column in columns] if columns is not None else [])
        return result

    previous = None
    for section in list(document.element.body.iter(qn('w:sectPr'))):
        kind = section.find(qn('w:type'))
        columns = section.find(qn('w:cols'))
        if (kind is not None and kind.get(qn('w:val')) == 'nextColumn'
                and previous is not None and columns is not None
                and int(columns.get(qn('w:num'), '1')) >= 2 and layout(section) == layout(previous)
                and previous.getparent().tag == qn('w:pPr')):
            parent = previous.getparent()
            paragraph = Paragraph(parent.getparent(), document)
            parent.remove(previous)
            paragraph.paragraph_format.space_before = Pt(0)
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = Pt(1)
            run = paragraph.add_run()
            run.font.size = Pt(1)
            run.add_break(WD_BREAK.COLUMN)
            kind.set(qn('w:val'), 'continuous')
        previous = section


class ProgressHandler(logging.Handler):
    def __init__(self):
        super().__init__()
        self.stage = 25

    def emit(self, record):
        message = record.getMessage()
        if '[3/4]' in message:
            self.stage = 30
            emit(progress=30, message='正在分析 PDF 段落与表格')
        elif '[4/4]' in message:
            self.stage = 70
            emit(progress=70, message='正在生成 Word 文档')
        else:
            match = re.search(r'\[(\d+)/(\d+)\]\s+Page', message)
            if match:
                current, total = map(int, match.groups())
                emit(progress=min(94, self.stage + round(22 * current / max(1, total))), message=f'正在转换 Word · {current} / {total} 页')


def convert(args):
    try:
        import pymupdf
        import cv2
        from pdf2docx import Converter
        from docx import Document
    except ImportError as error:
        raise ConversionError('Word 转换服务暂不可用，请联系管理员。') from error
    cv2.setNumThreads(1)
    emit(progress=10, message='正在读取 PDF 文字与版式')
    try:
        source = pymupdf.open(args.input)
    except Exception as error:
        raise ConversionError('无法读取 PDF，文件可能已损坏。') from error
    with source:
        if not source.is_pdf:
            raise ConversionError('文件内容不是有效的 PDF。')
        if source.needs_pass:
            raise ConversionError('PDF 已加密，请先解除文件密码。')
        count = 1 if args.pages == 'first' and source.page_count else source.page_count
        if not count:
            raise ConversionError('PDF 没有可转换的页面。')
        if count > 200:
            raise ConversionError('一次最多转换 200 页 PDF，请拆分文档或选择仅转换第一页。')
        for index in range(count):
            page = source[index]
            if page.rect.width * page.rect.height * (args.dpi / 72) ** 2 > 40_000_000:
                raise ConversionError('PDF 页面过大，请降低渲染清晰度后重试。')
        metadata = source.metadata or {}
    logging.getLogger().handlers = [ProgressHandler()]
    logging.getLogger().setLevel(logging.INFO)
    converter = Converter(args.input)
    try:
        converter.convert(args.output, start=0, end=count, multi_processing=False,
                          ignore_page_error=False, clip_image_res_ratio=args.dpi / 72)
    finally:
        converter.close()
    document = Document(args.output)
    normalize_column_breaks(document)
    properties = document.core_properties
    clean = lambda value: re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', str(value or ''))[:255]
    properties.author = clean(metadata.get('author')) if args.keep_metadata else ''
    properties.title = clean(metadata.get('title')) if args.keep_metadata else ''
    properties.subject = clean(metadata.get('subject')) if args.keep_metadata else ''
    properties.keywords = clean(metadata.get('keywords')) if args.keep_metadata else ''
    properties.last_modified_by = ''
    properties.comments = ''
    document.save(args.output)
    emit(progress=96, message='Word 文档已生成')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input')
    parser.add_argument('output')
    parser.add_argument('--pages', choices=['all', 'first'], default='all')
    parser.add_argument('--dpi', type=int, choices=[72, 144, 216], default=144)
    parser.add_argument('--keep-metadata', action='store_true')
    args = parser.parse_args()
    try:
        convert(args)
    except ConversionError as error:
        emit(error=str(error))
        return 1
    except Exception:
        logging.exception('PDF-to-DOCX conversion failed')
        emit(error='PDF 转 Word 失败，文档可能包含暂不支持的内容。')
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
