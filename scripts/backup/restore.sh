#!/bin/sh
# Restore service (S49): `docker compose run --rm restore <file> --yes`.
#
# Without `--yes` it only prints what it would do; nothing is written. With
# `--yes` it, in this order:
#   1. verifies the `.sha256` next to the file and `pg_restore --list`;
#   2. refuses while any other session is connected to the database (the panel
#      and the API must be stopped, and it says so in Spanish);
#   3. writes `pre-restore-<UTC>.dump` of the current state and verifies it,
#      with its own `.sha256` next to it, so the owner can go back by restoring
#      that copy with this same service;
#   4. in one transaction, drops the application schemas with CASCADE, recreates
#      `public` and loads the dump (`--clean --if-exists --no-owner
#      --no-privileges`), so a failure leaves the current data exactly as it was
#      and a backup of an older schema restores over a newer one (S49, S50 c).
#
# The service runs with the owner credentials (S44), has Compose profile `tools`
# so `docker compose up` never starts it, and publishes nothing.
#
# Messages meant for the owner are Spanish; `log` lines are English. The
# password only ever comes from `PGPASSWORD`; it is never an argument.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=./lib.sh
. "$SCRIPT_DIR/lib.sh"

umask 077

backup_dir=${BACKUP_DIR:-/backups}
confirmed=0
file_argument=''

for argument in "$@"; do
  case $argument in
    --yes) confirmed=1 ;;
    --help | -h)
      printf 'Uso: docker compose run --rm restore <archivo> [--yes]\n'
      printf '  <archivo>  nombre dentro de la carpeta de respaldos o una ruta completa\n'
      printf '  --yes      restaura de verdad; sin esta opción solo muestra el plan\n'
      exit 0
      ;;
    -*)
      printf 'Opción desconocida: %s\n' "$argument" >&2
      exit 2
      ;;
    *)
      if [ -n "$file_argument" ]; then
        printf 'Solo se puede restaurar un archivo por vez.\n' >&2
        exit 2
      fi
      file_argument=$argument
      ;;
  esac
done

if [ -z "$file_argument" ]; then
  printf 'Falta el archivo del respaldo. Uso: docker compose run --rm restore <archivo> [--yes]\n' >&2
  exit 2
fi

if [ -f "$file_argument" ]; then
  dump_file=$file_argument
elif [ -f "$backup_dir/$file_argument" ]; then
  dump_file="$backup_dir/$file_argument"
else
  printf 'No se encontró el respaldo "%s" en la carpeta "%s".\n' "$file_argument" "$backup_dir" >&2
  exit 1
fi

if [ ! -s "$dump_file.sha256" ]; then
  printf 'Falta la suma de verificación "%s.sha256": sin ella no se puede comprobar que el respaldo esté completo.\n' "${dump_file##*/}" >&2
  exit 1
fi

expected_sha256=$(awk '{ print $1 }' "$dump_file.sha256")
actual_sha256=$(sha256_of "$dump_file")
if [ "$expected_sha256" != "$actual_sha256" ]; then
  printf 'La suma de verificación no coincide: el archivo "%s" está dañado o incompleto. No se restauró nada.\n' "${dump_file##*/}" >&2
  exit 1
fi

if ! pg_restore --list "$dump_file" >/dev/null 2>&1; then
  printf 'El archivo "%s" no se puede leer como respaldo de PostgreSQL. No se restauró nada.\n' "${dump_file##*/}" >&2
  exit 1
fi

dump_size=$(stat -c %s "$dump_file")
stamp=$(now_stamp)
pre_restore_name="$PRE_RESTORE_FILE_PREFIX$stamp$BACKUP_FILE_SUFFIX"

printf 'Restauración de un respaldo de MiPyME OS\n'
printf '  Archivo: %s (%s bytes)\n' "${dump_file##*/}" "$dump_size"
printf '  Suma de verificación: correcta\n'
printf '  Listado del respaldo: correcto\n'
printf '  Copia del estado actual: %s en la carpeta de respaldos\n' "$pre_restore_name"
printf '  Esquema: se reemplazan los esquemas de la aplicación (public y drizzle) por los del respaldo\n'
printf '  Restauración: en una sola transacción; si algo falla, la base queda como está\n'
printf '\n'

if [ "$confirmed" != 1 ]; then
  printf 'No se cambió nada. Esto fue solo el plan: para restaurar de verdad agrega --yes.\n'
  printf 'Antes de restaurar detén el panel y la API, para que nadie esté usando la base de datos.\n'
  exit 0
fi

connected=$(psql -X -q -v ON_ERROR_STOP=1 -A -t -c \
  "select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'") || {
  printf 'No se pudo consultar la base de datos. No se restauró nada.\n' >&2
  exit 1
}
if [ "$connected" != 0 ]; then
  # One connected session is singular in Spanish.
  if [ "$connected" = 1 ]; then
    printf 'La restauración no puede empezar: hay 1 sesión conectada a la base de datos.\n' >&2
  else
    printf 'La restauración no puede empezar: hay %s sesiones conectadas a la base de datos.\n' "$connected" >&2
  fi
  printf 'Detén el panel y la API (por ejemplo: docker compose stop web api) y, si el servicio de respaldos está copiando en ese momento, detenlo también, y vuelve a intentarlo.\n' >&2
  printf 'No se restauró nada.\n' >&2
  exit 1
fi

pre_restore="$backup_dir/$pre_restore_name"
if ! pg_dump --format=custom --no-owner --no-privileges --file="$pre_restore"; then
  # A half-written file would keep the name of a complete copy of the previous
  # state, and retention never deletes `pre-restore-*` files (S46), so the
  # restore service removes the file it could not finish writing.
  rm -f "$pre_restore"
  printf 'No se pudo guardar una copia del estado actual, así que no se restauró nada.\n' >&2
  exit 1
fi
chmod 0600 "$pre_restore"
if ! pg_restore --list "$pre_restore" >/dev/null 2>&1; then
  rm -f "$pre_restore"
  printf 'La copia del estado actual quedó dañada, así que no se restauró nada. Revisa el espacio en disco.\n' >&2
  exit 1
fi
# The safety copy is a backup like the ones the service writes (S44): a
# `<hash>  <name>` file next to it, verified from the backup folder, so
# `docker compose run --rm restore <pre-restore file> --yes` accepts it and the
# owner can go back without writing a checksum by hand (S49).
if ! write_checksum_file "$pre_restore" "$pre_restore_name"; then
  rm -f "$pre_restore" "$pre_restore.sha256"
  printf 'No se pudo guardar la suma de verificación de la copia del estado actual, así que no se restauró nada. Revisa el espacio en disco.\n' >&2
  exit 1
fi
if ! (cd "$backup_dir" && sha256sum -c "$pre_restore_name.sha256" >/dev/null 2>&1); then
  rm -f "$pre_restore" "$pre_restore.sha256"
  printf 'La suma de verificación de la copia del estado actual no coincide, así que no se restauró nada.\n' >&2
  exit 1
fi
printf 'Copia del estado actual guardada en "%s", con su suma de verificación en "%s.sha256".\n' "$pre_restore_name" "$pre_restore_name"

# One transaction, one connection: the drops below and the load of the dump
# either commit together or not at all (S49).
#
# `pg_restore --clean` drops object by object and stops at the first object
# something else depends on. A database that ran a migration newer than the
# backup is exactly that case: `branch_business_id_business_id_fk` depends on
# the index of the primary key of `business` that the older dump recreates, so
# dropping that constraint failed and an older backup could not be restored
# over a newer schema (S50 c). Dropping the application schemas with CASCADE
# first removes every object of the current schema whatever it is — a foreign
# key, a table, a view somebody created by hand — so the dump finds the database
# shape it expects. `public` is recreated because a dump does not carry it;
# `drizzle` is not recreated here because the dump carries it, and the migrator
# creates it when a backup predates it.
#
# `sql_marker` remembers that `pg_restore` itself failed: its SQL is streamed, so
# its exit status cannot reach the end of the pipe. The `COMMIT` is printed only
# when the dump was generated completely; without it the session ends with the
# transaction open and PostgreSQL rolls everything back, so a truncated script
# never commits half a restore.
sql_marker=$(mktemp)
restore_status=0
{
  printf 'SET client_min_messages = warning;\n'
  printf 'BEGIN;\n'
  printf 'DROP SCHEMA IF EXISTS public CASCADE;\n'
  printf 'DROP SCHEMA IF EXISTS drizzle CASCADE;\n'
  printf 'CREATE SCHEMA public;\n'
  if ! pg_restore --clean --if-exists --no-owner --no-privileges --file=- "$dump_file"; then
    printf 'failed\n' >"$sql_marker"
  fi
  if [ ! -s "$sql_marker" ]; then
    printf 'COMMIT;\n'
  fi
} | psql -X -q -v ON_ERROR_STOP=1 -d "$PGDATABASE" || restore_status=$?

if [ -s "$sql_marker" ] || [ "$restore_status" -ne 0 ]; then
  rm -f "$sql_marker"
  printf '\nLa restauración falló. Se aplicó en una sola transacción, así que no se cambió ningún dato: la base quedó como estaba. Revisa el mensaje anterior y vuelve a intentarlo.\n' >&2
  exit 1
fi
rm -f "$sql_marker"

printf '\nRestauración terminada.\n'
printf 'La copia del estado anterior quedó en "%s" dentro de la carpeta de respaldos.\n' "$pre_restore_name"
printf 'Para volver al estado anterior, restaura esa copia: docker compose run --rm restore %s --yes\n' "$pre_restore_name"
printf 'Ejecuta `docker compose up -d` para aplicar las migraciones pendientes y los permisos del rol de la aplicación.\n'
