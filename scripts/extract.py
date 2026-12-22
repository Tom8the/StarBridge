"""Text extraction from one stdin document. Runs in the offline, resource-limited reader."""
import io, re, sys, zipfile
from xml.etree import ElementTree as ET

kind = sys.argv[1]
data = io.BytesIO(sys.stdin.buffer.read(12 * 1024 * 1024 + 1))
remaining = 500000

def emit(text):
    global remaining
    text = (text + '\n')[:remaining]
    sys.stdout.write(text)
    remaining -= len(text)
    if remaining <= 0:
        sys.exit(0)

if kind == 'pdf':
    from pypdf import PdfReader
    for n, page in enumerate(PdfReader(data).pages, 1):
        text = page.extract_text() or ''
        if text.strip():
            emit(f'[{n}]\n{text}')
    sys.exit(0)

z = zipfile.ZipFile(data)
if len(z.filelist) > 4000 or sum(f.file_size for f in z.filelist) > 64 * 1024**2:
    sys.exit(2)

def parse(name):
    raw = z.read(name)
    if b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
        sys.exit(2)
    return ET.fromstring(raw)

def parts(pattern):
    return sorted((k for k in z.namelist() if re.fullmatch(pattern, k)), key=lambda k: int(re.search(r'\d+', k)[0]))

def spans(element):
    return ''.join(t.text or '' for t in element.iterfind('.//{*}t'))

if kind == 'xlsx':
    strings = []
    if 'xl/sharedStrings.xml' in z.namelist():
        strings = [spans(t) for t in parse('xl/sharedStrings.xml').findall('{*}si')]
    tabs = [s.get('name') for s in parse('xl/workbook.xml').findall('.//{*}sheet')]
    for i, filename in enumerate(parts(r'xl/worksheets/sheet\d+\.xml')):
        emit('[' + (tabs[i] if i < len(tabs) else filename) + ']')
        for row in parse(filename).iterfind('.//{*}row'):
            cells = []
            for c in row.findall('{*}c'):
                value = c.findtext('{*}v') or ''
                if c.get('t') == 's':
                    value = strings[int(value)]
                elif c.get('t') == 'inlineStr':
                    value = spans(c)
                if not value and c.find('{*}f') is not None:
                    value = '=' + (c.findtext('{*}f') or '')
                cells.append(c.get('r', '') + ' ' + value)
            emit('\t'.join(cells))
else:
    names = ['word/document.xml'] if kind == 'docx' else parts(r'ppt/slides/slide\d+\.xml')
    for name in names:
        if kind == 'pptx':
            emit('[' + name + ']')
        for p in parse(name).iterfind('.//{*}p'):
            emit(spans(p))
