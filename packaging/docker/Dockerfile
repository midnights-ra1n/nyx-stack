# Assembles images from the binaries in dist/, built by `make bins` (static musl).
# Compiling once per architecture on native runners is far faster than under QEMU,
# and the images then hold exactly the binaries shipped in the packages.
FROM alpine:3.25 AS base
# Upgraded, as Alpine fixes its packages more often than it publishes its image.
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 nyx
COPY LICENSE THIRD-PARTY.md licenses/UFL-1.0.txt /usr/share/doc/nyx/

# The servers are static binaries that never run a shell, so their images start from
# scratch: no busybox or apk, nothing for a scanner to flag. PocketBase is embedded
# in these binaries, and its data lives in this volume.
FROM base AS rootfs
RUN install -d -o nyx /out/data && install -d -m 1777 /out/tmp

FROM scratch AS server
COPY --from=base /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=base /usr/share/zoneinfo /usr/share/zoneinfo
COPY --from=base /etc/passwd /etc/group /etc/
COPY --from=base /usr/share/doc/nyx /usr/share/doc/nyx
COPY --from=rootfs /out /
ENV NYX_DATA_DIR=/data
VOLUME /data

FROM server AS monitor
ARG TARGETARCH
COPY dist/linux-${TARGETARCH}/nyx-monitor /usr/local/bin/
COPY dist/linux-${TARGETARCH}/nyx-notify /usr/local/bin/
COPY dist/linux-amd64/nyx-agent /usr/share/nyx/agents/nyx-agent-linux-x86_64
COPY dist/linux-arm64/nyx-agent /usr/share/nyx/agents/nyx-agent-linux-aarch64
USER nyx
EXPOSE 8081
ENTRYPOINT ["nyx-monitor"]

FROM server AS manager
ARG TARGETARCH
COPY dist/linux-${TARGETARCH}/nyx-manager /usr/local/bin/
COPY dist/linux-${TARGETARCH}/nyx-notify /usr/local/bin/
USER nyx
EXPOSE 8082
ENTRYPOINT ["nyx-manager"]

# The optional shared database. See docs/deployment.md before publishing its port.
FROM server AS db
ARG TARGETARCH
COPY dist/linux-${TARGETARCH}/nyx-db /usr/local/bin/
USER nyx
EXPOSE 8090
ENTRYPOINT ["nyx-db"]

# All that the agent's image holds besides Nyx: what packaging/docker/audit.sh looks at.
FROM base AS agent-base
RUN apk add --no-cache smartmontools

# Runs as root with host namespaces: see docs/deployment.md.
FROM agent-base AS agent
ARG TARGETARCH
COPY dist/linux-${TARGETARCH}/nyx-agent /usr/local/bin/
ENTRYPOINT ["nyx-agent", "run"]
