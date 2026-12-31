#!/bin/bash
# Builds the DevOS helper (helper/, ADR 0048) without an invitation or a signature: companion/src/guest.ts adds both for
# each person. The companion runs this by itself when it's missing or its code has changed; by hand: npm run build:helper
set -euo pipefail
cd "$(dirname "$0")/.."
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
NDK=$(ls -d "$SDK"/ndk/*/toolchains/llvm/prebuilt/*/bin 2>/dev/null | sort -V | tail -1)
[ -n "$NDK" ] || { echo "error: Android's NDK isn't installed (Android Studio, SDK Manager, SDK Tools)"; exit 1; }
[ -n "${JAVA_HOME:-}" ] || export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
[ -x "$JAVA_HOME/bin/java" ] || { echo "error: no Java found: install Android Studio or set JAVA_HOME"; exit 1; }
export ANDROID_HOME="$SDK" PATH="$PATH:/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin"
command -v go >/dev/null || { echo "error: Go isn't installed (brew install go)"; exit 1; }
LIBS=../helper/app/src/main/jniLibs
echo "Building the program inside it"
one() { mkdir -p "$LIBS/$1"; (cd tailnet && CGO_ENABLED=1 GOOS=android GOARCH=$2 GOARM=7 CC="$NDK/$3" go build -trimpath -ldflags="-s -w" -o "../$LIBS/$1/libguest.so" ./guest); }
one arm64-v8a arm64 aarch64-linux-android26-clang
one armeabi-v7a arm armv7a-linux-androideabi26-clang
echo "Building the app"
(cd ../helper && ./gradlew -q --console=plain assembleRelease)
mkdir -p bin
cp ../helper/app/build/outputs/apk/release/app-release-unsigned.apk bin/devos-helper.apk
echo "bin/devos-helper.apk"
