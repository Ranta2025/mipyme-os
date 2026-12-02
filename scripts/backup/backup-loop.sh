#!/bin/sh
# Entry point of the `backup` service (S44, S45).
#
# A loop instead of host cron on purpose: it runs the same on Linux and on
# Windows with Docker Desktop, the first check runs at start (so a machine that
# was off at the usual hour catches up when it comes back), and a stopped
# PostgreSQL is a recorded failure, never a crash loop that hides the last good
# backup. `restart: unless-stopped` restarts the container if it ever exits.
#
# Every check asks `attempt.sh` only when there is no valid backup or the newest
# one is older than `BACKUP_INTERVAL_HOURS`. One lock, taken with `flock` on a
# file in the backup folder, means two backups never run at once, also not from
# two containers on the same folder; the lock dies with its process, so a killed
# attempt never blocks the next one.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=./lib.sh
. "$SCRIPT_DIR/lib.sh"

interval_hours=$(require_int BACKUP_INTERVAL_HOURS "${BACKUP_INTERVAL_HOURS:-24}" 24 1)
check_seconds=$(require_int BACKUP_CHECK_SECONDS "${BACKUP_CHECK_SECONDS:-900}" 900 1)
backup_dir=${BACKUP_DIR:-/backups}
lock_file=${BACKUP_LOCK_FILE:-$backup_dir/.mipyme-backup.lock}

mkdir -p "$backup_dir" 2>/dev/null || true
# The lock file lives with the dumps, not in /tmp: two `backup` containers on
# the same host folder must contend for it. Mode 0600 and hidden; retention only
# looks at `mipyme-*.dump` names, so it never deletes it.
if ! (umask 077 && : >>"$lock_file") 2>/dev/null; then
  log 'ERROR cannot create the lock file in the backup folder'
fi

# File descriptor 9 holds the lock between attempts; each attempt takes it and
# releases it, so another process can tell whether a backup is running.
exec 9>>"$lock_file"

stopping=0
stop() {
  stopping=1
  log 'backup service stopping'
  exit 0
}
trap stop TERM INT

log "backup service started: interval=${interval_hours}h check=${check_seconds}s dir=$backup_dir"

while :; do
  if is_backup_due "$backup_dir" "$interval_hours"; then
    if ! flock -n 9; then
      log 'another backup attempt is running; skipping this check'
    else
      if sh "$SCRIPT_DIR/attempt.sh"; then
        log 'backup attempt finished'
      else
        log 'backup attempt failed; the last good backup is untouched'
      fi
      flock -u 9
    fi
  else
    log 'a recent valid backup exists; nothing to do'
  fi

  # `sleep` in the background and `wait` so a stop signal is handled at once
  # instead of after the whole interval.
  sleep "$check_seconds" &
  wait $! 2>/dev/null || true
  if [ "$stopping" = 1 ]; then
    exit 0
  fi
done
