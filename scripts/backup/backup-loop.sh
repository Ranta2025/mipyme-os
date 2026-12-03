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

interval_hours=$(require_int BACKUP_INTERVAL_HOURS "${BACKUP_INTERVAL_HOURS--}" 24 1 8784)
check_seconds=$(require_int BACKUP_CHECK_SECONDS "${BACKUP_CHECK_SECONDS--}" 900 1 999999999)
# Read here too so a typo in `.env` is reported once at start, with one line, and
# never by every attempt it would otherwise have made unusable (W5). The
# effective values are what the attempts below receive.
keep=$(require_int BACKUP_KEEP "${BACKUP_KEEP--}" 14 1 999999999)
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

# One line per change in the set of dump names dated in the future: those files
# are ignored until the clock is fixed, and the owner has to know why no new
# backup appears (W1). Repeating the same line every check would bury everything
# else in the log.
reported_future=''
report_future_backups() {
  future_names=$(list_future_backups "$1")
  if [ "$future_names" = "$reported_future" ]; then
    return 0
  fi
  reported_future=$future_names
  if [ -z "$future_names" ]; then
    return 0
  fi
  printf '%s\n' "$future_names" | while IFS= read -r future_file; do
    log "WARNING backup file dated in the future is ignored: $future_file"
  done
}

while :; do
  if ! flock -n 9; then
    log 'another backup attempt is running; skipping this check'
  else
    # Under the lock, and only there: the leftovers of a killed attempt are
    # removed before deciding, so a power cut never leaves `.part` files for
    # good and a running attempt is never disturbed (W4).
    remove_stale_partials "$backup_dir"
    report_future_backups "$backup_dir"
    attempt_now=0
    if is_backup_due "$backup_dir" "$interval_hours"; then
      attempt_now=1
    else
      # A volume without a status file (a new disk, a restored machine) would
      # show `unknown` until the next backup (W7).
      existing_status=0
      write_status_from_newest "$backup_dir" "$interval_hours" || existing_status=$?
      case $existing_status in
        0)
          log 'a recent valid backup exists; nothing to do'
          ;;
        2)
          # A name and a non-empty `.sha256` only say a file looks complete
          # (W7): when none of the dumps that look like backups really verifies,
          # there is no recent valid backup to point the status at, so this
          # check takes a real one instead of inventing a success.
          log 'no existing backup verifies; taking a new backup'
          attempt_now=1
          ;;
        *)
          log 'ERROR the existing backup could not be recorded in the status file'
          ;;
      esac
    fi
    if [ "$attempt_now" = 1 ]; then
      # The effective values, not the raw ones: a bad value is reported once, by
      # this loop, and never again by every attempt (W5).
      if BACKUP_INTERVAL_HOURS="$interval_hours" BACKUP_KEEP="$keep" \
        sh "$SCRIPT_DIR/attempt.sh"; then
        log 'backup attempt finished'
      else
        log 'backup attempt failed; the last good backup is untouched'
      fi
    fi
    flock -u 9
  fi

  # `sleep` in the background and `wait` so a stop signal is handled at once
  # instead of after the whole interval.
  sleep "$check_seconds" &
  wait $! 2>/dev/null || true
  if [ "$stopping" = 1 ]; then
    exit 0
  fi
done
