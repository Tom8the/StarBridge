"""Text extraction from one stdin document. Runs in the offline, resource-limited reader."""
import re, sys, zipfile, tempfile, shutil, subprocess
from pathlib import Path
from xml.etree import ElementTree as ET

kind = sys.argv[1]
data = tempfile.NamedTemporaryFile(dir='/tmp', delete=False)
shutil.copyfileobj(sys.stdin.buffer, data, 1024 * 1024)
data.seek(0)
remaining = 500000

def write_text(text):
    global remaining
    text = text[:remaining]
    sys.stdout.write(text)
    remaining -= len(text)
    if remaining <= 0:
        sys.exit(0)


def emit(text):
    write_text(text + '\n')

if kind in ('office-csv', 'office-html'):
    raw = data.read(4 * 1024 * 1024)
    if raw.startswith((b'\xff\xfe', b'\xfe\xff')):
        text = raw.decode('utf-16')
    else:
        try:
            text = raw.decode('utf-8-sig')
        except UnicodeDecodeError:
            text = raw.decode('gb18030', errors='replace')
    if '\x00' in text:
        sys.exit(1)
    if kind == 'office-csv':
        emit(text)
    else:
        from html.parser import HTMLParser

        class OfficeHTML(HTMLParser):
            skip = False

            def handle_starttag(self, tag, attrs):
                if tag in ('script', 'style', 'head'):
                    self.skip = True

            def handle_endtag(self, tag):
                if tag in ('script', 'style', 'head'):
                    self.skip = False

            def handle_data(self, content):
                if not self.skip and content.strip():
                    emit(content.strip())

        parser = OfficeHTML()
        parser.feed(text)
        parser.close()
    sys.exit(0)

if kind == 'pdf':
    from pypdf import PdfReader
    for n, page in enumerate(PdfReader(data).pages, 1):
        text = page.extract_text() or ''
        if text.strip():
            emit(f'[{n}]\n{text}')
    sys.exit(0)

def checked_zip(source, word=False):
    archive = zipfile.ZipFile(source)
    if len(archive.filelist) > (65536 if word else 4000):
        sys.exit(4)
    # Word streams only selected XML parts. Other readers may materialize whole trees.
    if not word and sum(f.file_size for f in archive.filelist) > 64 * 1024**2:
        sys.exit(5)
    return archive


convert = {'doc': 'docx', 'rtf': 'docx', 'odt': 'docx', 'ott': 'docx',
           'xls': 'xlsx', 'xlsb': 'xlsx', 'ods': 'xlsx', 'ots': 'xlsx',
           'ppt': 'pptx', 'odp': 'pptx', 'otp': 'pptx'}
if kind in convert:
    if kind not in ('doc', 'xls', 'ppt', 'rtf'):
        checked_zip(data).close()
        data.seek(0)
    source = Path('/tmp/input.' + kind)
    target = Path('/tmp/converted.' + convert[kind])
    data.close()
    Path(data.name).rename(source)
    result = subprocess.run(['/usr/bin/python3', '-I', '/office.py', source, target],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    if result.returncode or not target.is_file():
        sys.exit(3)
    kind = convert[kind]
    data = target
z = checked_zip(data, word=kind == 'docx')

def parse(name):
    raw = z.read(name)
    if b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
        sys.exit(2)
    return ET.fromstring(raw)

def parts(pattern):
    return sorted((k for k in z.namelist() if re.fullmatch(pattern, k)), key=lambda k: int(re.search(r'\d+', k)[0]))

def spans(element):
    return ''.join(t.text or '' for t in element.iterfind('.//{*}t'))


class WordText:
    """Stream text runs without building a DOM or buffering a whole paragraph."""
    in_text = False
    has_text = False

    def doctype(self, name, pubid, system):
        sys.exit(2)

    def start(self, tag, attrs):
        local = tag.rsplit('}', 1)[-1]
        if local == 't':
            self.in_text = True
        elif self.has_text and local in ('tab', 'br', 'cr'):
            write_text('\t' if local == 'tab' else '\n')

    def data(self, text):
        if self.in_text and text:
            write_text(text)
            self.has_text = True

    def end(self, tag):
        local = tag.rsplit('}', 1)[-1]
        if local == 't':
            self.in_text = False
        elif local == 'p' and self.has_text:
            write_text('\n')
            self.has_text = False

    def close(self):
        if self.has_text:
            write_text('\n')


if kind == 'docx':
    names = ['word/document.xml'] + parts(r'word/(?:header|footer)\d+\.xml')
    names += [n for n in ('word/footnotes.xml', 'word/endnotes.xml') if n in z.namelist()]
    budget = 1024**3
    for name in dict.fromkeys(names):
        parser = ET.XMLParser(target=WordText())
        with z.open(name) as part:
            while chunk := part.read(128 * 1024):
                budget -= len(chunk)
                if budget < 0:
                    sys.exit(6)
                parser.feed(chunk)
            parser.close()
elif kind in ('vsdx', 'vsdm', 'vstx', 'vstm'):
    for name in parts(r'visio/pages/page\d+\.xml'):
        for label in parse(name).iterfind('.//{*}Text'):
            emit(''.join(label.itertext()))
elif kind == 'xlsx':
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
elif kind == 'pptx':
    names = parts(r'ppt/slides/slide\d+\.xml') + parts(r'ppt/notesSlides/notesSlide\d+\.xml')
    for name in names:
        emit('[' + name + ']')
        for p in parse(name).iterfind('.//{*}p'):
            emit(spans(p))
