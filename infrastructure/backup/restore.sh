#!/usr/bin/env bash
# DESTRUCTIVE: replaces the production database with a backup. See docs/runbooks/restore.md.
#
#   BACKUP_AGE_IDENTITY=/secure/careview-backup.key \
#     infrastructure/backup/restore.sh path/to/careview-YYYYmmdd-HHMM.dump.age --yes
#
# Stops api/worker, drops and recreates the database (owned by careview_migrator), restores the
# dump with pg_restore, then starts api/worker again. Run restore-test.sh on the file first.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"

: "${BACKUP_AGE_IDENTITY:?set BACKUP_AGE_IDENTITY to the age private key file}"
file="${1:-}"
[ -n "$file" ] && [ -r "$file" ] || die "usage: restore.sh <backup.dump.age> --yes"
[ "${2:-}" = "--yes" ] || die "this replaces database '$DB_NAME'; re-run with --yes to confirm"
start=$SECONDS

log "stopping api and worker"
compose stop api worker

log "recreating database $DB_NAME"
compose_psql "DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE)" postgres
compose_psql "CREATE DATABASE $DB_NAME OWNER careview_migrator" postgres
compose_psql "GRANT CONNECT ON DATABASE $DB_NAME TO careview_app" postgres

log "restoring $(basename "$file")"
age_decrypt "$BACKUP_AGE_IDENTITY" <"$file" |
  compose exec -T postgres pg_restore -U "$DB_SUPERUSER" -d "$DB_NAME" --exit-on-error

log "starting api and worker"
compose up -d api worker

log "restore done in $((SECONDS - start))s; now run: compose run --rm --no-deps api node dist/audit-verify.js"
