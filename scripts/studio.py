"""Optional helpers for Codex programs inside the offline video container."""
from contextlib import closing
from pathlib import Path
import math
import subprocess

import av
from PIL import Image, ImageOps, ImageDraw, ImageFont

FONT = '/NotoSansSC.ttf'


def asset(name):
    path = Path(name)
    return path if path.is_absolute() or path.parent != Path('.') else Path('inputs') / path


def encode(name, frames, size=(1280, 720), fps=30, audio=None, audio_start=0, volume=1):
    """Stream full RGB Pillow frames to a browser-compatible MP4. Audio is opt-in."""
    w, h = size
    if min(size) < 2 or max(size) > 1920 or w*h > 1920*1080 or w % 2 or h % 2 or not 0 < fps <= 60:
        raise ValueError('Use even dimensions up to 1080p, 1-60 fps')
    cmd = ['ffmpeg', '-v', 'error', '-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
           '-s', f'{w}x{h}', '-r', str(fps), '-i', 'pipe:0']
    if audio:
        cmd += ['-ss', str(audio_start), '-i', str(asset(audio)), '-map', '0:v:0', '-map', '1:a:0',
                '-af', f'volume={float(volume)},apad', '-shortest', '-c:a', 'aac', '-b:a', '192k']
    cmd += ['-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart', str(Path('out') / Path(name).name)]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as pipe:
        try:
            for i, frame in enumerate(frames):
                if frame.size != size or i >= 180 * fps:
                    raise ValueError('Frame size mismatch or duration over 180s')
                pipe.stdin.write(frame.convert('RGB').tobytes())
        finally:
            pipe.stdin.close()
        if pipe.wait():
            raise ValueError('MP4 encoding failed')


def source(src, start, count, fps):
    path = asset(src)
    if path.suffix.lower() != '.mp4':
        picture = ImageOps.exif_transpose(Image.open(path)).convert('RGBA')
        for _ in range(count):
            yield picture
        return
    with av.open(str(path)) as media:
        stream = media.streams.video[0]
        stream.codec_context.thread_count = 2
        origin = stream.start_time or 0
        if start:
            media.seek(origin + int(start / stream.time_base), stream=stream)
        it = iter(media.decode(stream))
        current = next(it)
        following = next(it, None)
        for i in range(count):
            while following is not None and (following.pts - origin) * stream.time_base <= start + i/fps + .00001:
                current, following = following, next(it, None)
            frame = current.to_image()
            yield frame.rotate(current.rotation, expand=True) if current.rotation else frame


def render(name, shots, size=(1280, 720), fps=30, audio=None, audio_start=0, volume=1,
           arc=None, bg='#15171c', vertical=False, logo=None, logo_width=.14, captions=True):
    """Each shot uses seconds or explicit frame counts. Arc coordinates are (cx/W, cy/H, r/H)."""
    w, h = size
    if not shots or any(not math.isfinite(v) or v <= 0 for v in (w, h, fps)):
        raise ValueError('Invalid video plan')
    mark = None
    if logo:
        mark = ImageOps.exif_transpose(Image.open(asset(logo))).convert('RGBA')
        mark.thumbnail((round(w * logo_width), round(h * .25)), Image.Resampling.LANCZOS)

    def timeline():
        elapsed, written = 0, 0
        for shot in shots:
            elapsed += shot['frames'] / fps if 'frames' in shot else shot['duration']
            count = round(elapsed * fps) - written
            if count < 1:
                raise ValueError('Every shot needs at least one frame')
            written += count
            matte = None
            guide = shot.get('arc', arc)
            if guide:
                x, y, r = guide[0]*w, guide[1]*h, guide[2]*h
                matte = Image.new('L', (2*w, 2*h))
                ImageDraw.Draw(matte).ellipse(((x-r)*2, (y-r)*2, (x+r)*2, (y+r)*2), fill=255)
                matte = matte.resize(size, Image.Resampling.LANCZOS)
            focus = shot.get('focus', (.5, .5))
            end_focus = shot.get('end_focus', focus)
            zoom = shot.get('zoom', 1)
            bg_color = shot.get('bg', bg)
            title = shot.get('title', '') if captions else ''
            overlay = Image.new('RGBA', size)
            if title:
                upright = shot.get('vertical', vertical)
                if upright:
                    title = '\n'.join(title)
                font_size = shot.get('font_size', int(h*.064))
                font = ImageFont.truetype(FONT, font_size)
                pos = shot.get('pos', (.85, .45) if upright else (.5, .84))
                pen = ImageDraw.Draw(overlay)
                pen.multiline_text((pos[0]*w, pos[1]*h), title, fill=shot.get('color', 'white'), anchor='mm',
                                   font=font, stroke_width=max(1, font_size//24), stroke_fill='#13131aba', align='center')
            if mark:
                overlay.alpha_composite(mark, (int(w*.95)-mark.width, int(h*.05)))
            if title or mark:
                box = overlay.getbbox()
                if box:
                    ink = overlay.crop(box)
            else:
                box = None
            with closing(source(shot['src'], shot.get('start', 0), count, fps)) as pictures:
                for i, pic in enumerate(pictures):
                    t = i / max(1, count-1)
                    t = t*t*(3-2*t)
                    z = zoom + (shot.get('end_zoom', zoom) - zoom) * t
                    fx, fy = [a + (b-a)*t for a, b in zip(focus, end_focus)]
                    if shot.get('fit') == 'contain':
                        layer = ImageOps.contain(pic, size)
                        canvas = Image.new('RGB', size, bg_color)
                        canvas.paste(layer, ((w-layer.width)//2, (h-layer.height)//2), layer if layer.mode == 'RGBA' else None)
                    else:
                        scale = max(w/pic.width, h/pic.height) * max(1, z)
                        sw, sh = min(w/scale, pic.width), min(h/scale, pic.height)
                        left = min(max(pic.width*fx-sw/2, 0), pic.width-sw)
                        top = min(max(pic.height*fy-sh/2, 0), pic.height-sh)
                        canvas = pic.resize(size, Image.Resampling.BILINEAR, (left, top, left+sw, top+sh))
                        if canvas.mode == 'RGBA':
                            base = Image.new('RGB', size, bg_color)
                            base.paste(canvas, mask=canvas)
                            canvas = base
                    if matte:
                        canvas = Image.composite(canvas, Image.new('RGB', size, bg_color), matte)
                    if box:
                        canvas.paste(ink, box[:2], ink)
                    yield canvas
    encode(name, timeline(), size, fps, audio, audio_start, volume)
