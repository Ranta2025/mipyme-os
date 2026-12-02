#!/bin/sh
# Restore service (S49): `docker compose run --rm restore <file> --yes`.
#
# Without `--yes` it only prints what it would do; nothing is written. With
# `--yes` it, in this order:
#   1. verifies the `.sha256` next to the file and `pg_restore --list`;
#   2. refuses while any other session is connected to the database (the panel
#      and the API must be stopped, and it says so in Spanish);
#   3. writes `pre-restore-<UTC>.dump` of the current state and verifies it;
#   4. restores with `--single-transaction --clean --if-exists --no-owner
#      --no-privileges`, so a failure leaves the current data exactly as it was.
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
  printf 'La restauración no puede empezar: hay %s sesiones conectadas a la base de datos.\n' "$connected" >&2
  printf 'Detén el panel y la API (por ejemplo: docker compose stop web api) y, si el servicio de respaldos está copiando en ese momento, detenlo también, y vuelve a intentarlo.\n' >&2
  printf 'No se restauró nada.\n' >&2
  exit 1
fi

pre_restore="$backup_dir/$pre_restore_name"
if ! pg_dump --format=custom --no-owner --no-privileges --file="$pre_restore"; then
  printf 'No se pudo guardar una copia del estado actual, así que no se restauró nada.\n' >&2
  exit 1
fi
chmod 0600 "$pre_restore"
if ! pg_restore --list "$pre_restore" >/dev/null 2>&1; then
  printf 'La copia del estado actual quedó dañada, así que no se restauró nada. Revisa el espacio en disco.\n' >&2
  exit 1
fi
printf 'Copia del estado actual guardada en "%s".\n' "$pre_restore_name"

if ! pg_restore --dbname="$PGDATABASE" --single-transaction --clean --if-exists \
  --no-owner --no-privileges "$dump_file"; then
  printf '\nLa restauración falló. Se aplicó en una sola transacción, así que no se cambió ningún dato: la base quedó como estaba. Revisa el mensaje anterior y vuelve a intentarlo.\n' >&2
  exit 1
fi

printf '\nRestauración terminada.\n'
printf 'La copia del estado anterior quedó en "%s" dentro de la carpeta de respaldos.\n' "$pre_restore_name"
printf 'Ejecuta `docker compose up -d` para aplicar las migraciones pendientes y los permisos del rol de la aplicación.\n'
