#!/usr/bin/env bash
# Encrypted logical backup of the production database.
#
#   BACKUP_AGE_RECIPIENT=age1... BACKUP_DIR=/srv/careview-backups infrastructure/backup/backup.sh
#
# pg_dump -Fc runs inside the compose postgres container (docker compose exec -T); the dump is
# encrypted with age on the host (or in a pinned Alpine container when age is not installed)
# into $BACKUP_DIR/careview-YYYYmmdd-HHMM.dump.age. Only the age PUBLIC key is needed here.
# Appends a line with the audit chain head to $BACKUP_DIR/backup.log, then keeps the newest
# $BACKUP_KEEP (default 14: two weeks of dailies) backups.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"

: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT to the age public key (age1...)}"
: "${BACKUP_DIR:?set BACKUP_DIR to the backup directory}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"

mkdir -p "$BACKUP_DIR"
start=$SECONDS
name="careview-$(date '+%Y%m%d-%H%M').dump.age"
out="$BACKUP_DIR/$name"
[ ! -e "$out" ] || die "$out already exists"
# Never leave a half-written file behind on failure.
trap 'rm -f -- "$out.partial"' EXIT

# Chain head BEFORE the dump: every entry up to it is inside the dump, so the restore test can
# require this hash to be present.
audit_count="$(compose_psql 'SELECT count(*) FROM audit.audit_logs')"
audit_head="$(compose_psql "SELECT coalesce((SELECT hash FROM audit.audit_logs ORDER BY id DESC LIMIT 1), 'none')")"

log "dumping $DB_NAME -> $out"
compose exec -T postgres pg_dump -U "$DB_SUPERUSER" -d "$DB_NAME" -Fc |
  age_encrypt "$BACKUP_AGE_RECIPIENT" >"$out.partial"
mv "$out.partial" "$out"
size="$(wc -c <"$out" | tr -d ' ')"
[ "$size" -gt 0 ] || die "empty backup $out"

elapsed=$((SECONDS - start))
printf '%s %s size=%s audit_count=%s audit_head=%s seconds=%s\n' \
  "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$name" "$size" "$audit_count" "$audit_head" "$elapsed" \
  >>"$BACKUP_DIR/backup.log"

# Retention: keep the newest $BACKUP_KEEP backups (names sort chronologically).
mapfile -t all < <(ls -1 "$BACKUP_DIR"/careview-*.dump.age | sort)
excess=$((${#all[@]} - BACKUP_KEEP))
for ((i = 0; i < excess; i++)); do
  log "pruning ${all[i]}"
  rm -f -- "${all[i]}"
done

log "backup ok: $name ($size bytes, ${elapsed}s, audit_count=$audit_count)"
