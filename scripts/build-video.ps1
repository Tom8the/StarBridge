$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$dir=Join-Path $root 'work\video-build'
$wheels=Join-Path $dir 'wheels'
New-Item -ItemType Directory -Path $wheels -Force | Out-Null
$req=Join-Path $PSScriptRoot 'video-requirements.txt'
& python -m pip download --require-hashes --no-deps --only-binary=:all: --disable-pip-version-check --platform manylinux_2_28_x86_64 --platform manylinux_2_27_x86_64 --python-version 3.13 --implementation cp --abi cp313 -d $wheels -r $req
if ($LASTEXITCODE) {throw 'Video dependencies download failed'}
Copy-Item -LiteralPath $req,(Join-Path $PSScriptRoot 'video.py'),(Join-Path $PSScriptRoot 'studio.py') -Destination $dir -Force
@'
FROM starbridge-export:1
USER root
COPY wheels /wheels
COPY video-requirements.txt /video-requirements.txt
RUN python -m pip install --no-cache-dir --no-index --no-deps --find-links=/wheels --require-hashes -r /video-requirements.txt && \
    ln -s "$(python -c 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())')" /usr/local/bin/ffmpeg && ffmpeg -version
COPY video.py /video.py
COPY studio.py /usr/local/lib/python3.13/site-packages/studio.py
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
USER 1000:1000
RUN python -I -c "import studio,av,numpy,PIL" && ffmpeg -v error -f lavfi -i color=s=64x64:d=0.1 -c:v libx264 -f null -
'@ | Set-Content -LiteralPath (Join-Path $dir 'Dockerfile') -Encoding Ascii
& docker build --pull=false --network=none -t starbridge-video:1 $dir
if ($LASTEXITCODE) {throw 'Video container build failed'}
