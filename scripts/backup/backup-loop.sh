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

# Never fatal: a folder that cannot be created is a recorded failure inside the
# first check (R4-001), not a reason to exit.
mkdir -p "$backup_dir" 2>/dev/null || true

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

# One check, under the lock (S45).
#
# The lock file lives with the dumps, not in /tmp: two `backup` containers on the
# same host folder must contend for it. Mode 0600 and hidden; retention only
# looks at `mipyme-*.dump` names, so it never deletes it. File descriptor 9 holds
# the lock while the check runs and is released at the end, so another process
# can tell whether a backup is running.
#
# The whole check runs in a subshell of the loop on purpose (R4-001): opening the
# lock file is a redirection, and a redirection error on `exec` ends a
# non-interactive POSIX shell. In the loop itself that exit is the whole
# container: `restart: unless-stopped` restarts it forever, the reason is never
# recorded and the API keeps reading the old `ok` from the status file. Inside
# this subshell only the subshell ends, so the loop records `dir_not_writable`,
# logs one line, sleeps its normal interval and takes the backup as soon as the
# folder accepts writes again (an external disk plugged back in, a full folder
# freed).
#
# Exit 0 when the check ran — also when its attempt failed, whose reason is
# already in the status file — and 71 when the lock file cannot be opened.
run_check_locked() {
  umask 077
  # The probe runs in a throwaway subshell of its own for the same reason: a
  # redirection error on `:` would end whatever shell it ran in.
  if ! ( : >>"$lock_file" ) 2>/dev/null; then
    return 71
  fi
  # A redirection error here can still happen (the folder remounted read-only
  # between the probe and this line) and ends this subshell only.
  exec 9>>"$lock_file"
  if ! flock -n 9; then
    log 'another backup attempt is running; skipping this check'
    return 0
  fi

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
  return 0
}

while :; do
  check_status=0
  ( run_check_locked ) || check_status=$?
  case $check_status in
    0)
      # The check ran; a failed attempt already recorded its own reason (S48).
      ;;
    1 | 71)
      # 71 is the probe saying the lock file cannot be written; 1 is this
      # subshell ended by the `exec` redirection above when the folder changed
      # between the probe and the line. Both mean the same to the owner.
      log 'ERROR the backup folder is not writable: the lock file cannot be opened'
      record_failure dir_not_writable "$interval_hours" || true
      ;;
    *)
      log "ERROR the backup check ended unexpectedly (status $check_status)"
      record_failure unexpected "$interval_hours" || true
      ;;
  esac

  # `sleep` in the background and `wait` so a stop signal is handled at once
  # instead of after the whole interval. A folder that cannot be written waits
  # the same interval as every other check and is tried again (R4-001).
  sleep "$check_seconds" &
  wait $! 2>/dev/null || true
  if [ "$stopping" = 1 ]; then
    exit 0
  fi
done
