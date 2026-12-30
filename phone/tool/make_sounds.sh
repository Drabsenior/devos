#!/bin/bash
# Makes DevOS's notification sounds: its chime, then a voice (asked 2026-12-26). One per Android channel.
# Needs macOS (`say`) and ffmpeg. Usage: phone/tool/make_sounds.sh   (VOICE=Daniel for another voice)
# After changing a sound, give its channel a new id in Sounds.kt: Android keeps a channel's first sound for good.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); out="$here/../android/app/src/main/res/raw"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
make() {   # name, what the voice says ("Dev O S": how the name is spoken)
  say -v "${VOICE:-Samantha}" -r 175 -o "$tmp/$1.wav" --data-format=LEI16@22050 "$2"
  # The voice starts as the chime fades (0.75 s), both evened out to the same loudness.
  ffmpeg -v error -y -i "$here/chime.ogg" -i "$tmp/$1.wav" -filter_complex \
    "[0]aresample=48000,volume=-3dB,apad=whole_dur=6[c];[1]aresample=48000,silenceremove=start_periods=1:start_threshold=-50dB,highpass=f=120,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-13:TP=-1.5,aresample=48000,adelay=750[v];[c][v]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.84:level=false,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.1" \
    -ac 1 -c:a libopus -b:a 64k "$out/$1.ogg"
}
make devos_update "Dev O S."
make devos_task "Dev O S. Task update."
make devos_needs_you "Dev O S needs you."
