#!/bin/bash
# Makes DevOS's notification sounds: its chime, then a voice (asked 2026-12-26). One per Android channel. "Needs you"
# instead rings long and loud before its voice (asked 2026-12-31: the chime was over before it was noticed).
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

# "Needs you": three rings of 1.5 s (four quick notes up, the top one trilling like a bell), then the voice. High notes
# with overtones, where a phone's speaker is loudest and ears are sharpest.
P=1.5
note() {   # start in the ring, seconds, Hz, how fast it fades, how deep it trills (0 to 1)
  local t="(mod(t,$P)-$1)"
  echo "between($t,0,$2)*min(1,$t/0.004)*min(1,($2-$t)/0.03)*exp(-$4*$t)*(1-$5*(0.5+0.5*sin(2*PI*15*$t)))*(sin(2*PI*$3*t)+0.55*sin(4*PI*$3*t)+0.3*sin(6*PI*$3*t))"
}
ring="0.4*($(note 0 0.14 1047 6 0)+$(note 0.13 0.14 1319 6 0)+$(note 0.26 0.14 1568 6 0)+$(note 0.39 0.95 2093 1.2 0.7))"
ffmpeg -v error -y -f lavfi -i "aevalsrc='$ring':s=48000:d=4.5" "$tmp/ring.wav"
say -v "${VOICE:-Samantha}" -r 165 -o "$tmp/needs.wav" --data-format=LEI16@22050 "Dev O S needs you."
# As loud as it goes without crackling: the phone's notification volume sets the rest.
ffmpeg -v error -y -i "$tmp/ring.wav" -i "$tmp/needs.wav" -filter_complex \
  "[0]acompressor=threshold=-18dB:ratio=4:attack=2:release=60,volume=12dB,apad=whole_dur=8[r];[1]aresample=48000,silenceremove=start_periods=1:start_threshold=-50dB,highpass=f=200,acompressor=threshold=-24dB:ratio=6:attack=3:release=60,loudnorm=I=-9:TP=-1,aresample=48000,volume=6dB,adelay=4500[v];[r][v]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.89:attack=2:release=40:level=false,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.1" \
  -ac 1 -c:a libopus -b:a 96k "$out/devos_needs_you.ogg"
