#!/bin/sh
# Starts Loki for restarters-loki (docker/Dockerfile.loki). Fly mounts the volume at /loki owned by root, so
# hand it to the loki user, then run Loki as that user.
set -e
mkdir -p /loki
chown -R loki:loki /loki
exec su-exec loki /usr/bin/loki -config.file=/etc/loki/config.yaml "$@"
