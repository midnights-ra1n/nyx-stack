#!/bin/sh
# Makes the key that signs each release's SHA256SUMS, once.
#
# Run it on any machine with OpenSSL, keep private.pem somewhere safe and offline, and
# paste it into the repository secret RELEASE_SIGNING_KEY. Then put the public key it prints
# in packaging/install-server.sh, packaging/update.sh and crates/nyx-monitor/src/ingest.rs.
# Installed servers trust the public key they came with: a new key means that every server
# must be updated once by hand, with install-server.sh.
set -eu
out=${1:-nyx-release-signing}
[ ! -e "$out/private.pem" ] || { echo "$out/private.pem exists already: nothing done" >&2; exit 1; }
umask 077
mkdir -p "$out"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$out/private.pem"
echo "Private key: $out/private.pem"
echo "Public key:  $(openssl pkey -in "$out/private.pem" -pubout -outform DER | base64 | tr -d '\n')"
