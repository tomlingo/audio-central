#!/usr/bin/env bash
# Builds the small ffmpeg.exe the Windows installer includes. Audio Central only uses
# ffmpeg to encode AAC when ripping a CD (Windows' own AAC encoder stops at 192 kbps),
# so this build can do just that: read 16-bit audio from a pipe, encode it with
# ffmpeg's AAC encoder, and write an .m4a file. Nothing under the GPL is enabled, so
# it's under the LGPL 2.1 or later.
#
# Cross-compiled for 64-bit Windows with MinGW-w64, on Linux:
#
#   sudo apt-get install gcc-mingw-w64-x86-64 nasm make pkg-config git
#   bash packaging/ffmpeg/build.sh <output folder>
#
# The output folder gets ffmpeg.exe, its licence (COPYING.LGPLv2.1) and BUILD.txt,
# which says exactly what was built and how. GitHub runs this in the ffmpeg workflow.
set -euo pipefail

# FFmpeg 9.1 (the n9.1 tag). To move to a newer release, change both together.
VERSION=9.1
COMMIT=74e4393595cf2b5857f0da925c4e0dd74ea306e5

if [ $# -ne 1 ]; then
  echo "usage: $0 <output folder>" >&2
  exit 2
fi
mkdir -p "$1"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "==> ffmpeg $VERSION ($COMMIT)"
git -C "$work" init -q src
git -C "$work/src" fetch -q --depth 1 https://github.com/FFmpeg/FFmpeg.git "$COMMIT"
git -C "$work/src" checkout -q FETCH_HEAD
test "$(git -C "$work/src" rev-parse HEAD)" = "$COMMIT"

options=(
  --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32-
  --enable-static --disable-shared --extra-ldflags=-static
  --extra-version=audio-central
  --disable-everything --disable-autodetect --disable-network
  --disable-doc --disable-debug --disable-ffplay --disable-ffprobe
  --disable-avdevice --disable-swscale
  --enable-protocol=file,pipe
  --enable-demuxer=pcm_s16le --enable-decoder=pcm_s16le
  --enable-encoder=aac --enable-muxer=ipod
  --enable-filter=aformat,anull,aresample
)

echo "==> configure"
cd "$work/src"
./configure "${options[@]}" > "$work/configure.log" || { tail -n 40 ffbuild/config.log; exit 1; }

# Configure quietly leaves out anything whose needs aren't met: check what matters is in.
for want in CONFIG_IPOD_MUXER CONFIG_AAC_ENCODER CONFIG_PCM_S16LE_DEMUXER CONFIG_PIPE_PROTOCOL CONFIG_FILE_PROTOCOL CONFIG_ARESAMPLE_FILTER; do
  grep -q "^#define $want 1" config_components.h || { echo "missing: $want" >&2; exit 1; }
done
if grep -q '^#define CONFIG_GPL 1' config.h; then
  echo "this build would be under the GPL" >&2
  exit 1
fi

echo "==> make"
make -j"$(nproc)" ffmpeg.exe > "$work/make.log" 2>&1 || { tail -n 40 "$work/make.log"; exit 1; }
x86_64-w64-mingw32-strip ffmpeg.exe

cp ffmpeg.exe "$out/"
cp COPYING.LGPLv2.1 "$out/"
cat > "$out/BUILD.txt" <<EOF
ffmpeg $VERSION, built for Audio Central under the GNU Lesser General Public License
2.1 or later (see COPYING.LGPLv2.1). It's unchanged ffmpeg, with only what Audio
Central uses enabled: encoding AAC into .m4a files when ripping CDs.

Source: https://github.com/FFmpeg/FFmpeg/tree/$COMMIT
  (the n$VERSION release; also https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz)
Built by: https://github.com/tomlingo/audio-central/blob/main/packaging/ffmpeg/build.sh
Compiler: $(x86_64-w64-mingw32-gcc --version | head -n 1)
Configured with:
  ./configure ${options[*]}
EOF
ls -l "$out"
