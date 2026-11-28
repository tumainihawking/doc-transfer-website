"""Generate synthetic conversion fixtures with the bundled QA Python runtime."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.pdfencrypt import StandardEncryption
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, Table, TableStyle

root = Path(__file__).resolve().parents[1]
out = root / 'tests' / 'fixtures' / 'pdf-word'
out.mkdir(parents=True, exist_ok=True)
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
style = ParagraphStyle('Body', fontName='Helvetica', fontSize=11, leading=17, textColor=colors.HexColor('#233244'))


def paragraph(pdf, text, x, top, width):
    para = Paragraph(text, style)
    _, height = para.wrap(width, 600)
    para.drawOn(pdf, x, top - height)
    return top - height - 14


def table(pdf, x, top, widths=(210, 120, 120)):
    value = Table([['Item', 'Quantity', 'Status'], ['Audio files', '12', 'Ready'], ['Images', '24', 'Complete'], ['PDF documents', '8', 'Ready']], colWidths=widths, rowHeights=32)
    value.setStyle(TableStyle([
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'), ('FONTNAME', (0, 1), (-1, -1), 'Helvetica'),
        ('FONTSIZE', (0, 0), (-1, -1), 11), ('GRID', (0, 0), (-1, -1), .6, colors.HexColor('#D9D9D9')),
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#B7E5F3')),
        ('TEXTCOLOR', (0, 0), (-1, -1), colors.black), ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('LEFTPADDING', (0, 0), (-1, -1), 12), ('ALIGN', (1, 0), (-1, -1), 'CENTER'),
    ]))
    _, height = value.wrap(600, 500)
    value.drawOn(pdf, x, top - height)
    return top - height


banner = Image.new('RGB', (960, 200), '#F1F8FC')
draw = ImageDraw.Draw(banner)
font = ImageFont.load_default(size=34)
for x, text in [(30, 'PDF INPUT'), (340, 'HANTRANS'), (650, 'WORD OUTPUT')]:
    draw.rounded_rectangle((x, 35, x + 275, 165), radius=18, fill='#B7E5F3', outline='#00BCDA', width=3)
    draw.text((x + 19, 83), text, fill='#16485A', font=font, anchor='lm')
image_file = out / 'diagram.png'
banner.save(image_file)

pdf = canvas.Canvas(str(out / 'rich.pdf'), pagesize=(612, 792))
pdf.setAuthor('HanTrans Fixture Author'); pdf.setTitle('HanTrans PDF Word Test')
pdf.setFont('Helvetica-Bold', 23); pdf.drawString(54, 735, 'HanTrans Conversion Sample')
pdf.setFont('STSong-Light', 17); pdf.drawString(54, 698, '中文转换示例')
paragraph(pdf, 'This PDF contains editable text, a table and an embedded image. The exported Word document should preserve the content and page structure.', 54, 668, 504)
pdf.setFont('STSong-Light', 12); pdf.drawString(54, 585, '你好，HanTrans。文字与表格应能在 Word 中继续编辑。')
pdf.setFont('Helvetica-Bold', 14); pdf.drawString(54, 543, 'Conversion inventory')
table(pdf, 54, 522, (240, 132, 132))
pdf.drawImage(str(image_file), 54, 238, width=504, height=105)
paragraph(pdf, 'The diagram remains an image. The inventory above should remain a native Word table.', 54, 213, 504)
pdf.showPage()
pdf.setFont('Helvetica-Bold', 22); pdf.drawString(54, 735, 'Second page layout')
paragraph(pdf, 'Left column heading', 54, 680, 236)
y = 643
for index in range(3):
    y = paragraph(pdf, f'Left column paragraph {index + 1}. Text should remain in reading order, including punctuation and numbers such as 2026 and 200 MB.', 54, y, 236)
paragraph(pdf, 'Right column heading', 322, 680, 236)
y = 643
for index in range(3):
    y = paragraph(pdf, f'Right column paragraph {index + 1}. Separate columns should retain their independent layout when the PDF is converted to Word.', 322, y, 236)
pdf.setFont('STSong-Light', 12); pdf.drawString(54, 150, '第二页中文段落：多页 PDF 合并为一个 Word 文档。')
pdf.save()

scan = Image.new('RGB', (1224, 1584), 'white'); draw = ImageDraw.Draw(scan)
draw.text((108, 140), 'Scanned Document', fill='#233244', font=ImageFont.load_default(size=54))
draw.text((108, 250), 'This text belongs to an image.', fill='#233244', font=ImageFont.load_default(size=30))
for i in range(8):
    draw.rounded_rectangle((108, 400 + i * 86, 1116, 436 + i * 86), radius=6, fill='#B7E5F3' if i % 2 == 0 else '#E9EDF2')
scan_path = out / 'scan.png'; scan.save(scan_path)
pdf = canvas.Canvas(str(out / 'scanned.pdf'), pagesize=(612, 792)); pdf.drawImage(str(scan_path), 0, 0, 612, 792); pdf.save()
pdf = canvas.Canvas(str(out / 'landscape.pdf'), pagesize=(792, 612)); pdf.setFont('Helvetica-Bold', 22); pdf.drawString(54, 555, 'Landscape PDF sample'); table(pdf, 54, 490); pdf.save()
pdf = canvas.Canvas(str(out / 'blank.pdf'), pagesize=(612, 792)); pdf.showPage(); pdf.save()
pdf = canvas.Canvas(str(out / 'protected.pdf'), encrypt=StandardEncryption('fixture-password')); pdf.drawString(54, 735, 'Password protected'); pdf.save()
pdf = canvas.Canvas(str(out / 'many-pages.pdf'), pagesize=(612, 792))
for index in range(201):
    pdf.drawString(54, 735, f'Page {index + 1}'); pdf.showPage()
pdf.save()
pdf = canvas.Canvas(str(out / 'oversized.pdf'), pagesize=(4000, 4000)); pdf.drawString(54, 3900, 'Oversized page'); pdf.save()
print(out)
