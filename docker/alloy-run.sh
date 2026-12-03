#!/bin/bash
# Runs Grafana Alloy to ship the usage log to Loki (docker/alloy-usage.alloy), from supervisord.
#
# Only when usage logging is switched on (FEATURE__USAGE_LOGGING=true) and USAGE_LOKI_URL names the Loki
# app. Otherwise it sleeps, so supervisord does not restart it over and over and nothing tries to reach a
# Loki that does not exist (PR previews, the yesterday app, or production before restarters-loki is made).

if [ "${FEATURE__USAGE_LOGGING}" != "true" ] || [ -z "${USAGE_LOKI_URL}" ]; then
    echo "alloy: usage logging is off, not shipping"
    exec sleep infinity
fi

# The same folder Laravel writes to (config/restarters.php usage_logging.path). This script runs as root, so
# the folder is made owned by www-data: php-fpm writes the files, and could not if root made it first.
export USAGE_LOG_PATH="${USAGE_LOG_PATH:-/var/www/storage/logs/usage}"
install -d -o www-data -g www-data -m 0755 "${USAGE_LOG_PATH}"

# Alloy keeps how far it has read each file here, on the volume, so a restart or deploy carries on where it
# left off rather than sending lines twice.
mkdir -p /var/log/alloy

exec /usr/bin/alloy run \
    --storage.path=/var/log/alloy \
    --server.http.listen-addr=127.0.0.1:12345 \
    --disable-reporting \
    /etc/alloy/usage.alloy
