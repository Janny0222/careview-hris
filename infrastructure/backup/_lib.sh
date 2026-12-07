# Shared helpers for the backup scripts. Sourced, not executed.
# shellcheck shell=bash

BACKUP_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$BACKUP_LIB_DIR/../.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$REPO_ROOT/infrastructure/compose/docker-compose.prod.yml}"
AGE_IMAGE="${AGE_IMAGE:-careview-age:alpine-3.22}"
# The database to back up / restore, and the superuser that runs pg_dump/pg_restore in the container.
DB_NAME="${DB_NAME:-careview}"
DB_SUPERUSER="${DB_SUPERUSER:-postgres}"

die() { echo "error: $*" >&2; exit 1; }
log() { echo "[$(date '+%H:%M:%S')] $*" >&2; }

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

# psql against the compose postgres, unaligned/tuples-only, CR-free (Windows docker CLI).
compose_psql() {
  compose exec -T postgres psql -U "$DB_SUPERUSER" -d "${2:-$DB_NAME}" -XAtq -v ON_ERROR_STOP=1 -c "$1" | tr -d '\r'
}

# Docker bind-mount path for a host directory (Git Bash on Windows needs the C:/... form).
host_path() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

ensure_age_image() {
  docker image inspect "$AGE_IMAGE" >/dev/null 2>&1 ||
    docker build -q -t "$AGE_IMAGE" -f "$BACKUP_LIB_DIR/age.Dockerfile" "$BACKUP_LIB_DIR" >/dev/null
}

# age_encrypt RECIPIENT   (stdin -> stdout)
age_encrypt() {
  if command -v age >/dev/null 2>&1; then
    age -r "$1"
  else
    ensure_age_image
    docker run --rm -i --network none "$AGE_IMAGE" -r "$1"
  fi
}

# age_decrypt IDENTITY_FILE   (stdin -> stdout)
age_decrypt() {
  [ -r "$1" ] || die "age identity file not readable: $1"
  if command -v age >/dev/null 2>&1; then
    age -d -i "$1"
  else
    ensure_age_image
    local dir file
    dir="$(cd "$(dirname "$1")" && pwd)"
    file="$(basename "$1")"
    MSYS_NO_PATHCONV=1 docker run --rm -i --network none \
      -v "$(host_path "$dir"):/keys:ro" "$AGE_IMAGE" -d -i "/keys/$file"
  fi
}

random_hex() { od -An -N"${1:-16}" -tx1 /dev/urandom | tr -d ' \n'; }

latest_backup() {
  local f
  f="$(ls -1 "$1"/careview-*.dump.age 2>/dev/null | sort | tail -n 1)"
  [ -n "$f" ] || die "no careview-*.dump.age in $1"
  printf '%s' "$f"
}
