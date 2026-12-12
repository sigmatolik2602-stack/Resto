#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
out=$(mktemp "$PWD/build/webrtc.XXXXXXXX")
trap 'rm -f "$out"' EXIT
curl --fail --location --max-time 90 \
  https://repo.maven.apache.org/maven2/io/github/webrtc-sdk/android/150.7871.10/android-150.7871.10.aar -o "$out"
printf '%s  %s\n' 'a7fce0bd117e52e7dcf5f89a8a706ff4b7c03fb54f496fb404a03f87b215e343' "$out" | sha256sum -c -
mv "$out" build/webrtc.aar
