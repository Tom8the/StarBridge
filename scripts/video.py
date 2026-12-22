"""Private StarBridge media worker. A render and its verification run in separate containers."""
import base64
import io
import json
import math
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile

import av
import numpy as np
from PIL import Image, ImageDraw, ImageFont

MIB = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def seconds(stream):
    return float((stream.duration or 0) * stream.time_base)


def thumbnail(frame, width, height, rotation):
    if rotation % 180:
        width, height = height, width
    scale = min(width / frame.width, height / frame.height, 1)
    picture = frame.to_image(width=max(1, round(frame.width * scale)), height=max(1, round(frame.height * scale)))
    return picture.rotate(rotation, expand=True) if rotation else picture


def contact(frames):
    # Give Codex timestamps in both the image and the machine-readable description.
    width = max(p.width for _, p in frames)
    height = max(p.height for _, p in frames)
    cols = min(len(frames), 4 if height > width else 3)
    sheet = Image.new('RGB', (cols * width, math.ceil(len(frames) / cols) * (height + 26)), '#10131a')
    pen = ImageDraw.Draw(sheet)
    font = ImageFont.truetype('/NotoSansSC.ttf', 15)
    for i, (time, image) in enumerate(frames):
        x, y = i % cols * width, i // cols * (height + 26)
        sheet.paste(image, (x, y))
        pen.text((x + 5, y + height + 1), f'{time:.3f} s', fill='white', font=font)
    data = io.BytesIO()
    sheet.save(data, 'JPEG', quality=86)
    return base64.b64encode(data.getvalue()).decode('ascii')


def probe(file, spec):
    ext = file.suffix.lower()
    kind = {'.mp4': 'mov', '.m4a': 'mov', '.mp3': 'mp3', '.wav': 'wav'}[ext]
    with av.open(str(file), format=kind, options={'protocol_whitelist': 'file'}) as media:
        audio = next(iter(media.streams.audio), None)
        info = {'audio': audio.codec_context.name if audio else None}
        if ext != '.mp4':
            require(audio and not any(not v.disposition.attached_pic & v.disposition for v in media.streams.video),
                    '未找到有效的音轨，请用 MP3、M4A 或 WAV。')
            duration = seconds(audio) or (media.duration or 0) / av.time_base
            require(0 < duration <= 600 and next(media.decode(audio), None) is not None, '音乐须可解码且不超过 10 分钟。')
            return {'media': {**info, 'duration': round(duration, 4)}}
        stream = next((s for s in media.streams.video if not s.disposition.attached_pic & s.disposition), None)
        require(stream, 'MP4 没有可读的视频轨。')
        duration = seconds(stream) or (media.duration or 0) / av.time_base
        fps = float(stream.average_rate or stream.guessed_rate or 0)
        verify = spec['mode'] == 'verify'
        require(0 < duration <= (180 if verify else 300), '成片最长 3 分钟，参考视频最长 5 分钟。')
        require(0 < fps <= 120 and 0 < max(stream.width, stream.height) <= 4096 and stream.width * stream.height <= 4096 * 2160,
                '视频须在 4K、120 fps 以内。')
        if verify:
            require(stream.codec_context.name == 'h264' and stream.pix_fmt == 'yuv420p' and
                    len(media.streams.video) == 1 and len(media.streams.audio) <= 1 and
                    len(media.streams) == 1 + len(media.streams.audio) and (not audio or info['audio'] == 'aac'),
                    '请输出 H.264 / yuv420p MP4，音轨限单条 AAC。')
            require(max(stream.width, stream.height) <= 1920 and stream.width * stream.height <= 1920 * 1080 and fps <= 60.01,
                    '成片请控制在 1920×1080 或同等竖版、60 fps 以内。')
        stream.codec_context.thread_count = 3
        origin = stream.start_time or 0
        requested = spec.get('times', [])
        require(all(0 <= x < duration for x in requested), '抽帧时间超出视频长度。')
        count = min(12, max(1, int(duration * fps + .5)), max(4, math.ceil(duration * 1.5)))
        targets = sorted(requested) if requested else [duration * i / count for i in range(count)]
        detailed = bool(requested)
        scan = not detailed and duration <= 90
        frames, cuts, previous, last, decoded, rotation = [], [], None, 0, 0, 0

        def timestamp(frame):
            return max(0, float((frame.pts - origin) * stream.time_base)) if frame.pts is not None else decoded / fps

        if scan or verify:
            for frame in media.decode(stream):
                last = timestamp(frame)
                decoded += 1
                require(decoded <= 36010 and last <= 301, '视频帧数或时间戳异常。')
                if decoded == 1:
                    rotation = frame.rotation
                if targets and last + .5 / fps >= targets[0]:
                    frames.append((last, thumbnail(frame, 448, 400, rotation)))
                    while targets and last + .5 / fps >= targets[0]:
                        targets.pop(0)
                if scan:
                    small = frame.to_ndarray(width=64, height=36, format='rgb24').astype(np.int16)
                    if previous is not None and len(cuts) < 120 and np.abs(small - previous).mean() > 38:
                        if not cuts or last - cuts[-1] >= .08:
                            cuts.append(round(last, 5))
                    previous = small
            require(decoded and last + max(.15, 2 / fps) >= duration, '视频画面缺失或时长不完整。')
            if verify and audio:
                media.seek(0)
                require(next(media.decode(audio), None) is not None, '成片的 AAC 音轨无法解码。')
        else:
            for target in targets:
                media.seek(origin + int(target / stream.time_base), stream=stream, backward=True)
                best = None
                for frame in media.decode(stream):
                    if best is None or abs(timestamp(frame) - target) < abs(timestamp(best) - target):
                        best = frame
                    if timestamp(frame) >= target:
                        break
                require(best is not None, '无法读取指定时间的画面。')
                rotation = best.rotation
                frames.append((timestamp(best), thumbnail(best, 640 if detailed else 448, 540 if detailed else 400, rotation)))
        require(frames, '没有读到可用画面。')
        w, h = stream.width, stream.height
        if rotation % 180:
            w, h = h, w
        info.update(width=w, height=h, duration=round(duration, 5), fps=round(fps, 5), codec=stream.codec_context.name,
                    frames=decoded or stream.frames or None, rotation=rotation, cuts=cuts if scan else None)
        poster = io.BytesIO()
        frames[0][1].save(poster, 'JPEG', quality=84)
        return {'media': info, 'times': [round(t, 5) for t, _ in frames], 'sheet': contact(frames),
                'poster': base64.b64encode(poster.getvalue()).decode('ascii')}


def render(code):
    with tempfile.TemporaryFile() as log:
        program = subprocess.run([sys.executable, '-I', '-c', code], stdin=subprocess.DEVNULL,
                                 stdout=log, stderr=log, timeout=300)
        if program.returncode:
            log.seek(max(0, log.tell() - 1400))
            raise ValueError(log.read(1400).decode('utf8', 'replace') or '渲染程序异常退出。')
    out = Path('out')
    require(not out.is_symlink() and out.is_dir(), '请使用 out/ 输出。')
    files, total = [], 0
    for file in out.iterdir():
        attr = file.lstat()
        total += attr.st_size
        require(file.suffix.lower() == '.mp4' and stat.S_ISREG(attr.st_mode) and attr.st_nlink == 1 and
                0 < attr.st_size <= 128 * MIB and total <= 192 * MIB and len(files) < 2,
                'out/ 仅接受 1–2 个普通 MP4 文件，每个最多 128 MiB，合计 192 MiB。')
        files.append([file.name, attr.st_size])
    require(files, '没有成片，请将 MP4 写入 out/。')
    return {'files': files}


def run():
    os.chdir(tempfile.mkdtemp(dir='/tmp'))
    Path('inputs').mkdir()
    Path('out').mkdir()
    source = sys.stdin.buffer
    spec = json.loads(source.readline(640000))
    for name, size in spec['inputs']:
        require(name and name == Path(name).name and name not in ('.', '..'), '素材名称无效。')
        file = Path('inputs') / name
        with file.open('xb') as dest:
            while size:
                chunk = source.read(min(size, MIB))
                require(chunk, '素材传输不完整。')
                dest.write(chunk)
                size -= len(chunk)
    if spec['mode'] == 'render':
        return render(spec['code'])
    return probe(file, spec)


try:
    result = run()
except (av.error.FFmpegError, KeyError, EOFError):
    result = {'error': '媒体格式错误、损坏或解码失败。请尝试转为 H.264 MP4 或常规音频。'}
except subprocess.TimeoutExpired:
    result = {'error': '渲染超过 300 秒，请缩短时长、降低分辨率或优化渲染代码。'}
except Exception as exc:
    result = {'error': str(exc)[:1500] or '请检查素材或渲染参数。'}
print(json.dumps(result, ensure_ascii=False, allow_nan=False), flush=True)
for filename, _ in result.get('files', []):
    with (Path('out') / filename).open('rb') as source:
        shutil.copyfileobj(source, sys.stdout.buffer, MIB)
