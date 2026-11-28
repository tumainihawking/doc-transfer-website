"""Inspect the real OOXML package using only Python's standard library."""
import json
import sys
import zipfile
from xml.etree import ElementTree as ET

ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
with zipfile.ZipFile(sys.argv[1]) as package:
    assert package.testzip() is None
    names = package.namelist()
    assert '[Content_Types].xml' in names and 'word/document.xml' in names
    root = ET.fromstring(package.read('word/document.xml'))
    paragraphs = [''.join(node.itertext()) for node in root.findall('.//w:t', ns)]
    tables = [''.join(node.text or '' for node in table.findall('.//w:t', ns)) for table in root.findall('.//w:tbl', ns)]
    sizes = [{key.split('}')[-1]: value for key, value in node.attrib.items()} for node in root.findall('.//w:sectPr/w:pgSz', ns)]
    core = ET.fromstring(package.read('docProps/core.xml'))
    metadata = {node.tag.split('}')[-1]: node.text or '' for node in core}
    print(json.dumps({'text': ''.join(paragraphs), 'tables': tables,
                      'images': sum(name.startswith('word/media/') for name in names),
                      'pageSizes': sizes, 'metadata': metadata,
                      'hasMacros': any('vbaProject' in name for name in names)}, ensure_ascii=False))
