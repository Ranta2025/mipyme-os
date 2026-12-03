#!/bin/sh
# One backup attempt (S44-S48).
#
# Order, and why:
#   1. the folder is writable and has room;
#   2. `pg_dump -Fc` writes under a temporary name — a reader never sees a
#      half-written dump under the final name;
#   3. the checksum file is written and is not empty, and `pg_restore --list`
#      accepts the dump (S44);
#   4. the tested restore succeeds against a throwaway cluster (S47);
#   5. only then the file is renamed to `mipyme-<UTC>.dump` and gets its
#      `.sha256`, and the checksum is verified with `sha256sum -c` from the
#      backup folder, the command the owner uses by hand. An attempt that fails
#      leaves nothing behind and never touches the previous backups;
#   6. the status file is written atomically (S48) and, after a new valid
#      backup, retention removes the oldest ones beyond `BACKUP_KEEP` (S46).
#
# The `.part` files of a killed attempt are removed by the loop, under the lock
# and after an hour (W4).
#
# Exit 0 when a new valid backup was stored, 1 when the attempt failed (the
# failure is recorded in the status file; the last good backup stays).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=./lib.sh
. "$SCRIPT_DIR/lib.sh"

# Owner-only files (S44). The dumps hold password hashes and the audit trail.
umask 077

interval_hours=$(require_int BACKUP_INTERVAL_HOURS "${BACKUP_INTERVAL_HOURS--}" 24 1 8784)
keep=$(require_int BACKUP_KEEP "${BACKUP_KEEP--}" 14 1 999999999)
backup_dir=${BACKUP_DIR:-/backups}
# The status file lives in its own writable volume (Compose), so a failed attempt
# records its reason even when the backup folder itself cannot be written (S48);
# `record_failure` and `write_status` read `BACKUP_STATUS_PATH` themselves.
attempt_at=$(now_iso)

# S48: a failed attempt keeps the last-success fields of the previous status
# (`record_failure` reads them verbatim, so the two writers of this file agree).
fail() {
  failure=$1
  case $failure in
    dir_not_writable | database_unreachable | dump_failed | verify_failed | disk_full | unexpected) ;;
    *) failure=unexpected ;;
  esac
  record_failure "$failure" "$interval_hours" "$attempt_at" || true
  exit 1
}

# Removes everything this attempt produced, under its temporary name and under
# the final one: a failure never leaves a partial file in the listing (S44).
cleanup_partial() {
  rm -f "$temp_dump" "$temp_dump.sha256" "$backup_dir/$final_name" "$backup_dir/$final_name.sha256"
}

# `pg_dump` failed, so it may be either a full folder or PostgreSQL itself; the
# difference is what tells the owner to free space or to look at the database.
#
# Free space is measured BEFORE the partial file is removed (R4-002): a dump
# that filled the disk gives it back the moment the partial goes, so measuring
# afterwards read the space the dump itself had just released and recorded
# `dump_failed` for every full disk. The message is used too, because a folder
# that filled exactly while a backup was being written can leave a few blocks
# free and still be the reason the write stopped.
#
# pg_dump's own message stays in the log (English, one line per event) and never
# reaches the status file, which carries only the code (S48).
fail_dump() {
  dump_message=${1:-}
  room=$(free_kb "$backup_dir")
  if [ -n "$dump_message" ]; then
    printf '%s\n' "$dump_message" >&2
  fi
  cleanup_partial
  case $dump_message in
    *'No space left on device'*) fail disk_full ;;
  esac
  if [ -n "$room" ] && [ "$room" -eq 0 ]; then
    fail disk_full
  fi
  fail dump_failed
}

# The dump itself was written completely and only a file that comes after it did
# not fit or verify: the folder had room for the dump, so `disk_full` would send
# the owner to the wrong place and the code stays `dump_failed` (the W2 case: a
# folder with room for the dump but not for its `.sha256`).
fail_artifact() {
  cleanup_partial
  fail dump_failed
}

if ! mkdir -p "$backup_dir" 2>/dev/null; then
  fail dir_not_writable
fi
# `touch` and not a redirection: in POSIX sh a redirection error on a special
# builtin ends the script before `fail` could record the reason.
probe="$backup_dir/.mipyme-write-probe.$$"
if ! touch "$probe" 2>/dev/null; then
  fail dir_not_writable
fi
rm -f "$probe"
room=$(free_kb "$backup_dir")
if [ -n "$room" ] && [ "$room" -eq 0 ]; then
  fail disk_full
fi

if ! pg_isready -q -t 5 >/dev/null 2>&1; then
  fail database_unreachable
fi

final_name="$BACKUP_FILE_PREFIX$(now_stamp)$BACKUP_FILE_SUFFIX"
temp_dump="$backup_dir/.$final_name.part"

# The dump is portable on purpose: `--no-owner --no-privileges` means a backup
# restores into a new machine whose role names differ (recovery path b of S50);
# `migrate` reapplies the application role and its grants afterwards (S24, S49).
#
# Its stderr is captured only to tell a full folder from a database error; it is
# printed again by `fail_dump`, so the log keeps saying what happened.
dump_message=''
if ! dump_message=$(pg_dump --format=custom --no-owner --no-privileges --file="$temp_dump" 2>&1); then
  fail_dump "$dump_message"
fi
chmod 0600 "$temp_dump"

# The checksum file names the final file, so `sha256sum -c` works from the
# backup folder once both are renamed. A complete checksum is part of what makes
# the file a backup: an empty one is a broken backup, never a success (W2).
if ! write_checksum_file "$temp_dump" "$final_name"; then
  fail_artifact
fi

if ! pg_restore --list "$temp_dump" >/dev/null 2>&1; then
  fail_artifact
fi

row_counts=$(
  sh "$SCRIPT_DIR/tested-restore.sh" "$temp_dump"
) || {
  cleanup_partial
  fail verify_failed
}

if ! mv "$temp_dump" "$backup_dir/$final_name"; then
  cleanup_partial
  fail unexpected
fi
if ! mv "$temp_dump.sha256" "$backup_dir/$final_name.sha256"; then
  cleanup_partial
  fail unexpected
fi

# Verified after the write, with the same command the owner uses to check a
# backup by hand (S44): a file whose checksum does not verify is not a backup
# and never reaches a listing or the status file (W2).
if ! (cd "$backup_dir" && sha256sum -c "$final_name.sha256" >/dev/null 2>&1); then
  log 'ERROR the checksum of the new backup does not verify'
  fail_artifact
fi

size_bytes=$(stat -c %s "$backup_dir/$final_name")
sha256=$(sha256_of "$backup_dir/$final_name")
row_counts_json=$(
  printf '%s\n' "$row_counts" | awk -F '\t' 'NF == 2 { printf "%s\"%s\":%s", (n++ ? "," : ""), $1, $2 }'
)
if [ -z "$row_counts_json" ]; then
  row_counts_json='{}'
else
  row_counts_json="{$(printf '%s' "$row_counts_json")}"
fi
success_json="{\"at\":\"$attempt_at\",\"fileName\":\"$final_name\",\"sizeBytes\":$size_bytes,\"sha256\":\"$sha256\",\"rowCounts\":$row_counts_json}"

if ! write_status ok '-' "$interval_hours" "$success_json" "$attempt_at"; then
  log 'ERROR the new backup could not be recorded in the status file'
  exit 1
fi

log "backup written: $final_name ($size_bytes bytes, sha256 $sha256)"

# Retention only ever runs after a new valid backup (S46), only over names that
# match the backup pattern with their checksum, and never over `pre-restore-*`
# files, which do not match it.
valid=$(list_valid_backups "$backup_dir")
if [ -n "$valid" ]; then
  valid_count=$(printf '%s\n' "$valid" | wc -l | tr -d ' ')
  if [ "$valid_count" -gt "$keep" ]; then
    printf '%s\n' "$valid" | head -n $((valid_count - keep)) | while IFS= read -r obsolete; do
      [ -n "$obsolete" ] || continue
      rm -f "$backup_dir/$obsolete" "$backup_dir/$obsolete.sha256"
      log "retention: removed $obsolete"
    done
  fi
fi
