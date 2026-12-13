#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

: "${ANDROID_JAR:?Set ANDROID_JAR to the Android API 35 android.jar}"
: "${ANDROID_TOOLS:?Set ANDROID_TOOLS to the Android Build-Tools 35.0.0 directory}"
: "${RESTO_ANDROID_KEYSTORE:?Set RESTO_ANDROID_KEYSTORE to a signing keystore path}"
: "${RESTO_ANDROID_ALIAS:?Set RESTO_ANDROID_ALIAS to the signing key alias}"
: "${RESTO_ANDROID_STORE_PASS:?Set the keystore password as an environment variable}"
: "${RESTO_ANDROID_KEY_PASS:?Set the signing key password as an environment variable}"

mkdir -p build
build=$(mktemp -d "$PWD/build/work.XXXXXXXX")
trap 'rm -rf "$build"' EXIT
mkdir -p "$build/generated" "$build/classes" "$build/dex" "$build/native"
webrtc="${RESTO_WEBRTC_AAR:-$PWD/build/webrtc.aar}"
if [ ! -f "$webrtc" ]; then
  echo 'WebRTC AAR is missing. Run android/fetch-webrtc.sh.' >&2
  exit 1
fi
zxing="${RESTO_ZXING_JAR:-$PWD/build/zxing-core.jar}"
if [ ! -f "$zxing" ]; then
  mkdir -p "$(dirname "$zxing")"
  curl -fsSL https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar -o "$zxing.tmp"
  mv "$zxing.tmp" "$zxing"
fi
printf '%s  %s\n' '8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82' "$zxing" | sha256sum -c -
unzip -p "$webrtc" classes.jar > "$build/webrtc.jar"
unzip -q "$webrtc" 'jni/*/libjingle_peerconnection_so.so' -d "$build/native"
mv "$build/native/jni" "$build/native/lib"

"$ANDROID_TOOLS/aapt2" compile --dir app/src/main/res -o "$build/res.zip"
"$ANDROID_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest app/src/main/AndroidManifest.xml \
  --java "$build/generated" -A app/src/main/assets -o "$build/unsigned.apk" "$build/res.zip"

find app/src/main/java "$build/generated" -name '*.java' -print > "$build/sources"
javac --release 8 -encoding UTF-8 -classpath "$ANDROID_JAR:$build/webrtc.jar:$zxing" -d "$build/classes" @"$build/sources"
jar --create --file "$build/classes.jar" -C "$build/classes" .
"$ANDROID_TOOLS/d8" --min-api 26 --lib "$ANDROID_JAR" --output "$build/dex" "$build/classes.jar" "$build/webrtc.jar" "$zxing"
zip -q -j "$build/unsigned.apk" "$build/dex/"*.dex
(cd "$build/native" && zip -qr "$build/unsigned.apk" lib)
"$ANDROID_TOOLS/zipalign" -f 4 "$build/unsigned.apk" "$build/aligned.apk"
"$ANDROID_TOOLS/apksigner" sign --ks "$RESTO_ANDROID_KEYSTORE" --ks-key-alias "$RESTO_ANDROID_ALIAS" \
  --ks-pass env:RESTO_ANDROID_STORE_PASS --key-pass env:RESTO_ANDROID_KEY_PASS \
  --v4-signing-enabled false --out "$build/resto-staff.apk" "$build/aligned.apk"
"$ANDROID_TOOLS/apksigner" verify "$build/resto-staff.apk"
mv "$build/resto-staff.apk" build/resto-staff.apk
echo 'APK: android/build/resto-staff.apk'
