"""Bounded TXT/Markdown conversion. User HTML and external assets are never rendered."""
import argparse
import html
import json
import re
import sys
from pathlib import Path

MAX_TEXT_BYTES = 5 * 1024 * 1024
MAX_NODES = 50000


def emit(**value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def read_text(file):
    if Path(file).stat().st_size > MAX_TEXT_BYTES:
        raise ValueError('TXT / Markdown 文本最多 5 MB，请拆分后重试。')
    raw = Path(file).read_bytes()
    encodings = ['utf-16'] if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else ['utf-8-sig', 'gb18030']
    for encoding in encodings:
        try:
            text = raw.decode(encoding)
            break
        except UnicodeError:
            continue
    else:
        raise ValueError('无法读取文本编码，请保存为 UTF-8 后重试。')
    if re.search(r'[\x00-\x08\x0b\x0e-\x1f]', text):
        raise ValueError('文件包含二进制内容或不支持的控制字符，请上传有效文本。')
    if not text.strip():
        raise ValueError('文本没有可转换的内容。')
    return text.replace('\r\n', '\n').replace('\r', '\n')


def markdown_escape(text):
    escaped = re.sub(r'([\\`*_[\]{}<>#+.!|()\-])', r'\\\1', text)
    return '\n'.join(line + '  ' if line.strip() else '' for line in escaped.split('\n'))


def parser_and_tree(text):
    from markdown_it import MarkdownIt
    from markdown_it.tree import SyntaxTreeNode
    parser = MarkdownIt('js-default', {'html': False, 'maxNesting': 20})
    # Images and hyperlinks become text. No user-controlled URL reaches MuPDF or Word.
    parser.renderer.rules['image'] = lambda tokens, index, *args: html.escape('〔图片：' + (tokens[index].content or '未命名') + '〕')
    parser.renderer.rules['link_open'] = lambda *args: '<span>'
    parser.renderer.rules['link_close'] = lambda *args: '</span>'
    tokens = parser.parse(text)
    count = 0
    def inspect(values):
        nonlocal count
        for token in values:
            count += 1
            if count > MAX_NODES:
                raise ValueError('Markdown 结构过于复杂，请拆分文档后重试。')
            if token.children:
                inspect(token.children)
    inspect(tokens)
    return parser, SyntaxTreeNode(tokens), tokens


def inline_text(node):
    if node.type in ['text', 'code_inline', 'fence', 'code_block']:
        return node.content
    if node.type in ['softbreak', 'hardbreak']:
        return '\n'
    if node.type == 'image':
        return '〔图片：' + (node.content or '未命名') + '〕'
    return ''.join(inline_text(child) for child in node.children)


def table_rows(node):
    if node.type == 'tr':
        yield node.children
    else:
        for child in node.children:
            yield from table_rows(child)


def plain_text(node):
    if node.type == 'table':
        return '\n'.join('\t'.join(inline_text(cell) for cell in row) for row in table_rows(node))
    if node.type in ['heading', 'paragraph', 'fence', 'code_block']:
        return inline_text(node)
    if node.type == 'hr':
        return '────────'
    separator = '\n' if node.type in ['bullet_list', 'ordered_list', 'list_item'] else '\n\n'
    return separator.join(plain_text(child) for child in node.children).strip()


def apply_markdown_word_fonts(document):
    """Set script-specific typefaces on defaults, styles and all generated text runs."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    def fonts(element):
        # Theme references take precedence over literal typefaces in Word.
        for attribute in list(element.attrib):
            if attribute.lower().endswith('theme'):
                del element.attrib[attribute]
        for script in ['ascii', 'hAnsi', 'cs']:
            element.set(qn('w:' + script), 'Times New Roman')
        element.set(qn('w:eastAsia'), '宋体')
        element.set(qn('w:hint'), 'default')

    for element in document.styles.element.iter(qn('w:rFonts')):
        fonts(element)
    # Direct formatting also covers table cells, quotes and both forms of code.
    for run in document.element.iter(qn('w:r')):
        fonts(run.get_or_add_rPr().get_or_add_rFonts())
    # Keep symbolic bullet glyphs, while formatting automatic list numbers.
    for level in document.part.numbering_part.element.iter(qn('w:lvl')):
        kind = level.find(qn('w:numFmt'))
        if kind is not None and kind.get(qn('w:val')) != 'bullet':
            properties = level.find(qn('w:rPr'))
            if properties is None:
                properties = OxmlElement('w:rPr'); level.append(properties)
            element = properties.find(qn('w:rFonts'))
            if element is None:
                element = OxmlElement('w:rFonts'); properties.insert(0, element)
            fonts(element)


def write_word(output, text, source, tree):
    from docx import Document
    from docx.shared import Pt, Inches, RGBColor
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    document = Document()
    section = document.sections[0]
    section.top_margin = section.bottom_margin = Inches(.7)
    section.left_margin = section.right_margin = Inches(.75)
    normal = document.styles['Normal']
    normal.font.name = 'Calibri'
    normal.font.size = Pt(11)
    normal.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '等线')
    normal.paragraph_format.line_spacing = 1.3
    normal.paragraph_format.space_after = Pt(6)
    for level in range(1, 7):
        style = document.styles[f'Heading {level}']
        style.font.color.rgb = RGBColor.from_string('18242D')
        style.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '等线')

    def runs(paragraph, node, bold=False, italic=False, strike=False, code=False):
        if node.type in ['text', 'code_inline', 'image', 'softbreak', 'hardbreak']:
            value = inline_text(node)
            run = paragraph.add_run(value)
            run.bold, run.italic, run.font.strike = bold, italic, strike
            if code or node.type == 'code_inline':
                run.font.name = 'Consolas'
                run.font.size = Pt(10)
            return
        for child in node.children:
            runs(paragraph, child, bold or node.type == 'strong', italic or node.type == 'em', strike or node.type == 's', code)

    def blocks(nodes, depth=0, quote=False, list_style=None):
        for node in nodes:
            kind = node.type
            if kind in ['heading', 'paragraph']:
                if kind == 'heading':
                    paragraph = document.add_heading(level=min(6, int(node.tag[1:])))
                else:
                    paragraph = document.add_paragraph(style=list_style or ('Quote' if quote else 'Normal'))
                if depth:
                    paragraph.paragraph_format.left_indent = Inches(min(depth, 6) * .2)
                runs(paragraph, node, bold=kind == 'heading')
                list_style = None
            elif kind in ['bullet_list', 'ordered_list']:
                style = 'List Bullet' if kind == 'bullet_list' else 'List Number'
                for item in node.children:
                    blocks(item.children, depth + 1, quote, style)
            elif kind == 'blockquote':
                blocks(node.children, depth, True, list_style)
            elif kind == 'table':
                rows = list(table_rows(node))
                width = max((len(row) for row in rows), default=0)
                if not width or width > 20:
                    raise ValueError('Markdown 表格最多 20 列，请拆分表格后重试。')
                table = document.add_table(rows=0, cols=width)
                table.style = 'Table Grid'
                for index, row in enumerate(rows):
                    cells = table.add_row().cells
                    for column, cell in enumerate(row):
                        runs(cells[column].paragraphs[0], cell, bold=index == 0)
                document.add_paragraph()
            elif kind in ['fence', 'code_block']:
                paragraph = document.add_paragraph(style='No Spacing')
                run = paragraph.add_run(node.content.rstrip('\n'))
                run.font.name, run.font.size = 'Consolas', Pt(10)
                shade = OxmlElement('w:shd'); shade.set(qn('w:fill'), 'F1F5F7')
                paragraph._p.get_or_add_pPr().append(shade)
            elif kind == 'hr':
                document.add_paragraph('────────')
            else:
                blocks(node.children, depth, quote, list_style)
    if source == 'txt':
        for line in text.split('\n'):
            document.add_paragraph(line)
    else:
        blocks(tree.children)
        apply_markdown_word_fonts(document)
    properties = document.core_properties
    properties.author = properties.last_modified_by = properties.comments = ''
    document.save(output)


def write_pdf(output, body):
    import pymupdf
    # A single row group keeps MuPDF's column widths aligned across header and body.
    for tag in ['thead', 'tbody']:
        body = body.replace('<' + tag + '>', '').replace('</' + tag + '>', '')
    css = '''body { font-family: sans-serif; font-size: 11pt; line-height: 1.45; color: #18242d; }
    h1 { font-size: 24pt; } h2 { font-size: 18pt; } h3 { font-size: 14pt; }
    h1,h2,h3,h4,h5,h6 { margin-top: 16pt; margin-bottom: 7pt; }
    p { margin-top: 0; margin-bottom: 9pt; }
    table { border-collapse: collapse; width: 100%; margin: 9pt 0; }
    td,th { border: 0.5pt solid #ccdade; padding: 5pt; } th { background-color: #eaf6f9; }
    blockquote { margin-left: 10pt; padding-left: 10pt; border-left: 2pt solid #99d9e7; color: #52616b; }
    pre { background-color: #f1f5f7; padding: 8pt; white-space: pre-wrap; font-size: 9pt; }
    code { font-family: monospace; } li { margin-bottom: 4pt; }'''
    story = pymupdf.Story(html='<html><body>' + body + '</body></html>', user_css=css, archive=None)
    box = pymupdf.paper_rect('a4')
    def bounds(index, filled):
        if index >= 200:
            raise ValueError('生成的 PDF 超过 200 页，请拆分文本后重试。')
        emit(progress=min(94, 40 + index), message=f'正在排版 PDF · {index + 1} 页')
        return box, box + (48, 48, -48, -48), None
    writer = pymupdf.DocumentWriter(output)
    try:
        story.write(writer, bounds)
    finally:
        writer.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('input')
    parser.add_argument('output')
    parser.add_argument('--source', choices=['txt', 'md'], required=True)
    parser.add_argument('--target', choices=['txt', 'md', 'pdf', 'docx'], required=True)
    args = parser.parse_args()
    try:
        text = read_text(args.input)
        emit(progress=10, message='正在读取文本与段落')
        renderer = tree = tokens = None
        if args.source == 'md':
            renderer, tree, tokens = parser_and_tree(text)
        if args.target == 'txt':
            Path(args.output).write_text(text if args.source == 'txt' else plain_text(tree), encoding='utf-8')
        elif args.target == 'md':
            Path(args.output).write_text(text if args.source == 'md' else markdown_escape(text), encoding='utf-8')
        elif args.target == 'docx':
            write_word(args.output, text, args.source, tree)
        else:
            if args.source == 'md':
                body = renderer.renderer.render(tokens, renderer.options, {})
            else:
                body = ''.join('<p>' + html.escape(part).replace('\n', '<br/>') + '</p>' for part in text.split('\n\n'))
            write_pdf(args.output, body)
        emit(progress=96, message='文档已生成')
        return 0
    except (ValueError, UnicodeError) as error:
        emit(error=str(error))
    except Exception:
        emit(error='文本转换失败，请检查文件内容或联系管理员安装扩展引擎。')
    return 1


if __name__ == '__main__':
    sys.exit(main())
