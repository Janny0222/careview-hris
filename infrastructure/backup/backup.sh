#!/usr/bin/env bash
# Encrypted logical backup of the production database and the private file store.
#
#   BACKUP_AGE_RECIPIENT=age1... BACKUP_DIR=/srv/careview-backups infrastructure/backup/backup.sh
#
# pg_dump -Fc runs inside the compose postgres container (docker compose exec -T); the dump is
# encrypted with age on the host (or in a pinned Alpine container when age is not installed)
# into $BACKUP_DIR/careview-YYYYmmdd-HHMM.dump.age. Then the api container's FILE_STORAGE_DIR
# (201 documents, import uploads and error reports) is archived with tar and encrypted the same
# way into careview-files-YYYYmmdd-HHMM.tar.age. The files are archived AFTER the dump, so every
# blob a dumped file row points at is in the archive. Only the age PUBLIC key is needed here.
# Appends a line with the audit chain head and the archived file count to $BACKUP_DIR/backup.log,
# then keeps the newest $BACKUP_KEEP (default 14: two weeks of dailies) backups of each kind.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_lib.sh"

: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT to the age public key (age1...)}"
: "${BACKUP_DIR:?set BACKUP_DIR to the backup directory}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"

mkdir -p "$BACKUP_DIR"
start=$SECONDS
stamp="$(date '+%Y%m%d-%H%M')"
name="careview-$stamp.dump.age"
out="$BACKUP_DIR/$name"
files_name="careview-files-$stamp.tar.age"
files_out="$BACKUP_DIR/$files_name"
[ ! -e "$out" ] || die "$out already exists"
[ ! -e "$files_out" ] || die "$files_out already exists"
# Never leave a half-written file behind on failure.
trap 'rm -f -- "$out.partial" "$files_out.partial"' EXIT

# Chain head BEFORE the dump: every entry up to it is inside the dump, so the restore test can
# require this hash to be present.
audit_count="$(compose_psql 'SELECT count(*) FROM audit.audit_logs')"
audit_head="$(compose_psql "SELECT coalesce((SELECT hash FROM audit.audit_logs ORDER BY id DESC LIMIT 1), 'none')")"

log "dumping $DB_NAME -> $out"
compose exec -T postgres pg_dump -U "$DB_SUPERUSER" -d "$DB_NAME" -Fc |
  age_encrypt "$BACKUP_AGE_RECIPIENT" >"$out.partial"
size="$(wc -c <"$out.partial" | tr -d ' ')"
[ "$size" -gt 0 ] || die "empty backup $out"

# The file list is fixed (and counted) first, then exactly those files are archived. Blob names
# are generated storage keys (prefix/yyyy/mm/uuid), so one name per line is safe. busybox tar
# refuses an empty list ("empty archive"), so an empty store is written as a valid empty tar
# (end-of-archive zero blocks only), which `tar -t` lists as nothing.
list=/tmp/careview-backup-files.list
log "archiving FILE_STORAGE_DIR of the api container -> $files_out"
files_count="$(compose exec -T api sh -c \
  'cd "$FILE_STORAGE_DIR" && find . -type f >'"$list"' && wc -l <'"$list" | tr -d ' \r')"
[[ "$files_count" =~ ^[0-9]+$ ]] || die "could not count the files in FILE_STORAGE_DIR"
compose exec -T api sh -c \
  'cd "$FILE_STORAGE_DIR" && if [ -s '"$list"' ]; then tar -cf - -T '"$list"'; else head -c 10240 /dev/zero; fi; rc=$?; rm -f '"$list"'; exit $rc' |
  age_encrypt "$BACKUP_AGE_RECIPIENT" >"$files_out.partial"
files_size="$(wc -c <"$files_out.partial" | tr -d ' ')"
[ "$files_size" -gt 0 ] || die "empty files archive $files_out"

# Both parts are complete: only now do they take their final names (each mv is an atomic rename
# within $BACKUP_DIR), so a failed run leaves neither a dump nor an archive behind.
mv "$out.partial" "$out"
mv "$files_out.partial" "$files_out" || { rm -f -- "$out"; die "could not move $files_out into place"; }

elapsed=$((SECONDS - start))
printf '%s %s size=%s audit_count=%s audit_head=%s files=%s files_count=%s files_size=%s seconds=%s\n' \
  "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$name" "$size" "$audit_count" "$audit_head" \
  "$files_name" "$files_count" "$files_size" "$elapsed" >>"$BACKUP_DIR/backup.log"

# Retention: keep the newest $BACKUP_KEEP backups of each kind (names sort chronologically).
prune() {
  local all i excess
  mapfile -t all < <(ls -1 "$BACKUP_DIR"/$1 2>/dev/null | sort)
  excess=$((${#all[@]} - BACKUP_KEEP))
  for ((i = 0; i < excess; i++)); do
    log "pruning ${all[i]}"
    rm -f -- "${all[i]}"
  done
}
prune 'careview-*.dump.age'
prune 'careview-files-*.tar.age'

log "backup ok: $name ($size bytes) + $files_name ($files_count files, $files_size bytes)," \
  "${elapsed}s, audit_count=$audit_count"
