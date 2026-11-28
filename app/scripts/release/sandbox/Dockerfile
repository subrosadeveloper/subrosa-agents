# Linux sandbox for the release runner: the box's OS release (Ubuntu 26.04) with sudo-rs selected as on the server
# (Ifso 2026-11-06), the Bun version pinned in CI (checksum-verified), and what the app tests call: initdb/postgres,
# jq, lsof, bc (the exit script calls /usr/bin/bc), curl (found missing by the first whole-queue run: 4 updates held on a missing tool, not on their code).
FROM ubuntu:26.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
      python3 git sudo openssh-client curl unzip ca-certificates nodejs util-linux procps lsb-release sudo-rs jq lsof bc postgresql >/dev/null \
 && update-alternatives --set sudo /usr/lib/cargo/bin/sudo \
 && ln -sf /usr/lib/cargo/bin/visudo /usr/sbin/visudo \
 && rm -rf /var/lib/apt/lists/*
ARG BUN_VERSION=1.4.4
RUN set -e; arch=$(uname -m); case "$arch" in aarch64) a=aarch64;; x86_64) a=x64;; esac; \
    cd /tmp; base=https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}; \
    curl -fsSLO "$base/bun-linux-$a.zip"; curl -fsSLO "$base/SHASUMS256.txt"; \
    grep " bun-linux-$a.zip\$" SHASUMS256.txt | sha256sum -c -; \
    unzip -q bun-linux-$a.zip; install -D -m 0755 bun-linux-$a/bun /opt/bun/bin/bun; rm -rf /tmp/bun*; \
    /opt/bun/bin/bun --version
# Foundry pinned to CI's FOUNDRY_VERSION; the relayer and statements tests start anvil and deploy from contracts/out.
ARG FOUNDRY_VERSION=v1.8.4
ARG FOUNDRY_SHA256_ARM64=d998f88314c057dc37c1de9a2044f49b273505965ff94bea5c3c5aefa9d1debd
RUN set -e; [ "$(uname -m)" = aarch64 ] || { echo "add the x86_64 digest"; exit 1; }; cd /tmp; \
    f=foundry_${FOUNDRY_VERSION}_linux_arm64.tar.gz; \
    curl -fsSLO "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/$f"; \
    echo "${FOUNDRY_SHA256_ARM64}  $f" | sha256sum -c -; mkdir -p /opt/foundry/bin; tar -xzf "$f" -C /opt/foundry/bin; rm -f "$f"; \
    /opt/foundry/bin/forge --version | head -1
