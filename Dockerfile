# syntax=docker/dockerfile:1
#
# FerroSpot appliance image (Dockerfile name kept for Dependabot; Podman builds it too): one container, s6-overlay v3 supervising every
# service as the non-root user `ferrospot`. Build with Docker Buildx or Podman.
# Compiled stages run on the build host and cross-compile with tonistiigi/xx,
# so only the small runtime stage needs emulation on multi-arch builds.

# Base images are pinned by tag + digest directly in the FROM lines so
# Dependabot can bump them. Keep the Debian release identical across stages.

FROM --platform=$BUILDPLATFORM docker.io/tonistiigi/xx:1.10.0@sha256:40fe21f44bb8cddf1eb1226db190d0a984118f62ee02a91b77d99448d28264a6 AS xx

# --- Web UI (platform independent) ------------------------------------------
FROM --platform=$BUILDPLATFORM docker.io/library/node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web/ ./
RUN npm run build

# --- ferrospot (Rust), cross-compiled -------------------------------------
# Tools for the build host, before TARGETPLATFORM, so all platforms share them.
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578 AS rust-tools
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

# --- G4KLX programs at the pinned submodule commits, cross-compiled ---------
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS g4klx
COPY --from=xx / /
RUN apt-get update \
 && apt-get install -y --no-install-recommends clang lld llvm make nlohmann-json3-dev \
 && rm -rf /var/lib/apt/lists/*
ARG TARGETPLATFORM
RUN xx-apt-get install -y --no-install-recommends libc6-dev libstdc++-14-dev libgcc-14-dev libmosquitto-dev
COPY upstream /src
COPY container/build-g4klx.sh /usr/local/lib/g4klx/build-g4klx.sh
COPY container/oled /usr/local/lib/g4klx/oled
# Submodule commits, passed in by CI (`git submodule status`).
ARG MMDVMHOST_REF=unknown
ARG DMRGATEWAY_REF=unknown
ARG YSFCLIENTS_REF=unknown
ARG MMDVM_DISPLAY_REF=unknown
RUN MMDVMHOST_REF="${MMDVMHOST_REF}" DMRGATEWAY_REF="${DMRGATEWAY_REF}" \
    YSFCLIENTS_REF="${YSFCLIENTS_REF}" MMDVM_DISPLAY_REF="${MMDVM_DISPLAY_REF}" \
    sh /usr/local/lib/g4klx/build-g4klx.sh /src /out

# --- s6-overlay, checksum-pinned --------------------------------------------
FROM --platform=$BUILDPLATFORM docker.io/library/debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS s6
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
FROM docker.io/library/debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG FSP_UID=1000
# `upgrade` pulls Debian security fixes published after the base snapshot.
# UPGRADE_EPOCH (CI passes the ISO week, scripts/upstream-refs.sh) is part of
# this step's cache key, so a cached layer is reused within a week at most and
# the weekly scheduled build always runs the upgrade again (#255).
ARG UPGRADE_EPOCH=none
RUN echo "upgrade epoch: ${UPGRADE_EPOCH}" \
 && apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends ca-certificates libmosquitto1 mosquitto \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid "${FSP_UID}" ferrospot \
 && useradd --uid "${FSP_UID}" --gid ferrospot --no-create-home --home-dir /data --shell /usr/sbin/nologin ferrospot \
 && mkdir -p /config /data /backup \
 && chown ferrospot:ferrospot /config /data /backup \
 && chmod 0700 /config /data /backup \
 && find / -xdev -perm /6000 -exec chmod a-s {} + \
 && mkdir -p /usr/local/lib/ferrospot \
 && mv /usr/sbin/mosquitto /usr/local/lib/ferrospot/mosquitto
# The step above strips Debian's setuid tools (su, passwd, mount, ...). s6-overlay
# is copied in after it on purpose: s6-overlay-suexec must stay setuid.
# The broker is moved because AppArmor matches programs by path. Rootless Podman
# runs containers unconfined, so a host with its own profile for
# /usr/sbin/mosquitto (Ubuntu 26.04 has one) applied it to ours and denied our
# config file. A symlink wouldn't help: AppArmor sees the real path.
COPY --from=s6 /out/ /
COPY --from=g4klx /out/ /
COPY --from=rust /out/ /
COPY rootfs/ /
# Example configs (simulator.toml = null modem, for FSP_SIMULATOR=1).
COPY examples/ /usr/share/ferrospot/examples/
# DVRef host-file snapshot (filled by the image workflow; may be just README).
COPY hostfiles/ /usr/share/ferrospot/hostfiles/
# s6-overlay as non-root needs to own /run. /run/ferrospot is the mount point of
# an optional tmpfs; it gets the tmpfs mode because older runc versions copy the mode of
# the existing directory on a restart.
RUN chown -R ferrospot:ferrospot /run \
 && install -d -o ferrospot -g ferrospot -m 1777 /run/ferrospot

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
