"""Run only inside the disposable, unprivileged, offline document container."""
import base64
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import zipfile

MIB = 1024 * 1024

def check(path):
    ext = path.suffix.lower()
    if ext in {'.docx', '.xlsx', '.pptx', '.zip'}:
        with zipfile.ZipFile(path) as package:
            entries = package.infolist()
            if len(entries) > 4000 or sum(f.file_size for f in entries) > 64 * MIB:
                raise ValueError('压缩包过大')
            if package.testzip() is not None:
                raise ValueError('压缩包损坏')
    if ext == '.docx':
        from docx import Document
        Document(path)
    if ext == '.xlsx':
        import openpyxl
        book = openpyxl.load_workbook(path, read_only=True)
        if not book.sheetnames:
            raise ValueError('Excel 文件缺少工作表')
        book.close()
    if ext == '.pptx':
        from pptx import Presentation
        if not len(Presentation(path).slides):
            raise ValueError('PPT 缺少幻灯片')
    if ext == '.pdf':
        from pypdf import PdfReader
        if not len(PdfReader(path).pages):
            raise ValueError('PDF 缺少页面')

def run():
    spec = json.load(sys.stdin)
    os.chdir(tempfile.mkdtemp(dir='/tmp'))
    source = Path('inputs')
    out = Path('out')
    source.mkdir()
    out.mkdir()
    for name, encoded in spec['inputs']:
        if not name or Path(name).name != name or name in ('.', '..'):
            raise ValueError('Invalid input name')
        (source / name).write_bytes(base64.b64decode(encoded, validate=True))
    # Keep the generated program's normal output separate from the result protocol.
    with tempfile.TemporaryFile() as log:
        result = subprocess.run([sys.executable, '-I', '-c', spec['code']], stdin=subprocess.DEVNULL,
                                stdout=log, stderr=log, timeout=35)
        if result.returncode:
            log.seek(max(0, log.tell() - 1400))
            raise ValueError(log.read(1400).decode('utf8', 'replace') or '文件生成程序退出异常')
    if out.is_symlink() or not out.is_dir():
        raise ValueError('Invalid output folder')
    files, total = [], 0
    for file in out.iterdir():
        attr = file.lstat()
        if not stat.S_ISREG(attr.st_mode) or attr.st_nlink != 1 or not 0 < attr.st_size <= 16 * MIB:
            raise ValueError('请在 out 根目录生成非空普通文件，单个最多 16 MiB')
        total += attr.st_size
        if len(files) >= 8 or total > 32 * MIB:
            raise ValueError('单次最多 8 份成品，合计最多 32 MiB')
        check(file)
        files.append([file.name, base64.b64encode(file.read_bytes()).decode('ascii')])
    if not files:
        raise ValueError('未找到成品，请将文件直接保存到 out/ 目录')
    return {'files': files}

try:
    response = run()
except Exception as error:
    response = {'error': str(error)[:1500] or '生成失败，请检查文档内容和格式'}
json.dump(response, sys.stdout, ensure_ascii=False)
