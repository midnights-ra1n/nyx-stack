#!/bin/sh
# Looks for known vulnerabilities in what Nyx ships or names without building it: the Alpine
# packages of the agent's image, the PocketBase executable, and the images of compose.yaml.
# Needs `make pocketbase ARCH=amd64` and the `agent-base` stage, tagged nyx-agent-base.
# Only flaws that already have a fix count: the others leave nothing to do.
set -eu
cd "$(dirname "$0")/../.."

# By digest, as a tag can be moved. The vulnerabilities themselves are downloaded at each run.
TRIVY=aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/pocketbase"
cp dist/pb/amd64/pocketbase "$work/pocketbase/"
docker save nyx-agent-base -o "$work/agent.tar"

failed=
# scan <severities> <what> <trivy arguments>: goes on after a failure, to report them all.
scan() {
  severities=$1 what=$2
  shift 2
  echo "== $what ($severities)"
  docker run --rm -v "$work:/work:ro" -v nyx-trivy:/root/.cache "$TRIVY" "$@" \
    --scanners vuln --severity "$severities" --ignore-unfixed --quiet --exit-code 1 || failed="$failed $what"
}

scan HIGH,CRITICAL agent-image image --input /work/agent.tar
scan HIGH,CRITICAL pocketbase rootfs /work/pocketbase

# Others build these, and always carry some flaw of a library they have yet to update: only a
# critical one means that the version named in compose.yaml has to move.
images=$(sed -n 's/^ *image: \([^$]*\)$/\1/p' packaging/docker/compose.yaml)
[ -n "$images" ] || { echo "No image found in compose.yaml" >&2; exit 1; }
for image in $images; do
  scan CRITICAL "$image" image --image-src remote "$image"
done

[ -z "$failed" ] || { echo "Vulnerable:$failed" >&2; exit 1; }
