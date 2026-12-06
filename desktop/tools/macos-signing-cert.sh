#!/bin/sh
# Makes the self-signed certificate the release workflow signs the macOS app with, once.
#
# Why: macOS lets an app read its keychain items without asking only while its signature
# matches the one that saved them. An ad-hoc signature (no certificate) changes with every
# build, so after each update macOS asks again for the saved server passwords. Signed with the
# same certificate every time, the app keeps its access across updates. It is not an Apple
# Developer ID: Gatekeeper still asks once before the first launch, as today.
#
# Run it on any machine with OpenSSL 3, keep the files it writes somewhere safe and offline,
# then add two repository secrets: MACOS_SIGNING_P12 (the base64 text) and
# MACOS_SIGNING_P12_PASSWORD. Use the same certificate for every release: a new one makes
# macOS ask once more, after the update that brings it.
set -eu
out=${1:-nyx-macos-signing}
mkdir -p "$out"
umask 077
password=$(openssl rand -hex 24)
openssl req -x509 -newkey rsa:3072 -sha256 -days 7300 -nodes \
  -subj "/CN=Nyx Desktop" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "basicConstraints=critical,CA:false" \
  -keyout "$out/key.pem" -out "$out/cert.pem" 2>/dev/null
# -legacy: macOS's `security import` reads only the older PKCS#12 ciphers.
openssl pkcs12 -export -legacy -inkey "$out/key.pem" -in "$out/cert.pem" -out "$out/nyx-signing.p12" -passout "pass:$password"
base64 < "$out/nyx-signing.p12" | tr -d '\n' > "$out/MACOS_SIGNING_P12.txt"
printf '%s' "$password" > "$out/MACOS_SIGNING_P12_PASSWORD.txt"
rm "$out/key.pem"
echo "Written to $out/: paste MACOS_SIGNING_P12.txt and MACOS_SIGNING_P12_PASSWORD.txt into the repository's secrets."
