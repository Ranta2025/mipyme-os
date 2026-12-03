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

# The instant of a backup file name as `status.json` writes instants
# (`2026-12-02T15:00:00Z`); empty when the name cannot be dated.
backup_name_iso() {
  name=${1##*/}
  stamp=${name#"$BACKUP_FILE_PREFIX"}
  stamp=${stamp%"$BACKUP_FILE_SUFFIX"}
  date -u -D '%Y%m%dT%H%M%SZ' -d "$stamp" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null
}

# How far ahead of now a backup file name may be dated (S45). The API applies
# the very same ten minutes to the instants of `status.json`
# (`BACKUP_STATUS_FUTURE_TOLERANCE_MS`), so both sides agree on what "from the
# future" means; the constant lives here because this side is a shell script.
FUTURE_TOLERANCE_SECONDS=600

# True when the timestamp of a backup name is dated further ahead than the
# tolerance: a clock gone wrong would otherwise make that file look fresh
# forever and silence every later backup (S45).
is_future_name() {
  future_epoch=$(backup_name_epoch "$1") || return 1
  [ -n "$future_epoch" ] || return 1
  [ "$future_epoch" -gt $(( $(date -u +%s) + FUTURE_TOLERANCE_SECONDS )) ]
}

# --- Configuration ----------------------------------------------------------

# Effective whole number of one configuration variable (S45).
#
# `require_int NAME RAW DEFAULT MIN MAX` prints the value to use and never
# fails: a value that is empty, not a plain decimal integer, below `MIN`, above
# `MAX` or too large for the shell to compare falls back to the documented
# default with ONE warning line (Spanish for the owner, the variable name in
# English). A typo in `.env` must never end the loop in a restart cycle and never
# make every attempt fail without a status.
#
# A leading zero is presentation, not value: `08` is eight and `010` is ten. It
# is stripped *before* any arithmetic, because POSIX `sh` reads a leading zero as
# octal — `08` is not even a number there, so `$((08 * 3600))` ended the loop with
# an arithmetic error, and `010` silently became eight hours and reached
# `status.json` as `010`, which is not JSON at all (W5). What this helper prints
# is a plain decimal integer, and it is what the scripts write into the status
# file and into arithmetic.
#
# `RAW` is the literal `-` when the variable is not defined at all: that is the
# documented default and says nothing. Use `${NAME--}` at the call site, which
# keeps "unset" and "set to the empty string" apart.
require_int() {
  int_name=$1
  int_raw=$2
  int_default=$3
  int_min=$4
  # A caller that passes only four arguments gets the representable maximum, so
  # the shared helper keeps working for a script that does not need an upper
  # bound.
  int_max=${5:-999999999}
  if [ "$int_raw" = '-' ]; then
    printf '%s\n' "$int_default"
    return 0
  fi
  int_value=''
  int_reason=''
  if [ -z "$int_raw" ]; then
    int_reason='está vacío'
  else
    case $int_raw in
      *[!0-9]*)
        # Digits only: a sign, a space, a decimal point or any other text is not
        # the plain decimal integer these variables document.
        int_reason='no es un número entero'
        ;;
      *)
        # Strip the leading zeros first: they carry no value and `sh` would read
        # them as an octal prefix.
        int_value=$int_raw
        while :; do
          case $int_value in
            0?*) int_value=${int_value#0} ;;
            *) break ;;
          esac
        done
        # Guard the length before any arithmetic: a number the shell cannot
        # represent would either wrap around or make `-gt` fail (W5).
        if [ "${#int_value}" -gt 9 ] || [ "$int_value" -gt "$int_max" ] ||
          [ "$int_value" -lt "$int_min" ]; then
          int_reason="está fuera del rango $int_min..$int_max"
        fi
        ;;
    esac
  fi
  if [ -n "$int_reason" ]; then
    log "AVISO $int_name='$int_raw' $int_reason; se usa el valor por defecto $int_default"
    printf '%s\n' "$int_default"
    return 0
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
# has a non-empty checksum next to it. A dump is only ever renamed into its
# final name after the checksum and `pg_restore --list` succeeded and the
# checksum verifies (S44), so the pair is the marker of a complete file; an
# interrupted attempt leaves a `.part` file that no pattern here matches, and a
# folder that filled exactly leaves a 0-byte `.sha256`, which is not a backup
# either (W2).
#
# A name dated further ahead than the future tolerance is not listed at all: it
# must not count as recent, must not be the newest for retention and must never
# be deleted by retention (W1). It stays where it is, untouched.
list_valid_backups() {
  list=$(
    for candidate in "$1"/"$BACKUP_FILE_PREFIX"*"$BACKUP_FILE_SUFFIX"; do
      [ -f "$candidate" ] || continue
      candidate_name=${candidate##*/}
      if is_backup_name "$candidate_name" && [ -s "$candidate.sha256" ] && ! is_future_name "$candidate_name"; then
        printf '%s\n' "$candidate_name"
      fi
    done
  )
  if [ -z "$list" ]; then
    return 0
  fi
  printf '%s\n' "$list" | sort
}

# Backup names of `dir` dated further ahead than the future tolerance, so the
# loop can say so once (W1).
list_future_backups() {
  future_list=$(
    for candidate in "$1"/"$BACKUP_FILE_PREFIX"*"$BACKUP_FILE_SUFFIX"; do
      [ -f "$candidate" ] || continue
      future_name=${candidate##*/}
      if is_backup_name "$future_name" && is_future_name "$future_name"; then
        printf '%s\n' "$future_name"
      fi
    done
  )
  if [ -n "$future_list" ]; then
    printf '%s\n' "$future_list" | sort
  fi
  return 0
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
# the backup folder (the format `sha256sum` itself produces). Fails when the
# file ends up empty: on a folder that filled exactly the shell creates the file
# and the write is what fails, so the size is the only proof the checksum is
# really there (W2).
write_checksum_file() {
  checksum_file=$1
  checksum_target=$2
  if ! printf '%s  %s\n' "$(sha256_of "$checksum_file")" "${checksum_target##*/}" >"$checksum_file.sha256"; then
    return 1
  fi
  chmod 0600 "$checksum_file.sha256"
  [ -s "$checksum_file.sha256" ]
}

# True when a dump of `dir` really is the backup its `.sha256` claims (S48):
# the checksum verifies from the backup folder, with the command the owner runs
# by hand, and PostgreSQL can read the file as a dump. A name and a non-empty
# `.sha256` only say a file looks complete — a truncated dump, a checksum copied
# from another file or a file that was never a dump all pass that — so the two
# checks are what makes it a fact this side can record (W7).
verify_existing_backup() {
  verify_dir=$1
  verify_name=$2
  [ -f "$verify_dir/$verify_name" ] || return 1
  [ -s "$verify_dir/$verify_name.sha256" ] || return 1
  # The recorded line has to name this dump: a checksum of another file verifies
  # that other file and would otherwise pass for this one.
  verify_recorded=$(awk 'NR == 1 { print $2 }' "$verify_dir/$verify_name.sha256" 2>/dev/null) || return 1
  [ "${verify_recorded##*/}" = "$verify_name" ] || return 1
  ( cd "$verify_dir" && sha256sum -c "$verify_name.sha256" >/dev/null 2>&1 ) || return 1
  pg_restore --list "$verify_dir/$verify_name" >/dev/null 2>&1
}

# --- Folders ----------------------------------------------------------------

# Removes the `.part` files a killed attempt left behind (W4): only the two
# names `attempt.sh` itself creates, and only when they are more than an hour
# old, so a running attempt is never disturbed and no other file is ever touched.
remove_stale_partials() {
  partial_dir=$1
  [ -d "$partial_dir" ] || return 0
  for partial in "$partial_dir"/."$BACKUP_FILE_PREFIX"*"$BACKUP_FILE_SUFFIX".part \
    "$partial_dir"/."$BACKUP_FILE_PREFIX"*"$BACKUP_FILE_SUFFIX".part.sha256; do
    [ -f "$partial" ] || continue
    partial_name=${partial##*/}
    case $partial_name in
      ."$BACKUP_FILE_PREFIX"[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z"$BACKUP_FILE_SUFFIX".part) ;;
      ."$BACKUP_FILE_PREFIX"[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z"$BACKUP_FILE_SUFFIX".part.sha256) ;;
      *) continue ;;
    esac
    partial_mtime=$(stat -c %Y "$partial" 2>/dev/null) || continue
    case $partial_mtime in
      '' | *[!0-9]*) continue ;;
    esac
    if [ $(( $(date -u +%s) - partial_mtime )) -gt 3600 ]; then
      if rm -f "$partial"; then
        log "removed stale partial file: $partial_name"
      fi
    fi
  done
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

# Records a failed attempt (S48) and logs it: the five fields, the code of the
# fixed set, never a driver message, path or password, and the last-success
# fields exactly as the previous status file had them. Shared by `attempt.sh`
# and by the loop, which has to record a backup folder that cannot be written
# before an attempt can even start (R4-001). Prints one line and never exits:
# the caller decides what happens next.
record_failure() {
  record_code=$1
  record_interval=$2
  record_attempt_at=${3:-$(now_iso)}
  record_path=${BACKUP_STATUS_PATH:-/backup-status/status.json}
  record_previous=$(read_previous_success "$record_path")
  if ! write_status failed "$record_code" "$record_interval" "$record_previous" "$record_attempt_at"; then
    log 'ERROR the failure could not be recorded in the status file'
    return 1
  fi
  log "backup attempt failed: $record_code"
  return 0
}

# Writes the status of the newest valid backup when there is no status file at
# all: a new `backup-status` volume or a restored machine would otherwise show
# `unknown` in the panel until the next backup, up to a whole interval (W7).
#
# This is a fact, never an invention: every candidate is really verified before
# its hash is recorded (S48 — the dump must match its `.sha256` and be readable
# by `pg_restore --list`), and an unreadable one is skipped for the next newest.
# Exit 0 when a status file exists or was written, 2 when dumps look complete but
# none of them verifies (the caller then takes a real backup), 1 when the status
# could not be written.
write_status_from_newest() {
  from_dir=$1
  from_interval=$2
  from_status=${BACKUP_STATUS_PATH:-/backup-status/status.json}
  if [ -f "$from_status" ]; then
    return 0
  fi
  from_candidates=$(list_valid_backups "$from_dir")
  if [ -z "$from_candidates" ]; then
    return 0
  fi
  # Newest first, so the newest backup that really verifies is the one recorded.
  # A backup name is a fixed pattern of digits and one `T`/`Z`, so no name can
  # carry a space or a character the shell would split or glob on.
  for from_name in $(printf '%s\n' "$from_candidates" | sort -r); do
    if ! verify_existing_backup "$from_dir" "$from_name"; then
      log "WARNING existing backup does not verify and is ignored: $from_name"
      continue
    fi
    from_sha=$(awk 'NR == 1 { print $1 }' "$from_dir/$from_name.sha256" 2>/dev/null) || continue
    from_size=$(stat -c %s "$from_dir/$from_name" 2>/dev/null) || continue
    case $from_size in
      '' | *[!0-9]*) continue ;;
    esac
    from_at=$(backup_name_iso "$from_name")
    if [ -z "$from_at" ]; then
      continue
    fi
    from_success="{\"at\":\"$from_at\",\"fileName\":\"$from_name\",\"sizeBytes\":$from_size,\"sha256\":\"$from_sha\",\"rowCounts\":{}}"
    if ! write_status ok '-' "$from_interval" "$from_success" "$from_at"; then
      log 'ERROR the status of the existing backup could not be written'
      return 1
    fi
    log "status written from the existing backup: $from_name"
    return 0
  done
  log 'no existing backup verifies'
  return 2
}
