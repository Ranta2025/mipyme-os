#!/bin/sh
# Tested restore (S47): restores a dump into a throwaway PostgreSQL cluster that
# lives inside this container and never touches the live one.
#
# It starts its own cluster in a temporary directory (`mktemp -d`), with
# `listen_addresses = ''` so it only listens on a unix socket in that directory,
# runs `initdb` and `postgres` as the unprivileged `postgres` user (`gosu`), and
# removes the directory on exit, including an interrupt. The live cluster is only
# read, with the `PG*` environment of the service.
#
# Checks, in this order:
#   1. the restore itself exits 0 (`--exit-on-error`);
#   2. every table of `public` in the live database exists in the restored copy;
#   3. the applied-migration count matches the live one.
#
# On success it prints `<table><TAB><rows>` per live table on stdout, which the
# attempt records in the status file as information (S48). Everything else goes
# to stderr. Exit 0 when the backup is usable, 1 when it is not.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=./lib.sh
. "$SCRIPT_DIR/lib.sh"

dump=${1:-}
if [ -z "$dump" ]; then
  log 'ERROR tested restore needs the path of a dump'
  exit 2
fi
if [ ! -f "$dump" ]; then
  log "ERROR dump not found: ${dump##*/}"
  exit 1
fi
if ! command -v gosu >/dev/null 2>&1 || ! command -v initdb >/dev/null 2>&1; then
  log 'ERROR this image cannot run a throwaway cluster (gosu or initdb missing)'
  exit 1
fi

# The live database is read with the service environment; it is never written.
live_sql() {
  psql -X -q -v ON_ERROR_STOP=1 -A -t -c "$1"
}

# A previous run that was killed (a power cut, `kill -9`) leaves its temporary
# directory behind, so it is removed here, before a new one is created (W4).
# Only this script's own leftovers, only by the exact pattern of the name it
# creates, and only inside its own temporary root: never a process search and
# never a kill, because the other processes of this image are not ours to stop.
temp_root=${TMPDIR:-/tmp}
for leftover in "$temp_root"/mipyme-verify.*; do
  [ -d "$leftover" ] || continue
  leftover_name=${leftover##*/}
  if rm -rf "$leftover"; then
    log "removed the temporary folder of an interrupted tested restore: $leftover_name"
  fi
done

verify_dir=$(mktemp -d "$temp_root/mipyme-verify.XXXXXX")
chmod 0700 "$verify_dir"
mkdir -p "$verify_dir/data" "$verify_dir/socket"

server_started=0
cleanup() {
  if [ "$server_started" = 1 ]; then
    gosu postgres pg_ctl -D "$verify_dir/data" -m immediate stop >/dev/null 2>&1 || true
  fi
  # Only this script's own temporary directory: initdb data, socket and logs.
  rm -rf "$verify_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

chown -R postgres:postgres "$verify_dir"

if ! gosu postgres initdb -D "$verify_dir/data" --no-sync --auth=trust --username=postgres \
  >"$verify_dir/initdb.log" 2>&1; then
  log 'ERROR could not initialize the throwaway cluster'
  tail -n 5 "$verify_dir/initdb.log" >&2 || true
  exit 1
fi

{
  printf "listen_addresses = ''\n"
  printf "unix_socket_directories = '%s'\n" "$verify_dir/socket"
  printf 'port = 5432\n'
  # Speed only: this cluster is deleted in a few seconds and nothing survives it.
  printf 'fsync = off\nsynchronous_commit = off\nfull_page_writes = off\n'
} >>"$verify_dir/data/postgresql.conf"

if ! gosu postgres pg_ctl -D "$verify_dir/data" -l "$verify_dir/server.log" -w -t 120 start \
  >/dev/null 2>&1; then
  log 'ERROR could not start the throwaway cluster'
  tail -n 5 "$verify_dir/server.log" >&2 || true
  exit 1
fi
server_started=1

restored_sql() {
  restored_db=$1
  shift
  psql -X -q -v ON_ERROR_STOP=1 -A -t -h "$verify_dir/socket" -p 5432 -U postgres -d "$restored_db" "$@"
}

if ! restored_sql postgres -c 'CREATE DATABASE mipyme_verify' >/dev/null; then
  log 'ERROR could not create the database of the throwaway cluster'
  exit 1
fi

if ! pg_restore --no-owner --no-privileges --exit-on-error \
  -h "$verify_dir/socket" -p 5432 -U postgres -d mipyme_verify "$dump" \
  >"$verify_dir/restore.log" 2>&1; then
  log 'ERROR the dump does not restore into an empty cluster'
  tail -n 5 "$verify_dir/restore.log" >&2 || true
  exit 1
fi

live_tables=$(live_sql "select tablename from pg_tables where schemaname = 'public' order by 1") || {
  log 'ERROR cannot read the table list of the live database'
  exit 1
}
if [ -z "$live_tables" ]; then
  log 'ERROR the live database has no application table, so nothing can be verified'
  exit 1
fi

for table in $live_tables; do
  case $table in
    '' | *[!A-Za-z0-9_]*)
      log 'ERROR unsupported table name in the live database'
      exit 1
      ;;
  esac
  present=$(restored_sql mipyme_verify -c "select to_regclass('public.\"$table\"') is not null") || {
    log 'ERROR cannot read the restored copy'
    exit 1
  }
  if [ "$present" != 't' ]; then
    log "ERROR table $table is missing in the restored copy"
    exit 1
  fi
done

live_migrations=$(live_sql "select case when to_regclass('drizzle.__drizzle_migrations') is null then -1 else (select count(*) from drizzle.__drizzle_migrations) end") || {
  log 'ERROR cannot read the migration journal of the live database'
  exit 1
}
if [ "$live_migrations" -lt 0 ] 2>/dev/null; then
  log 'ERROR the live database has no migration journal'
  exit 1
fi
restored_migrations=$(restored_sql mipyme_verify -c "select case when to_regclass('drizzle.__drizzle_migrations') is null then -1 else (select count(*) from drizzle.__drizzle_migrations) end") || {
  log 'ERROR cannot read the migration journal of the restored copy'
  exit 1
}
if [ "$restored_migrations" != "$live_migrations" ]; then
  log "ERROR the restored copy reports $restored_migrations applied migrations and the live database $live_migrations"
  exit 1
fi

# Information only (S48): rows per table as the restored copy has them.
for table in $live_tables; do
  rows=$(restored_sql mipyme_verify -c "select count(*) from public.\"$table\"") || {
    log "ERROR cannot count rows of $table in the restored copy"
    exit 1
  }
  printf '%s\t%s\n' "$table" "$rows"
done

log "tested restore passed: $(printf '%s\n' "$live_tables" | wc -l | tr -d ' ') tables, $live_migrations applied migrations"
