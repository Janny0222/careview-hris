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
  (written as `.partial`, renamed when complete).
- Appends to `$BACKUP_DIR/backup.log`: file, size, audit row count, the audit chain head hash
  (read *before* the dump, so it must be inside it) and the duration.
- Retention: keeps the newest `BACKUP_KEEP` files (default 14 = two weeks of dailies).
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
with at least the recorded row count, then runs `node dist/audit-verify.js` from the API image
(`API_IMAGE`, default `careview-api:local`) as `careview_app`. Any failure exits non-zero.
The scratch container and network are always removed.

## Real restore (destructive)

1. Run the restore test on the chosen file first.
2. Announce downtime. The app is unavailable while api/worker are stopped.
3. Restore:

   ```sh
   BACKUP_AGE_IDENTITY=/secure/careview-backup.key \
     infrastructure/backup/restore.sh /srv/careview-backups/careview-YYYYmmdd-HHMM.dump.age --yes
   ```

   This stops `api` and `worker`, drops and recreates `careview` (owner `careview_migrator`,
   `CONNECT` for `careview_app`), restores the dump, then starts `api` and `worker` again
   (the one-shot `migrate` runs first and applies any newer migrations).
4. Verify:

   ```sh
   docker compose -f infrastructure/compose/docker-compose.prod.yml run --rm --no-deps api node dist/audit-verify.js
   curl -s http://localhost:8080/readyz     # {"status":"ok"}
   ```

5. Record the restore in the ops log (which file, why, who, verifier output).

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

The shipped configuration assumes the **web (nginx) container is the edge**: clients connect
to it directly and TLS terminates there.

- The api runs with `TRUST_PROXY=1` (set in `docker-compose.prod.yml`). It trusts exactly one
  hop, nginx, and takes the client IP from the last `X-Forwarded-For` entry, the one nginx
  appended from `$remote_addr`. This IP feeds the login rate limiter and the audit `actor_ip`.
- nginx sends HSTS only when `$scheme` is `https` (the `map $scheme $hsts_header` in
  `infrastructure/docker/nginx.conf`) and forwards `X-Forwarded-Proto $scheme`.

If TLS terminates at an **upstream proxy or load balancer** in front of nginx, change these
settings together, or every client will look like the proxy and HSTS will never be sent:

1. api: set `TRUST_PROXY=2` (the upstream proxy plus nginx). Better, list the exact proxy
   addresses: `TRUST_PROXY=<lb-ip-or-cidr>, <docker-subnet-cidr>`. `true` is rejected.
2. nginx: key HSTS on the forwarded scheme by replacing `map $scheme $hsts_header` with
   `map $http_x_forwarded_proto $hsts_header`. Pass the original scheme through with
   `proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;`.
3. Make sure the upstream proxy overwrites any client-supplied `X-Forwarded-For` and
   `X-Forwarded-Proto` rather than appending to them unchecked. Do not publish the web port
   anywhere except to that proxy.

## Recorded timings

Local verification run on 2026-12-07 (Windows 11, Docker Desktop 29.9.3, Git Bash; `age` not
installed on the host, so the container fallback was used). The database held only the
migrated schema, reference data and one audit entry, so these are floor values; the time is
dominated by container start-up, not data volume.

| Step | Command | Result | Time |
| --- | --- | --- | --- |
| Build images (cold cache) | `docker compose -f infrastructure/compose/docker-compose.prod.yml build` | api + web built | 103 s |
| Start stack | `... up -d --wait` | postgres/api/web healthy, migrate exited 0 | 25 s |
| Health | `curl -s localhost:8080/healthz` / `/readyz` | `{"status":"ok"}` both | < 1 s |
| Backup | `backup.sh` | 80,989-byte `.dump.age`, audit head logged | 4 s |
| Restore test | `restore-test.sh` | 13 tables counted, head present, `audit chain OK (1 entries)`, exit 0 | 12 s (decrypt + restore 6 s) |
| Restore test, wrong key | `restore-test.sh` with another identity | `age: no identity matched`, exit 1, scratch removed | - |
| Real restore | `restore.sh <file> --yes` on the throwaway stack | api/worker back, verifier OK | 11 s |

The throwaway stack and its volumes were removed afterwards with
`docker compose -p careview-prod down -v`.
