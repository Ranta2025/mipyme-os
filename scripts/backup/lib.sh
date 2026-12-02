#!/bin/sh
# Shared helpers of the backup and restore services (S44-S50).
#
# This file runs inside the `postgres:18-alpine` image, whose shell is BusyBox
# `sh`: POSIX only, no bashisms (no `local`, no `${a:1}`, no arrays). The image
# really ships `pg_dump`, `pg_restore`, `pg_isready`, `initdb`, `pg_ctl`,
# `gosu` — not `su-exec` — and BusyBox `flock`, `sha256sum`, `stat`, `df`.
# Checked against the image, not assumed.
#
# Names, the status file shape and the failure codes are a contract with
# `packages/contracts/src/backups.ts` (T18): the API reads the file this writes.
# Log lines and code are English; messages meant for the owner are Spanish.
set -eu

# --- Contract names (packages/contracts/src/backups.ts) ---------------------

# `mipyme-<UTC yyyymmddThhmmssZ>.dump` (S44). Fixed width, so sorting the names
# as strings is sorting them by time.
BACKUP_FILE_PREFIX='mipyme-'
BACKUP_FILE_SUFFIX='.dump'
# Written by the restore service before it touches anything (S49); retention
# never deletes these.
PRE_RESTORE_FILE_PREFIX='pre-restore-'

STATUS_SCHEMA_VERSION=1

# --- Logging ----------------------------------------------------------------
#
# Timestamps in UTC, one line per event, never a password: the scripts take it
# from `PGPASSWORD` and never pass it on a command line (S44).

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

# --- Time -------------------------------------------------------------------

now_iso() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

now_stamp() {
  date -u +%Y%m%dT%H%M%SZ
}

# Seconds since the epoch of a backup file name. BusyBox `date` needs `-D` to
# parse its own format (`date -d` alone does not take the trailing `Z`).
backup_name_epoch() {
  name=${1##*/}
  stamp=${name#"$BACKUP_FILE_PREFIX"}
  stamp=${stamp%"$BACKUP_FILE_SUFFIX"}
  date -u -D '%Y%m%dT%H%M%SZ' -d "$stamp" +%s 2>/dev/null
}

# --- Configuration ----------------------------------------------------------

# Whole number from an environment variable, with a default and a minimum.
# Prints the value; exits 1 with an English log line otherwise, so a typo in
# `.env` stops the attempt with a readable reason instead of backing up hourly.
require_int() {
  int_name=$1
  int_value=$2
  int_default=$3
  int_min=$4
  if [ -z "$int_value" ]; then
    int_value=$int_default
  fi
  case $int_value in
    '' | *[!0-9]*)
      log "ERROR $int_name must be a whole number, got '$int_value'"
      return 1
      ;;
  esac
  if [ "$int_value" -lt "$int_min" ]; then
    log "ERROR $int_name must be at least $int_min, got $int_value"
    return 1
  fi
  printf '%s\n' "$int_value"
}

# Free kilobytes of the filesystem that holds `dir`, empty when unknown.
free_kb() {
  df -k "$1" 2>/dev/null | awk 'NR == 2 { print $4 }'
}

# --- Backup names -----------------------------------------------------------

# True for exactly `mipyme-<8 digits>T<6 digits>Z.dump`.
is_backup_name() {
  case $1 in
    mipyme-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.dump)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

# Valid backups of `dir`, oldest first: a name that matches the pattern *and*
# has its checksum next to it. A dump is only ever renamed into its final name
# after the checksum and `pg_restore --list` succeeded (S44), so the pair is the
# marker of a complete file; an interrupted attempt leaves a `.part` file that
# no pattern here matches.
list_valid_backups() {
  list=$(
    for candidate in "$1"/"$BACKUP_FILE_PREFIX"*"$BACKUP_FILE_SUFFIX"; do
      [ -f "$candidate" ] || continue
      candidate_name=${candidate##*/}
      if is_backup_name "$candidate_name" && [ -s "$candidate.sha256" ]; then
        printf '%s\n' "$candidate_name"
      fi
    done
  )
  if [ -z "$list" ]; then
    return 0
  fi
  printf '%s\n' "$list" | sort
}

# Newest valid backup name of `dir`, empty when there is none.
newest_backup() {
  list_valid_backups "$1" | tail -n 1
}

# Is a new backup due? No valid backup at all, or the newest one is at least
# `interval_hours` old (S45). An unreadable timestamp counts as due: a name the
# scripts cannot date is not a backup they can trust to be recent.
is_backup_due() {
  due_dir=$1
  due_interval=$2
  due_newest=$(newest_backup "$due_dir")
  if [ -z "$due_newest" ]; then
    return 0
  fi
  due_epoch=$(backup_name_epoch "$due_newest") || return 0
  if [ -z "$due_epoch" ]; then
    return 0
  fi
  due_now=$(date -u +%s)
  [ $((due_now - due_epoch)) -ge $((due_interval * 3600)) ]
}

# --- Checksums --------------------------------------------------------------

sha256_of() {
  sha256sum "$1" | awk '{ print $1 }'
}

# Writes `<hash>  <name>` for the final file name, so `sha256sum -c` works from
# the backup folder (the format `sha256sum` itself produces).
write_checksum_file() {
  checksum_file=$1
  checksum_target=$2
  printf '%s  %s\n' "$(sha256_of "$checksum_file")" "${checksum_target##*/}" >"$checksum_file.sha256"
  chmod 0600 "$checksum_file.sha256"
}

# --- Status file (S48) ------------------------------------------------------

# The last `lastSuccess` value of an existing status file, verbatim: `null` or
# the JSON object. A failed attempt keeps it untouched (S48), and the reader on
# the API side (T20) needs the very same fields, so the object is copied as it
# is instead of being rebuilt from numbers the scripts would have to re-parse.
#
# This works because the writer below always puts `"lastSuccess":` before
# `"failureCode":` and writes the file on a single line; a file that does not
# look like that is treated as "no previous success", never as a reason to fail.
read_previous_success() {
  status_file=$1
  if [ ! -f "$status_file" ]; then
    printf 'null\n'
    return 0
  fi
  status_line=$(tr -d '\r\n' <"$status_file")
  case $status_line in
    *'"lastSuccess":'*'"failureCode":'*)
      previous=${status_line#*'"lastSuccess":'}
      previous=${previous%%,'"failureCode"':*}
      case $previous in
        null)
          printf 'null\n'
          ;;
        *'"fileName":'*'}')
          printf '%s\n' "$previous"
          ;;
        *)
          printf 'null\n'
          ;;
      esac
      ;;
    *)
      printf 'null\n'
      ;;
  esac
}

# Atomically writes the status file (temporary file in the same volume, then a
# rename, S48): a concurrent reader never sees half a file. Exactly the five
# top-level fields of `BackupStatusFile`; mode 0644 because the API container,
# which runs as an unprivileged user, reads it from its read-only mount.
write_status() {
  write_result=$1
  write_code=$2
  write_interval=$3
  write_success=$4
  write_attempt_at=$5
  case $write_code in
    dir_not_writable | database_unreachable | dump_failed | verify_failed | disk_full | unexpected) ;;
    *)
      write_code=unexpected
      ;;
  esac
  if [ "$write_result" = 'ok' ]; then
    write_code_json='null'
  else
    write_code_json="\"$write_code\""
  fi
  write_dir=${BACKUP_STATUS_PATH:-/backup-status/status.json}
  write_dir=${write_dir%/*}
  if ! mkdir -p "$write_dir" 2>/dev/null; then
    log 'ERROR cannot create the status folder'
    return 1
  fi
  write_temp="$BACKUP_STATUS_PATH.tmp.$$"
  if ! printf '%s\n' "{\"schemaVersion\":$STATUS_SCHEMA_VERSION,\"intervalHours\":$write_interval,\"lastAttempt\":{\"at\":\"$write_attempt_at\",\"result\":\"$write_result\"},\"lastSuccess\":$write_success,\"failureCode\":$write_code_json}" >"$write_temp"; then
    log 'ERROR cannot write the status file'
    return 1
  fi
  chmod 0644 "$write_temp"
  mv -f "$write_temp" "$BACKUP_STATUS_PATH"
}
