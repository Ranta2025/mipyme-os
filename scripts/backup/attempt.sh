#!/bin/sh
# One backup attempt (S44-S48).
#
# Order, and why:
#   1. the folder is writable and has room;
#   2. `pg_dump -Fc` writes under a temporary name — a reader never sees a
#      half-written dump under the final name;
#   3. the checksum and `pg_restore --list` succeed (S44);
#   4. the tested restore succeeds against a throwaway cluster (S47);
#   5. only then the file is renamed to `mipyme-<UTC>.dump` and gets its
#      `.sha256`; an attempt that fails leaves nothing behind and never touches
#      the previous backups;
#   6. the status file is written atomically (S48) and, after a new valid
#      backup, retention removes the oldest ones beyond `BACKUP_KEEP` (S46).
#
# Exit 0 when a new valid backup was stored, 1 when the attempt failed (the
# failure is recorded in the status file; the last good backup stays).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=./lib.sh
. "$SCRIPT_DIR/lib.sh"

# Owner-only files (S44). The dumps hold password hashes and the audit trail.
umask 077

interval_hours=$(require_int BACKUP_INTERVAL_HOURS "${BACKUP_INTERVAL_HOURS:-24}" 24 1)
keep=$(require_int BACKUP_KEEP "${BACKUP_KEEP:-14}" 14 1)
backup_dir=${BACKUP_DIR:-/backups}
status_path=${BACKUP_STATUS_PATH:-/backup-status/status.json}
attempt_at=$(now_iso)

# S48: a failed attempt keeps the last-success fields of the previous status.
previous_success=$(read_previous_success "$status_path")

fail() {
  failure=$1
  case $failure in
    dir_not_writable | database_unreachable | dump_failed | verify_failed | disk_full | unexpected) ;;
    *) failure=unexpected ;;
  esac
  if ! write_status failed "$failure" "$interval_hours" "$previous_success" "$attempt_at"; then
    log 'ERROR the failure could not be recorded in the status file'
  fi
  log "backup attempt failed: $failure"
  exit 1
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
if ! pg_dump --format=custom --no-owner --no-privileges --file="$temp_dump"; then
  room=$(free_kb "$backup_dir")
  if [ -n "$room" ] && [ "$room" -eq 0 ]; then
    rm -f "$temp_dump"
    fail disk_full
  fi
  rm -f "$temp_dump"
  fail dump_failed
fi
chmod 0600 "$temp_dump"

# The checksum file names the final file, so `sha256sum -c` works from the
# backup folder once both are renamed.
if ! write_checksum_file "$temp_dump" "$final_name"; then
  rm -f "$temp_dump" "$temp_dump.sha256"
  fail dump_failed
fi

if ! pg_restore --list "$temp_dump" >/dev/null 2>&1; then
  rm -f "$temp_dump" "$temp_dump.sha256"
  fail dump_failed
fi

row_counts=$(
  sh "$SCRIPT_DIR/tested-restore.sh" "$temp_dump"
) || {
  rm -f "$temp_dump" "$temp_dump.sha256"
  fail verify_failed
}

if ! mv "$temp_dump" "$backup_dir/$final_name"; then
  rm -f "$temp_dump" "$temp_dump.sha256"
  fail unexpected
fi
if ! mv "$temp_dump.sha256" "$backup_dir/$final_name.sha256"; then
  rm -f "$backup_dir/$final_name" "$temp_dump.sha256"
  fail unexpected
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
