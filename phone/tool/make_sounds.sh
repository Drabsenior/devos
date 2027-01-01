#!/bin/bash
# Makes DevOS's notification sounds: a voice, nothing before it (asked 2027-01-01: the chime, and the long ring of "Needs
# you", are gone). One per Android channel.
# Needs macOS (`say`) and ffmpeg. Usage: phone/tool/make_sounds.sh   (VOICE=Daniel for another voice)
# After changing a sound, give its channel a new id in Sounds.kt: Android keeps a channel's first sound for good.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); out="$here/../android/app/src/main/res/raw"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
make() {   # name, what the voice says ("Dev O S": how the name is spoken)
  say -v "${VOICE:-Samantha}" -r 175 -o "$tmp/$1.wav" --data-format=LEI16@22050 "$2"
  # Silence is cut from both ends, so the words start at once.
  ffmpeg -v error -y -i "$tmp/$1.wav" -af \
    "aresample=48000,silenceremove=start_periods=1:start_threshold=-50dB,highpass=f=120,acompressor=threshold=-20dB:ratio=3:attack=5:release=80,loudnorm=I=-13:TP=-1.5,aresample=48000,alimiter=limit=0.84:level=false,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.1" \
    -ac 1 -c:a libopus -b:a 64k "$out/$1.ogg"
}
make devos_update "Dev O S."
make devos_task "Dev O S. Task update."

# "Needs you": louder than the others, as loud as it goes without crackling: the phone's notification volume sets the rest.
say -v "${VOICE:-Samantha}" -r 165 -o "$tmp/needs.wav" --data-format=LEI16@22050 "Dev O S needs you."
ffmpeg -v error -y -i "$tmp/needs.wav" -af \
  "aresample=48000,silenceremove=start_periods=1:start_threshold=-50dB,highpass=f=200,acompressor=threshold=-24dB:ratio=6:attack=3:release=60,loudnorm=I=-9:TP=-1,aresample=48000,volume=6dB,alimiter=limit=0.89:attack=2:release=40:level=false,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.1" \
  -ac 1 -c:a libopus -b:a 96k "$out/devos_needs_you.ogg"
