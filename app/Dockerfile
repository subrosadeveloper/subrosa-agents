# Enclave service image (todo 09). Built from the repo root (compose.yaml sets context ..) because app imports sdk/src.
# R13: runs as non-root on a read-only root fs; the only writable volume is /data (sealed); the dev sealer is deleted
# here and the build refuses any SEALER other than dstack, so a DevSealer in the image is impossible.
# Reproducible (FS-2): the base image is pinned by digest, the install is from the frozen lockfile with no package
# scripts, and app/scripts/enclave/build.sh builds with a fixed SOURCE_DATE_EPOCH and rewritten layer timestamps, so the
# same sources give the same image digest. Build only through that script.
FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS build
ARG SEALER=dstack
RUN if [ "$SEALER" != "dstack" ]; then echo "refusing: only the dstack sealer ships in the image" >&2; exit 1; fi
WORKDIR /srv
COPY app/package.json app/bun.lock app/
# sdk/src is imported as source; it resolves viem from the app install (sdk lists viem only as a dev dependency)
RUN cd /srv/app && bun install --frozen-lockfile --production --ignore-scripts && mkdir -p /srv/sdk && ln -s /srv/app/node_modules /srv/sdk/node_modules
COPY sdk/src sdk/src
COPY app/src app/src
COPY app/tsconfig.json app/
# the reporter reads ReceiptBoard's address from app/deployments/<chainId>.json (sdk/src/deployments.ts, statements
# main.ts); only the chain records (<digits>.json), never the books env or the enclave record written after the CVM
COPY app/deployments/[0-9]*[0-9].json app/deployments/
RUN rm -f app/src/enclave/sealer-dev.ts \
 && if grep -rq "class DevSealer" app/src sdk/src; then echo "DevSealer found in image" >&2; exit 1; fi

FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a
COPY --from=build --chown=0:0 /srv /srv
ENV NODE_ENV=production ENCLAVE_SEALER=dstack ENCLAVE_DATA_DIR=/data ENCLAVE_HOST=0.0.0.0
# D81: /subtags is the tags-only volume's mount point; a new named volume takes this owner and mode
RUN mkdir -p /data /subtags && chown 1000:1000 /data /subtags && chmod 700 /data && chmod 750 /subtags
USER 1000:1000
WORKDIR /srv/app
VOLUME ["/data"]
EXPOSE 8787
ENTRYPOINT ["bun", "src/bin/enclave.ts"]
