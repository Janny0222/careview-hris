# Runbook: backups, restore test and restore

Scripts live in `infrastructure/backup/` and work against the production compose stack
(`infrastructure/compose/docker-compose.prod.yml`, project `careview-prod`). They need bash,
Docker with Compose v2, and either `age` on the host or Docker (they then build a small
`careview-age:alpine-3.22` image from Alpine's packaged `age`, see `age.Dockerfile`; no
binaries are downloaded).

## Keys

Backups are encrypted with [age](https://age-encryption.org). The server only holds the
**public** key (recipient). The private key (identity) stays offline, e.g. in the password
manager plus a printed copy in the safe. Without it no backup can be restored.

```sh
# Generate once, on a trusted machine (age installed, or via the image):
age-keygen -o careview-backup.key              # prints "Public key: age1..."
# or: docker run --rm --network none --entrypoint age-keygen careview-age:alpine-3.22 > careview-backup.key
grep -o 'age1[0-9a-z]*' careview-backup.key     # the recipient for BACKUP_AGE_RECIPIENT
```

Never commit either key. Test keys used for the local run lived in a temp directory outside
the repo.

## Daily backup

```sh
BACKUP_AGE_RECIPIENT=age1... BACKUP_DIR=/srv/careview-backups infrastructure/backup/backup.sh
```

- `pg_dump -Fc` of `careview` runs inside the postgres container (`docker compose exec -T`)
  and is piped through `age -r` into `$BACKUP_DIR/careview-YYYYmmdd-HHMM.dump.age`
  (written as `.partial`).
- Then the private file store (`FILE_STORAGE_DIR` of the `api` container, the `files` volume:
  201 documents, import uploads and import error reports) is listed, counted and archived with
  `tar` inside the container, and piped through `age -r` into
  `$BACKUP_DIR/careview-files-YYYYmmdd-HHMM.tar.age` (same timestamp as the dump). It runs
  *after* the dump, so every blob a dumped `files` row points at is in the archive. The
  documents hold employee PII; the archive is only ever written encrypted. An empty store
  (a fresh install with no uploads) gives a valid empty archive and `files_count=0`.
- Only when both parts are complete are they renamed from `.partial` to their final names and
  the `backup.log` line written. A failed run leaves no dump, no archive and no log line.
- Appends to `$BACKUP_DIR/backup.log`: file, size, audit row count, the audit chain head hash
  (read *before* the dump, so it must be inside it), the files archive name, its file count
  (`files_count`) and size, and the duration.
- Retention: keeps the newest `BACKUP_KEEP` dumps and the newest `BACKUP_KEEP` files archives
  (default 14 = two weeks of dailies).
- The `api` service must be running (the archive is read through `docker compose exec api`).
- Schedule it with cron/systemd at a quiet hour, e.g. `15 1 * * *`, and copy `$BACKUP_DIR`
  off the host (it is encrypted, so plain object storage is fine).

## Restore test (run weekly, and before any real restore)

```sh
BACKUP_DIR=/srv/careview-backups BACKUP_AGE_IDENTITY=/secure/careview-backup.key \
  infrastructure/backup/restore-test.sh            # latest backup; or pass a file
```

It starts a throwaway `postgres:18` container on its own network, creates the roles and
databases with `infrastructure/docker/postgres/init/01-roles.sh`, decrypts and `pg_restore`s
the dump, prints exact row counts for every `public`/`audit` table, checks that
`schema_migrations` is non-empty and that the audit head recorded in `backup.log` is present
with at least the recorded row count. It then decrypts the matching
`careview-files-YYYYmmdd-HHMM.tar.age`, checks that it lists exactly the `files_count` recorded
in `backup.log`, and that it holds the blob of every restored `files` row except `INFECTED` ones
(their blobs are deleted after the scan). A dump with no `backup.log` line, a line without
`files_count`, or a missing archive fails the test before any container starts; such a backup
is incomplete. For a backup taken before file archives existed, set `RESTORE_TEST_LEGACY=1`:
those checks are then skipped with a warning. Last it runs `node dist/audit-verify.js` from the API image
(`API_IMAGE`, default `careview-api:local`) as `careview_app`. Any failure exits non-zero.
The scratch container and network are always removed.

## Real restore (destructive)

1. Run the restore test on the chosen file first.
2. Announce downtime. The app is unavailable while api/worker are stopped.
3. Restore the file store from the archive with the same timestamp. Blob names are unique
   storage keys, so extracting over the current volume only adds the backed-up blobs (blobs
   written after the backup stay, unreferenced once the database is rolled back):

   ```sh
   age -d -i /secure/careview-backup.key \
     </srv/careview-backups/careview-files-YYYYmmdd-HHMM.tar.age |
     docker compose -f infrastructure/compose/docker-compose.prod.yml run --rm --no-deps -T api \
       sh -c 'cd "$FILE_STORAGE_DIR" && tar -xf -'
   ```

   Without `age` on the host, decrypt with the image instead:
   `docker run --rm -i --network none -v /secure:/keys:ro careview-age:alpine-3.22 -d -i /keys/careview-backup.key`.
4. Restore the database:

   ```sh
   BACKUP_AGE_IDENTITY=/secure/careview-backup.key \
     infrastructure/backup/restore.sh /srv/careview-backups/careview-YYYYmmdd-HHMM.dump.age --yes
   ```

   This stops `api` and `worker`, drops and recreates `careview` (owner `careview_migrator`,
   `CONNECT` for `careview_app`), restores the dump, then starts `api` and `worker` again
   (the one-shot `migrate` runs first and applies any newer migrations).
5. Verify:

   ```sh
   docker compose -f infrastructure/compose/docker-compose.prod.yml run --rm --no-deps api node dist/audit-verify.js
   curl -sk https://localhost:8443/readyz   # {"status":"ok"} (-k only for a self-signed cert)
   ```

6. Record the restore in the ops log (which file, why, who, verifier output).

Note: restoring rolls back everything after the backup, including audit entries. The
`backup.log` line for the file tells you the audit head at that point.

## Bootstrap the first Super Admin

A fresh production database has no users, and `POST /users` needs a logged-in Super Admin. The
`create-admin` CLI creates one on the migrator connection. Run it in the prod stack (after
`up`, so migrations have run):

```sh
docker compose -f infrastructure/compose/docker-compose.prod.yml run --rm --no-deps migrate \
  node dist/create-admin.js --email hr.lead@example.com
```

The `migrate` service is used because it is the only one given `.env.production.migrate` (the
migrator URL); `--no-deps` keeps compose from re-running migrations first. In dev:
`pnpm --filter @careview/api create-admin --email you@example.test`.

- It creates an ACTIVE but not yet activated `SUPER_ADMIN` (no usable password) and a 72 h
  activation token, and audits `user.created` with no actor and reason `bootstrap`.
- It prints the one-time activation link to stdout **once**. The link's origin is
  `PUBLIC_BASE_URL` (required in production; set it in `.env.production.app`). The token is in
  the URL fragment (`/activate#token=...`), so it never reaches nginx access logs or a Referer
  header.
- It refuses (exit 1, nothing created) if the email already exists.
- Open the link, set a password, sign in and enrol MFA (mandatory for Super Admins). Then create
  a second Super Admin from the Users page: at least two active ones are required before either
  can be disabled or demoted.

Every user HR creates works the same way: `POST /users` returns the one-time `activationLink`,
shown once in the UI for HR to share, until email delivery arrives (Phase 9).

## TLS and proxies

The shipped configuration makes the **web (nginx) container the edge**: clients connect to it
directly and TLS terminates there. The session cookies are `Secure`, so the app only works
over HTTPS in production.

- nginx (`infrastructure/docker/nginx.conf`) listens on:
  - **443**: the app, over TLS 1.2/1.3 with Mozilla "intermediate" ciphers. Every response
    carries `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
  - **80**: `/healthz` only (for probes and the container healthcheck); everything else gets
    a `301` to `https://$host$request_uri`.
- Compose publishes `${WEB_HTTPS_PORT:-8443}:443` and `${WEB_PORT:-8080}:80`. In production
  set `WEB_HTTPS_PORT=443` and `WEB_PORT=80`: the redirect has no port in it, so it only lands
  correctly when HTTPS is on 443.
- Certificates: put `fullchain.pem` (certificate plus intermediates) and `privkey.pem` in
  `CERTS_DIR` (default `infrastructure/certs/`, gitignored). Compose mounts it read-only at
  `/etc/nginx/certs`; nginx does not start without both files. To renew, replace the files
  and run `docker compose -f infrastructure/compose/docker-compose.prod.yml exec web nginx -s reload`.
  Keep `privkey.pem` readable only by the deploy user (`chmod 600`).
- `PUBLIC_BASE_URL` and `CORS_ORIGIN` in `.env.production.app` must be the `https://` origin.
- The api runs with `TRUST_PROXY=1` (set in `docker-compose.prod.yml`). It trusts exactly one
  hop, nginx, and takes the client IP from the last `X-Forwarded-For` entry, the one nginx
  appended from `$remote_addr`. This IP feeds the login rate limiter and the audit `actor_ip`.
  nginx forwards `X-Forwarded-Proto $scheme` (always `https` for app traffic).

Local check with a throwaway self-signed certificate (never commit it):

```sh
mkdir -p /tmp/cv-certs && docker run --rm -v /tmp/cv-certs:/out alpine:3.22 sh -c \
  'apk add -q openssl && openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
   -addext subjectAltName=DNS:localhost -keyout /out/privkey.pem -out /out/fullchain.pem'
CERTS_DIR=/tmp/cv-certs docker compose -f infrastructure/compose/docker-compose.prod.yml up -d --build --wait
curl -k https://localhost:8443/healthz     # {"status":"ok"}
curl -I http://localhost:8080/             # 301 Moved Permanently, Location: https://localhost/
```

**Alternative: TLS terminates upstream.** If a load balancer or proxy in front of nginx
terminates TLS, change these settings together, or every client will look like the proxy:

1. Preferably have the upstream proxy re-encrypt to nginx's 443 (any certificate it trusts);
   then nginx needs no change. If it must speak plain HTTP to nginx, replace the port-80
   server's `return 301` with the app locations from the 443 server, and set
   `proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;` there.
2. api: set `TRUST_PROXY=2` (the upstream proxy plus nginx). Better, list the exact proxy
   addresses: `TRUST_PROXY=<lb-ip-or-cidr>, <docker-subnet-cidr>`. `true` is rejected.
3. Send HSTS from the upstream proxy (nginx's own header only goes out on its 443).
4. Make sure the upstream proxy overwrites any client-supplied `X-Forwarded-For` and
   `X-Forwarded-Proto` rather than appending to them unchecked. Do not publish the web ports
   anywhere except to that proxy.

## ClamAV (malware scanner)

The `clamav` service (`clamav/clamav:1.5.5`) scans every uploaded 201 document. Only the worker
talks to it (`CLAMAV_HOST=clamav`, port 3310 on the compose network; not published on the host).

- **Memory:** clamd holds the signature database in RAM: plan for about 1 to 1.5 GB, and up to
  about 3 GB for a short time while it reloads updated signatures (the old and new databases are
  both loaded). Size the host for this on top of postgres, api and worker.
- **Network:** `freshclam` inside the container downloads signatures over outbound HTTPS
  (`database.clamav.net`, a CDN). Allow it through the firewall or proxy. Without it the first
  start never gets signatures and clamd never becomes healthy; later, signatures just go stale.
- **Slow first start:** with an empty `clamdb` volume the download takes minutes (typically 2 to
  5). The healthcheck allows `start_period` 300 s plus 10 x 30 s retries. Keep the `clamdb`
  volume across upgrades so restarts only reload.
- **When it is down or not ready:** nothing else stops. The worker depends on clamav only being
  *started*, so imports and other jobs keep running. Uploads are still accepted but stay
  `PENDING` (quarantined, not downloadable); the scan job retries with backoff (5 retries) and
  then marks the file `ERROR` (still not downloadable, blob kept). A file is never `CLEAN`
  without a scanner verdict. Once clamd is back, new uploads scan normally; a file left in
  `ERROR` must be uploaded again.
- **Check it:** `docker compose -f infrastructure/compose/docker-compose.prod.yml ps clamav`
  (health) and `... logs clamav` (freshclam and clamd output).

## Recorded timings

Local verification run on 2026-12-07 (Windows 11, Docker Desktop 29.9.3, Git Bash; `age` not
installed on the host, so the container fallback was used). The database held only the
migrated schema, reference data and one audit entry, so these are floor values; the time is
dominated by container start-up, not data volume.

| Step | Command | Result | Time |
| --- | --- | --- | --- |
| Build images (cold cache) | `docker compose -f infrastructure/compose/docker-compose.prod.yml build` | api + web built | 103 s |
| Start stack | `... up -d --wait` | postgres/api/web healthy, migrate exited 0 (before clamav was added; see the note below) | 25 s |
| Health | `curl -s localhost:8080/healthz` / `/readyz` | `{"status":"ok"}` both | < 1 s |
| Backup | `backup.sh` | 80,989-byte `.dump.age`, audit head logged | 4 s |
| Restore test | `restore-test.sh` | 13 tables counted, head present, `audit chain OK (1 entries)`, exit 0 | 12 s (decrypt + restore 6 s) |
| Restore test, wrong key | `restore-test.sh` with another identity | `age: no identity matched`, exit 1, scratch removed | - |
| Real restore | `restore.sh <file> --yes` on the throwaway stack | api/worker back, verifier OK | 11 s |

Since Phase 3 the stack includes `clamav`, and `up -d --wait` also waits for its healthcheck:
on a first start (empty `clamdb` volume) that is the signature download, typically 2 to 5
minutes and up to ~10 (`start_period` plus retries), so 25 s no longer describes a fresh
`up -d --wait`. With signatures already in the volume, clamd still needs about a minute to
load them. See [ClamAV](#clamav-malware-scanner).

Phase 3 run on 2026-12-10 (same machine, Docker Desktop, Git Bash, `age` via the image): a
throwaway `careview-prod` stack (`postgres`, `migrate`, `api` only; 16 migrations) holding
four synthetic `files` rows (CLEAN, PENDING, NOT_REQUIRED, and an INFECTED one without a blob)
and their three blobs.

| Step | Command | Result | Time |
| --- | --- | --- | --- |
| Backup | `backup.sh` | 140,104-byte `.dump.age` + 4,296-byte `careview-files-….tar.age`, `files_count=3` logged | 5 s |
| Restore test | `restore-test.sh` | files archive ok (3 files, every restored row has its blob), `audit chain OK`, exit 0 | 13 s |
| Restore test, row without blob | one more CLEAN row whose blob does not exist, new backup, `restore-test.sh` | `files archive lacks 1 blob(s) of restored file rows`, exit 1 | - |

The file store restore step (3 above) was not run end to end. The throwaway stack and its
volumes were removed afterwards with `docker compose -p careview-prod down -v`.
