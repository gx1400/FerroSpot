# syntax=docker/dockerfile:1
#
# FerroSpot appliance image (Dockerfile name kept for Dependabot; Podman builds it too): one container, s6-overlay v3 supervising every
# service as the non-root user `ferrospot`. Build with Docker Buildx or Podman.
# Compiled stages run on the build host and cross-compile with tonistiigi/xx,
# so only the small runtime stage needs emulation on multi-arch builds.

# Base images are pinned by tag + digest directly in the FROM lines so
# Dependabot can bump them. Keep the Debian release identical across stages.

# G4KLX programs (#255): by default copied from the prebuilt artifact image that
# .github/workflows/g4klx.yml builds from this Dockerfile's g4klx-source stage
# on main, attests and pushes. G4KLX_IMAGE pins it by tag (the hash of its
# inputs, `scripts/g4klx-pin.sh hash`) and digest; `scripts/g4klx-pin.sh update`
# rewrites the line. CI verifies the pin and the attestation, and builds from
# source while the pin is stale (an upstream bump not yet published).
# G4KLX_FROM=source compiles the submodules here instead (local/dev builds).
ARG G4KLX_FROM=prebuilt
ARG G4KLX_IMAGE=ghcr.io/gx1400/ferrospot-g4klx:31a138277f331755b371cb1d@sha256:12417c563dc3103ce2f6ec534bb932284bf7f0a2c996e4cba66c06410b0eb03b

FROM --platform=$BUILDPLATFORM docker.io/tonistiigi/xx:1.10.0@sha256:40fe21f44bb8cddf1eb1226db190d0a984118f62ee02a91b77d99448d28264a6 AS xx

# --- Web UI (platform independent) ------------------------------------------
FROM --platform=$BUILDPLATFORM docker.io/library/node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web/ ./
# Writes the npm notices to dist/third-party/npm.json too (#259), and the
# gzip copies the binary sends to browsers that accept them (#267).
COPY scripts/third-party-notices.mjs scripts/precompress.mjs /src/scripts/
RUN npm run build

# --- ferrospot (Rust), cross-compiled -------------------------------------
# Tools for the build host, before TARGETPLATFORM, so all platforms share them.
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1.100.1-slim-trixie@sha256:ad7ede69a91f2774ba938f9beeb7971568f056854f269b7be7b27cfb4d72062e AS rust-tools
COPY --from=xx / /
RUN apt-get update \
 && apt-get install -y --no-install-recommends clang lld \
 && rm -rf /var/lib/apt/lists/*
# cargo-auditable writes the crate list into each binary (a linker section that
# survives `strip`), so the image scan can see the Rust dependencies.
# cargo-chef splits the dependency build into its own layer (below), so the
# build cache keeps the compiled crates until Cargo.lock changes (#255).
# Pinned versions; --locked uses each tool's own Cargo.lock, and cargo checks
# every downloaded crate against the crates.io index checksum.
ARG CARGO_AUDITABLE_VERSION=0.7.8
ARG CARGO_CHEF_VERSION=0.1.78
RUN cargo install --locked --version "${CARGO_AUDITABLE_VERSION}" cargo-auditable \
 && cargo install --locked --version "${CARGO_CHEF_VERSION}" cargo-chef \
 && rm -rf /usr/local/cargo/registry

# Recipe = the workspace's manifests and lock file with the sources stubbed
# out. It only changes when dependencies or crate layout change.
FROM rust-tools AS rust-planner
WORKDIR /src
COPY Cargo.toml Cargo.lock clippy.toml ./
COPY crates crates
RUN cargo chef prepare --recipe-path recipe.json

FROM rust-tools AS rust
ARG TARGETPLATFORM
RUN xx-apt-get install -y --no-install-recommends gcc libc6-dev
WORKDIR /src
# Dependencies only, with the same profile, packages and target as the real
# build below, which then compiles just the workspace crates.
COPY --from=rust-planner /src/recipe.json recipe.json
RUN xx-cargo chef cook --release --locked -p ferrospot -p ferrospot-sim --recipe-path recipe.json
COPY Cargo.toml Cargo.lock clippy.toml ./
COPY crates crates
COPY examples examples
COPY --from=web /src/web/dist web/dist
RUN set -e; \
    xx-cargo auditable build --release --locked -p ferrospot -p ferrospot-sim; \
    for b in ferrospot ferrospot-sim; do \
      xx-verify "target/$(xx-cargo --print-target-triple)/release/$b"; \
      install -D -m 0755 "target/$(xx-cargo --print-target-triple)/release/$b" "/out/usr/local/bin/$b"; \
    done

# --- Third-party notices of the Rust crates (#259, decision 49) -------------
# cargo-about, pinned by version and checksum (the release binaries for both
# build hosts; the one for this host is used), lists the crates in the
# binaries with their licence texts (about.toml). Runs beside the compile.
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1.100.1-slim-trixie@sha256:ad7ede69a91f2774ba938f9beeb7971568f056854f269b7be7b27cfb4d72062e AS notices
ARG CARGO_ABOUT_VERSION=0.9.3
ADD --checksum=sha256:3ad1e94ea1e63d69d1961f4fb15ccbbe9575d906111f96d2cb4dce6df48f71b4 \
    https://github.com/EmbarkStudios/cargo-about/releases/download/${CARGO_ABOUT_VERSION}/cargo-about-${CARGO_ABOUT_VERSION}-x86_64-unknown-linux-musl.tar.gz /tmp/about/
ADD --checksum=sha256:eb4d9ff6ebd2518152a8308729431a04b3836e71d2bd5ead7aea69f91a71162e \
    https://github.com/EmbarkStudios/cargo-about/releases/download/${CARGO_ABOUT_VERSION}/cargo-about-${CARGO_ABOUT_VERSION}-aarch64-unknown-linux-musl.tar.gz /tmp/about/
ARG BUILDARCH
RUN set -eux; \
    case "${BUILDARCH}" in \
      amd64) arch=x86_64 ;; \
      arm64) arch=aarch64 ;; \
      *) echo "no cargo-about binary for build host ${BUILDARCH}" >&2; exit 1 ;; \
    esac; \
    tar -xzf "/tmp/about/cargo-about-${CARGO_ABOUT_VERSION}-${arch}-unknown-linux-musl.tar.gz" \
      -C /usr/local/bin --strip-components=1 "cargo-about-${CARGO_ABOUT_VERSION}-${arch}-unknown-linux-musl/cargo-about"
WORKDIR /src
COPY Cargo.toml Cargo.lock about.toml ./
COPY crates crates
RUN cargo fetch --locked \
 && cargo about generate --locked --fail --format json -o /about.json

# The notices in the format the About page reads (scripts/third-party-notices.mjs).
FROM --platform=$BUILDPLATFORM docker.io/library/node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS notices-json
ARG CARGO_ABOUT_VERSION=0.9.3
COPY scripts/third-party-notices.mjs scripts/precompress.mjs /src/
COPY --from=notices /about.json /src/
# Plus its gzip copy (rust.json.gz), which the server sends to a browser that
# takes gzip: about 40 KB instead of 370 KB (#908).
RUN CARGO_ABOUT_VERSION="${CARGO_ABOUT_VERSION}" node /src/third-party-notices.mjs cargo /src/about.json \
      /out/usr/share/ferrospot/third-party/rust.json \
 && node /src/precompress.mjs /out/usr/share/ferrospot/third-party \
 && test -s /out/usr/share/ferrospot/third-party/rust.json.gz

# --- Go toolchain for m17-gateway (decision 51), on the build host ---------
# Its FROM line is an input of the artifact's tag hash too (g4klx-pin.sh).
FROM --platform=$BUILDPLATFORM docker.io/library/golang:1.27.5-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS go
# m17-gateway's Go modules, fetched here (this image has the CA roots; the
# g4klx-source stage doesn't). go.sum pins every module's hash, and the build
# below runs offline from this cache. The go.mod/go.sum are container/m17's:
# upstream's with patched modules (container/m17/README.md), hashed into the
# artifact's tag by g4klx-pin.sh.
COPY container/m17/go.mod container/m17/go.sum /m17/
RUN GOMODCACHE=/go-mod GOFLAGS=-mod=readonly GOTOOLCHAIN=local go -C /m17 mod download

# --- G4KLX programs at the pinned submodule commits, cross-compiled ---------
# Everything from here to the next FROM is an input of the artifact's tag hash.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-20261218-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS g4klx-source
COPY --from=xx / /
RUN apt-get update \
 && apt-get install -y --no-install-recommends clang lld llvm make nlohmann-json3-dev patch \
 && rm -rf /var/lib/apt/lists/*
ARG TARGETPLATFORM
# libcurl4-openssl-dev only for DStarGateway's <curl/curl.h>: it links a stub
# (build-g4klx.sh), and libboost-dev is header-only there.
RUN xx-apt-get install -y --no-install-recommends libc6-dev libstdc++-14-dev libgcc-14-dev libmosquitto-dev \
      libcurl4-openssl-dev libboost-dev
COPY upstream /src
COPY container/m17/go.mod container/m17/go.sum /src/m17/
# FerroSpot's source patches for m17-gateway (container/m17/README.md), in
# name order. --fuzz=0: a patch that no longer fits the pinned commit exactly
# fails the build.
COPY container/m17/patches /usr/local/lib/g4klx/m17-patches
RUN for p in /usr/local/lib/g4klx/m17-patches/*.patch; do \
      echo "m17: applying ${p##*/}" && patch -d /src/m17 -p1 --fuzz=0 < "$p" || exit 1; \
    done
COPY container/build-g4klx.sh /usr/local/lib/g4klx/build-g4klx.sh
COPY container/oled /usr/local/lib/g4klx/oled
# Submodule commits, passed in by CI (`git submodule status`).
ARG MMDVMHOST_REF=unknown
ARG DMRGATEWAY_REF=unknown
ARG YSFCLIENTS_REF=unknown
ARG MMDVM_DISPLAY_REF=unknown
ARG DSTARGATEWAY_REF=unknown
RUN MMDVMHOST_REF="${MMDVMHOST_REF}" DMRGATEWAY_REF="${DMRGATEWAY_REF}" \
    YSFCLIENTS_REF="${YSFCLIENTS_REF}" MMDVM_DISPLAY_REF="${MMDVM_DISPLAY_REF}" \
    DSTARGATEWAY_REF="${DSTARGATEWAY_REF}" \
    sh /usr/local/lib/g4klx/build-g4klx.sh /src /out
# Build info, in the artifact and the image. G4KLX_INPUTS = the tag hash.
ARG G4KLX_INPUTS=unknown
RUN mkdir -p /out/usr/local/share/ferrospot \
 && printf '%s\n' "inputs=${G4KLX_INPUTS}" "MMDVMHost=${MMDVMHOST_REF}" \
      "DMRGateway=${DMRGATEWAY_REF}" "YSFClients=${YSFCLIENTS_REF}" \
      "MMDVM-Display=${MMDVM_DISPLAY_REF}" "DStarGateway=${DSTARGATEWAY_REF}" \
      "platform=${TARGETPLATFORM}" \
      > /out/usr/local/share/ferrospot/g4klx-build-info
# m17-gateway (jancona/m17, Apache-2.0, decision 51, #274) from the pinned
# submodule: pure Go, so CGO off and Go's own cross-compiler for the target.
# -trimpath and an empty build ID keep the binary reproducible. Its voice
# clips (link announcements, /INFO) and licence come along, with
# FerroSpot's patches as the notice of changed source (Apache-2.0 §4(b)).
# The patches' own tests (gateway commands, echo, the control service) run
# first, on the build host: a patch that applies but no longer works fails
# the build.
COPY --from=go /usr/local/go /usr/local/go
COPY --from=go /go-mod /tmp/go-mod
ARG TARGETARCH
ARG TARGETVARIANT
ARG M17_REF=unknown
RUN export PATH="/usr/local/go/bin:$PATH" GOTOOLCHAIN=local GOFLAGS=-mod=readonly GOPROXY=off \
    GOCACHE=/tmp/go-cache GOMODCACHE=/tmp/go-mod CGO_ENABLED=0 \
 && go -C /src/m17/cmd/m17-gateway test -count=1 \
      -run '^Test(CommandFor|OpenRTXAddresses|Echo|Info(Packet)?StaysLocal|LinkRequest|UnlinkRequest|SameLinkRequest|HostfileReload|SwitchAnnouncements|SwitchAnnouncedOnce|SwitchMidOverStaysOnOldReflector|ReplacedClientSilenced|NoLinkChangeAfterClose|PutLinkTrailingData|ControlService|ControlStaleSocket|ControlConfig|ControlOff|Ctl|MQTT(Commands|CommandNow|CommandRefusals|EmptyIgnored|AndSocketAgree|CommandsConfig|CommandsDefaultOff|CommandID|CommandNoID|CommandBadID|CommandIDOnRefusal|HandleDoesNotBlock|ConcurrentIDs)|CheckConfig|(Link)?Announcement|(RelayedOver|JoinedOver)CarriesStationID)' . \
 && go -C /src/m17/inet test -count=1 \
      -run '^Test(NoAnswerWhilePinged|PingWhileLinkingResendsCONN|ACKNLinksWhilePinged)$' . \
 && GOOS=linux GOARCH="${TARGETARCH}" GOARM="${TARGETVARIANT#v}" \
    go -C /src/m17/cmd/m17-gateway build -trimpath -ldflags="-s -w -buildid=" \
      -o /out/usr/local/bin/m17-gateway . \
 && mkdir -p /out/usr/local/share/m17-gateway /out/usr/share/doc/m17-gateway \
 && cp -R /src/m17/cmd/m17-gateway/audio /out/usr/local/share/m17-gateway/audio \
 && cp /src/m17/LICENSE /out/usr/share/doc/m17-gateway/LICENSE \
 && mkdir /out/usr/share/doc/m17-gateway/patches \
 && cp /usr/local/lib/g4klx/m17-patches/*.patch /out/usr/share/doc/m17-gateway/patches/ \
 && printf '%s\n' "m17=${M17_REF}" >> /out/usr/local/share/ferrospot/g4klx-build-info \
 && rm -rf /tmp/go-cache /tmp/go-mod

# The artifact image: only /out, for every platform (g4klx.yml).
FROM scratch AS g4klx-artifact
COPY --from=g4klx-source /out/ /out/

# DL3006: G4KLX_IMAGE carries the tag and digest (see the ARG at the top);
# g4klx-${G4KLX_FROM} names one of the two stages above.
# hadolint ignore=DL3006
FROM ${G4KLX_IMAGE} AS g4klx-prebuilt
# hadolint ignore=DL3006
FROM g4klx-${G4KLX_FROM} AS g4klx

# --- s6-overlay, checksum-pinned --------------------------------------------
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-20261218-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS s6
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG S6_OVERLAY_VERSION=3.2.3.2
ARG TARGETARCH
ARG TARGETVARIANT
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    case "${TARGETARCH}${TARGETVARIANT}" in \
      amd64) arch=x86_64;  sum=e6befcc96a437a3831386ecfc51808c5d3e939dc5fe3c02ae9284599e8aa2408 ;; \
      arm64) arch=aarch64; sum=b17f17a82e7a515c682a91edaf2ffdabb73f891981b6c1fd712115693a2f8b4c ;; \
      armv7) arch=armhf;   sum=64fc0a4d8917658e6da5f5878e2e410e92b60faf3d39a9bef1452dabe031dd40 ;; \
      *) echo "unsupported platform ${TARGETARCH}${TARGETVARIANT}" >&2; exit 1 ;; \
    esac; \
    base="https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}"; \
    curl -fsSLo /tmp/noarch.tar.xz "${base}/s6-overlay-noarch.tar.xz"; \
    curl -fsSLo /tmp/arch.tar.xz "${base}/s6-overlay-${arch}.tar.xz"; \
    echo "5379750ed30a84bbd2e2dd74847ba6b5bd29cd0b2e3ea2ec58049b57eb2eda12  /tmp/noarch.tar.xz" | sha256sum -c -; \
    echo "${sum}  /tmp/arch.tar.xz" | sha256sum -c -; \
    mkdir /out; \
    tar -C /out -Jxpf /tmp/noarch.tar.xz; \
    tar -C /out -Jxpf /tmp/arch.tar.xz

# --- Runtime ------------------------------------------------------------------
# Layers go from rarely to often changed (#256), so a hotspot's update pulls
# only the top ones: a registry blob is shared by content, but a build can only
# reuse a cached layer when every layer below it is cached too. Measured
# compressed sizes per platform are in docs/architecture.md ("Image layers").
FROM docker.io/library/debian:trixie-20261218-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG FSP_UID=1000
# Packages and accounts: changes only with the base image or this list. The
# weekly upgrade below brings the packages up to date.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libmosquitto1 mosquitto \
 && rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/cache/debconf/*-old /var/lib/dpkg/*-old \
 && groupadd --gid "${FSP_UID}" ferrospot \
 && useradd --uid "${FSP_UID}" --gid ferrospot --no-create-home --home-dir /data --shell /usr/sbin/nologin ferrospot \
 && mkdir -p /config /data /backup /usr/local/lib/ferrospot \
 && chown ferrospot:ferrospot /config /data /backup \
 && chmod 0700 /config /data /backup \
 && find / -xdev -perm /6000 -exec chmod a-s {} +
# `upgrade` pulls Debian security fixes published after the base snapshot, so
# this layer holds only the packages that changed since then.
# UPGRADE_EPOCH (CI passes the ISO week, scripts/upstream-refs.sh) is part of
# this step's cache key, so a cached layer is reused within a week at most and
# the weekly scheduled build always runs the upgrade again (#255).
# The setuid strip runs again because an upgraded package brings its setuid
# tools (su, passwd, mount, ...) back. s6-overlay is copied in after it on
# purpose: s6-overlay-suexec must stay setuid.
# The broker is moved because AppArmor matches programs by path. Rootless Podman
# runs containers unconfined, so a host with its own profile for
# /usr/sbin/mosquitto (Ubuntu 26.04 has one) applied it to ours and denied our
# config file. A symlink wouldn't help: AppArmor sees the real path. It moves
# here, after the upgrade, so an upgraded broker is the one that runs.
ARG UPGRADE_EPOCH=none
RUN echo "upgrade epoch: ${UPGRADE_EPOCH}" \
 && apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/* /var/log/apt /var/log/dpkg.log /var/cache/debconf/*-old /var/lib/dpkg/*-old \
 && find / -xdev -perm /6000 -exec chmod a-s {} + \
 && mkdir -p /usr/local/lib/ferrospot \
 && mv /usr/sbin/mosquitto /usr/local/lib/ferrospot/mosquitto \
 && rm /etc/localtime \
 && cp /usr/share/zoneinfo/Etc/UTC /etc/localtime
# The step above strips Debian's setuid tools (su, passwd, mount, ...). s6-overlay
# is copied in after it on purpose: s6-overlay-suexec must stay setuid.
# /etc/localtime becomes a plain file (still UTC) so that compose's read-only
# mount of the host's /etc/localtime lands on it (#220): over Debian's symlink
# it would land on zoneinfo/Etc/UTC instead, and `TZ=UTC` would show local time.
COPY --from=s6 /out/ /
# s6-overlay as non-root needs to own /run. /run/ferrospot is the mount point of
# an optional tmpfs; it gets the tmpfs mode because older runc versions copy the mode of
# the existing directory on a restart. Nothing copied in later writes to /run.
RUN chown -R ferrospot:ferrospot /run \
 && install -d -o ferrospot -g ferrospot -m 1777 /run/ferrospot
# Changes with an upstream bump.
COPY --from=g4klx /out/ /
# Example configs (simulator.toml = null modem, for FSP_SIMULATOR=1).
COPY examples/ /usr/share/ferrospot/examples/
COPY rootfs/ /
# Rust third-party notices: change with Cargo.lock.
COPY --from=notices-json /out/ /
# DVRef host-file snapshot (filled by the image workflow; may be just README).
# Below the binary: it changes with the DVRef data, not with our code.
COPY hostfiles/ /usr/share/ferrospot/hostfiles/
# ferrospot and the web UI in it: changes with nearly every merge, so last.
COPY --from=rust /out/ /

LABEL org.opencontainers.image.title="FerroSpot" \
      org.opencontainers.image.description="Containerized MMDVM digital voice hotspot" \
      org.opencontainers.image.licenses="GPL-3.0-or-later AND GPL-2.0-or-later AND BSD-3-Clause"

ENV S6_BEHAVIOUR_IF_STAGE2_FAILS=2 \
    S6_VERBOSITY=1 \
    FSP_CONFIG=/config/ferrospot.toml \
    FSP_LISTEN=127.0.0.1:8080
# Numeric UID:GID does not load /etc/group supplementary groups; device group
# access (such as host dialout) is granted at runtime via `group_add`.
USER ${FSP_UID}:${FSP_UID}
VOLUME ["/config", "/data", "/backup"]
ENTRYPOINT ["/init"]

# What this build is, for the About page (#259): passed in by CI
# (scripts/upstream-refs.sh). Last, so a new commit changes no earlier layer.
# FERROSPOT_VERSION (#420) is read at run time like the rest, not compiled
# in, so a new version rebuilds no Rust or web layer; without it the binary
# reports its Cargo.toml version as `X.Y.Z-dev+unknown`.
ARG FERROSPOT_VERSION=unknown
ARG FERROSPOT_COMMIT=unknown
ARG FERROSPOT_REFNAME=unknown
ARG FERROSPOT_BUILD_DATE=unknown
ARG MMDVMHOST_REF=unknown
ARG DMRGATEWAY_REF=unknown
ARG YSFCLIENTS_REF=unknown
ARG MMDVM_DISPLAY_REF=unknown
ARG DSTARGATEWAY_REF=unknown
ARG M17_REF=unknown
ENV FSP_BUILD_VERSION=${FERROSPOT_VERSION} \
    FSP_BUILD_COMMIT=${FERROSPOT_COMMIT} \
    FSP_BUILD_REF=${FERROSPOT_REFNAME} \
    FSP_BUILD_DATE=${FERROSPOT_BUILD_DATE} \
    FSP_BUILD_MMDVMHOST=${MMDVMHOST_REF} \
    FSP_BUILD_DMRGATEWAY=${DMRGATEWAY_REF} \
    FSP_BUILD_YSFCLIENTS=${YSFCLIENTS_REF} \
    FSP_BUILD_MMDVM_DISPLAY=${MMDVM_DISPLAY_REF} \
    FSP_BUILD_DSTARGATEWAY=${DSTARGATEWAY_REF} \
    FSP_BUILD_M17=${M17_REF}
