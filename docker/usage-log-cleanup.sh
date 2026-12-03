#!/bin/bash
# Keeps the usage log (storage/logs/usage, on the /var/log volume it shares with nginx, Laravel and the
# database backups) from filling the disk. Run hourly from cron (Dockerfile.fly).
#
# Deletes files over USAGE_LOG_MAX_DAYS days old, then the oldest files until the folder is under
# USAGE_LOG_MAX_MB. Alloy ships lines within seconds while Loki is up; while it is down, the files are the
# backlog, so these limits are how long an outage can last before lines are lost. Laravel's daily budget
# (restarters.usage_logging.daily_bytes, 200MB) keeps a single day under the size limit.

DIR="${USAGE_LOG_PATH:-/var/www/storage/logs/usage}"
MAX_DAYS="${USAGE_LOG_MAX_DAYS:-14}"
MAX_MB="${USAGE_LOG_MAX_MB:-1024}"

[[ -d "${DIR}" ]] || exit 0

find "${DIR}" -maxdepth 1 -type f -name '*.log' -mtime +"${MAX_DAYS}" -delete

while (( $(du -sk "${DIR}" | cut -f1) > MAX_MB * 1024 )); do
    # The files are named <source>-<date>.log, so sorting by modification time gives the oldest first.
    oldest=$(find "${DIR}" -maxdepth 1 -type f -name '*.log' -printf '%T@ %p\n' | sort -n | head -1 | cut -d' ' -f2-)
    [[ -n "${oldest}" ]] || break
    rm -f -- "${oldest}"
done
