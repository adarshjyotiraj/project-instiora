FROM alpine:3.22 AS download
RUN apk add --no-cache curl

FROM download AS minio-binary
ARG TARGETARCH
RUN set -eu; \
    version=RELEASE.2025-09-07T16-13-09Z; \
    case "$TARGETARCH" in \
      amd64) checksum=7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f ;; \
      arm64) checksum=5c83cd2cf151717ba0243f73e1c7802ff36e272b67144bdd7f1f7d684fd6f03d ;; \
      *) echo "Unsupported MinIO architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl --fail --location --retry 3 --output /minio \
      "https://github.com/minio/minio/releases/download/$version/minio.linux-$TARGETARCH.$version"; \
    echo "$checksum  /minio" | sha256sum -c -; \
    chmod 755 /minio

FROM download AS mc-binary
ARG TARGETARCH
RUN set -eu; \
    version=RELEASE.2025-08-13T08-35-41Z; \
    case "$TARGETARCH" in \
      amd64) checksum=01f866e9c5f9b87c2b09116fa5d7c06695b106242d829a8bb32990c00312e891 ;; \
      arm64) checksum=14c8c9616cfce4636add161304353244e8de383b2e2752c0e9dad01d4c27c12c ;; \
      *) echo "Unsupported MinIO client architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl --fail --location --retry 3 --output /mc \
      "https://github.com/minio/mc/releases/download/$version/mc.linux-$TARGETARCH.$version"; \
    echo "$checksum  /mc" | sha256sum -c -; \
    chmod 755 /mc

FROM alpine:3.22 AS minio
COPY --from=minio-binary /minio /usr/local/bin/minio
ENTRYPOINT ["minio"]

FROM alpine:3.22 AS minio-init
COPY --from=mc-binary /mc /usr/local/bin/mc
COPY lifecycle.json /storage/lifecycle.json
