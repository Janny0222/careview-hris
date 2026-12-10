#!/usr/bin/env bash
# Proves a backup restores: decrypts it (default: the latest in $BACKUP_DIR) into a throwaway
# postgres:18 container, prints row counts, checks the audit head recorded in backup.log, checks
# the matching careview-files-*.tar.age (file count as recorded, a blob for every restored file
# row) and runs the audit chain verifier from the API image. Exits non-zero on any failure. The
# scratch container and its network are always removed.
#
#   BACKUP_DIR=/srv/careview-backups BACKUP_AGE_IDENTITY=/secure/careview-backup.key \
#     infrastructure/backup/restore-test.sh [path/to/careview-YYYYmmdd-HHMM.dump.age]
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"

: "${BACKUP_DIR:?set BACKUP_DIR to the backup directory}"
: "${BACKUP_AGE_IDENTITY:?set BACKUP_AGE_IDENTITY to the age private key file}"
API_IMAGE="${API_IMAGE:-careview-api:local}"
PG_IMAGE="${PG_IMAGE:-postgres:18}"

file="${1:-$(latest_backup "$BACKUP_DIR")}"
[ -r "$file" ] || die "cannot read $file"
name="$(basename "$file")"
start=$SECONDS

scratch="careview-restore-test-$(random_hex 4)"
cleanup() {
  docker rm -f "$scratch" >/dev/null 2>&1 || true
  docker network rm "$scratch" >/dev/null 2>&1 || true
}
trap cleanup EXIT

su_pw="$(random_hex)"
mig_pw="$(random_hex)"
app_pw="$(random_hex)"
log "starting scratch database $scratch"
docker network create "$scratch" >/dev/null
docker run -d --name "$scratch" --network "$scratch" -e POSTGRES_PASSWORD="$su_pw" "$PG_IMAGE" >/dev/null
# TCP readiness: during initdb the entrypoint's temporary server listens on the socket only.
for _ in $(seq 1 60); do
  docker exec "$scratch" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
docker exec "$scratch" pg_isready -q -h 127.0.0.1 -U postgres || die "scratch postgres not ready"

# Same roles and databases as production: owners and grantees must exist for pg_restore.
docker exec -i -e POSTGRES_USER=postgres -e CAREVIEW_MIGRATOR_PASSWORD="$mig_pw" \
  -e CAREVIEW_APP_PASSWORD="$app_pw" "$scratch" sh \
  <"$REPO_ROOT/infrastructure/docker/postgres/init/01-roles.sh" >/dev/null

log "restoring $name"
age_decrypt "$BACKUP_AGE_IDENTITY" <"$file" |
  docker exec -i "$scratch" pg_restore -U postgres -d careview --exit-on-error
restore_s=$((SECONDS - start))

q() { docker exec "$scratch" psql -U postgres -d careview -XAtq -v ON_ERROR_STOP=1 -c "$1" | tr -d '\r'; }

log "row counts:"
q "SELECT table_schema || '.' || table_name || ' ' ||
          (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I',
            table_schema, table_name), false, true, '')))[1]::text
     FROM information_schema.tables
    WHERE table_schema IN ('public', 'audit') AND table_type = 'BASE TABLE'
    ORDER BY 1" | sed 's/^/  /' >&2

migrations="$(q 'SELECT count(*) FROM schema_migrations')"
[ "$migrations" -gt 0 ] || die "no schema_migrations rows in the restore"
audit_count="$(q 'SELECT count(*) FROM audit.audit_logs')"

# Compare with what backup.sh recorded for this file, when available.
entry="$(grep -F " $name " "$(dirname "$file")/backup.log" 2>/dev/null | tail -n 1 || true)"
if [ -n "$entry" ]; then
  want_count="$(sed -n 's/.* audit_count=\([0-9]*\).*/\1/p' <<<"$entry")"
  want_head="$(sed -n 's/.* audit_head=\([0-9a-z]*\).*/\1/p' <<<"$entry")"
  [ "$audit_count" -ge "$want_count" ] || die "audit rows $audit_count < recorded $want_count"
  if [ "$want_head" != none ]; then
    [ "$(q "SELECT count(*) FROM audit.audit_logs WHERE hash = '$want_head'")" = 1 ] ||
      die "recorded audit head $want_head missing from the restore"
  fi
  log "backup.log check ok (audit rows $audit_count >= $want_count, recorded head present)"
else
  log "warning: no backup.log entry for $name; skipping the audit head check"
fi

# The file store archive taken with this dump (same timestamp): it must decrypt, list exactly the
# file count backup.sh recorded, and hold the blob of every restored file row that still has one
# (an INFECTED file's blob is deleted after its scan).
files_archive="$(dirname "$file")/${name/careview-/careview-files-}"
files_archive="${files_archive%.dump.age}.tar.age"
if [ -r "$files_archive" ]; then
  log "listing $(basename "$files_archive")"
  listing="$(age_decrypt "$BACKUP_AGE_IDENTITY" <"$files_archive" | tar -tf - | tr -d '\r' |
    sed -e 's#^\./##' -e '/\/$/d')"
  archived="$(printf '%s' "$listing" | awk 'NF' | wc -l | tr -d ' ')"
  if [ -n "$entry" ]; then
    want_files="$(sed -n 's/.* files_count=\([0-9]*\).*/\1/p' <<<"$entry")"
    [ -n "$want_files" ] || die "backup.log entry for $name has no files_count"
    [ "$archived" = "$want_files" ] ||
      die "files archive lists $archived files, backup.log recorded $want_files"
  fi
  missing="$(comm -23 \
    <(q "SELECT storage_key FROM files WHERE scan_status <> 'INFECTED' ORDER BY 1" | LC_ALL=C sort) \
    <(printf '%s\n' "$listing" | awk 'NF' | LC_ALL=C sort))"
  [ -z "$missing" ] || die "files archive lacks $(wc -l <<<"$missing" | tr -d ' ') blob(s) of restored file rows"
  log "files archive ok ($archived files, every restored file row has its blob)"
elif grep -q ' files_count=' <<<"$entry"; then
  die "no files archive $(basename "$files_archive") next to $name"
else
  log "warning: $name predates file archives (no files_count in backup.log); skipping the files check"
fi

log "audit:verify (as careview_app, from $API_IMAGE)"
docker run --rm --network "$scratch" \
  -e NODE_ENV=production \
  -e DATABASE_URL="postgres://careview_app:$app_pw@$scratch:5432/careview" \
  -e JWT_SECRET="$(random_hex 32)" \
  -e DATA_ENCRYPTION_KEY="$(head -c 32 /dev/urandom | base64)" \
  -e CORS_ORIGIN=http://restore-test.invalid \
  -e PUBLIC_BASE_URL=http://restore-test.invalid \
  "$API_IMAGE" node dist/audit-verify.js

log "restore test ok: $name (decrypt+restore ${restore_s}s, total $((SECONDS - start))s, $migrations migrations, $audit_count audit rows)"
