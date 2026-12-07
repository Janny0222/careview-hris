# J. Security & Privacy — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**
> Context: the system processes personal and **sensitive personal information** (government IDs, salary, health-related leave) under the Philippine **Data Privacy Act of 2012 (RA 10173)** and NPC rules.

## 1. Authentication

| Control | Design |
|---|---|
| Passwords | Argon2id (memory-hard params tuned to ~250 ms on prod hardware); min 12 chars; checked against a breached-password list (offline k-anonymity list, no external calls); no forced periodic rotation (NIST 800-63B) |
| Sessions | Access JWT (10 min, signed HS256 / EdDSA, contains only `sub`, `sid`) + opaque refresh token (8 h idle / 7 days absolute for employees; 8 h absolute for privileged roles), both `HttpOnly; Secure; SameSite=Strict` cookies, path-scoped |
| Rotation | Every refresh issues a new refresh token; reuse of an old one ⇒ entire session family revoked + alert |
| Revocation | `sessions` table; logout, password change, role change, admin "sign out everywhere" |
| CSRF | SameSite=Strict + double-submit token header on all mutations |
| Brute force | Per-IP and per-account rate limits; progressive lockout (5 fails → 15 min); generic error messages |
| MFA | TOTP; **mandatory for HR, Payroll, Bookkeeping**; optional for employees; recovery codes (hashed) |
| Account recovery | Email reset link (single-use, 30 min, hashed token) for employees; privileged accounts reset only by another Super Admin + MFA re-enrollment |
| First login | One-time activation link; no default passwords emailed |

## 2. Authorization

- RBAC with permission keys + scopes (`own` / `department` / `all`) — see [03-roles-permissions.md](03-roles-permissions.md).
- `requirePermission()` middleware on every route; service methods re-check scope (defense in depth); repository queries for scoped users always include `WHERE employee_id = :sessionEmployeeId`.
- **Field-level filtering** via response serializers per permission (salary, bank, gov IDs, birth date, address).
- Object-level checks prevent IDOR: IDs are UUIDs **and** every fetch checks access — UUIDs are not treated as secrets.
- Maker–checker enforced in services and DB constraints.
- Automated authorization tests: a matrix test enumerates every route × role and asserts 200/403.

## 3. Sensitive data protection

| Data | Protection |
|---|---|
| Government IDs, bank account numbers, company TIN | AES-256-GCM application-level encryption; key from env/secret store (`DATA_ENCRYPTION_KEY`, versioned for rotation); HMAC-SHA256 blind index for uniqueness; `last4` for display |
| Salary | Not encrypted at field level (needed for SQL reporting) but access-restricted by permission and DB role; excluded from logs |
| Passwords, tokens, MFA secrets | Argon2id hashes / SHA-256 token hashes / encrypted TOTP secret |
| Database at rest | Encrypted disk (LUKS/BitLocker on internal server; provider encryption in cloud) |
| Backups | Encrypted before leaving the host (age/GPG or restic with repository password) |
| Transport | TLS 1.2+ only, HSTS, internal certs via company CA or Let's Encrypt (if domain public) |
| Files | Private storage, random keys, served only via authorized API stream |
| Logs | Pino redaction: `password`, `token`, `authorization`, `cookie`, `*.sss*`, `*.tin*`, `*.accountNo*`, salary fields |
| Secrets | `.env` never committed; production secrets in Docker secrets / cloud secret manager; separate keys per environment |
| Dev/staging data | **Synthetic only.** No production dumps in dev. If staging ever needs prod-like data, it goes through an anonymization script first. |

## 4. Employee data privacy (Data Privacy Act alignment)

| Requirement | How the system / company addresses it |
|---|---|
| Lawful basis & transparency | Privacy notice shown at first login (employment contract + legal obligation as basis); acknowledgement recorded |
| Data minimization | Only fields needed for HR/statutory purposes; optional fields (sex, civil status) only if a statutory form requires them — **HR to confirm** |
| Data subject rights | Employee can view own data; "request correction" workflow; export of own data on request (HR-mediated) |
| Access limitation | RBAC + field-level masking; access to sensitive views logged |
| Retention & disposal | Retention schedule (see DB doc §7, pending HR/legal); purge/anonymize job with dry-run report and HR approval |
| Breach management | Incident runbook: contain → assess → notify NPC and affected employees **within 72 hours** of knowledge where the breach is notifiable; breach log maintained |
| Accountability | Company appoints/registers a **Data Protection Officer** with NPC as applicable; system provides audit reports for DPO |
| Privacy Impact Assessment | Recommend a PIA before go-live (template provided in Phase 10) |
| AI / external tools | No real employee data in AI prompts, screenshots, demos or public repos — enforced by synthetic seed data and by policy |

> Legal obligations (NPC registration, DPO, PIA) are the company's responsibility; the system supports them. Confirm with your DPO/legal counsel.

## 5. Payroll audit trail

- `audit.audit_logs`: actor, action, resource, timestamp, IP, reason, before/after JSON (sensitive values masked), correlation ID.
- Written **in the same DB transaction** as the change (no "changed but not logged").
- **Append-only**: app DB role has INSERT/SELECT only; trigger blocks UPDATE/DELETE.
- **Tamper-evident**: each row stores `hash = SHA-256(prev_hash || canonical_row)`; a nightly job verifies the chain and alerts on breaks. Daily chain head hash is copied into the offsite backup log.
- Audited actions: logins/failures, MFA changes, role/permission changes, employee create/update/archive, salary changes, gov ID/bank changes, imports, attendance corrections & manual edits, leave/OT approvals, payroll compute/adjust/submit/approve/return/release, payslip generate/view/download, disbursements, journal entries, statutory table create/activate, settings changes, sensitive report exports, file downloads.
- Audit viewer: HR only, filter by actor/resource/date, export logged.

## 6. File upload security

| Threat | Control |
|---|---|
| Oversized / zip bombs | Size limits per type; ExcelJS streaming; max rows; decompressed-size cap for XLSX |
| Wrong type / disguised executables | Extension allow-list + MIME + magic-byte sniffing |
| Macros / formulas | `.xlsm/.xls` rejected; formulas never evaluated (cached values only) |
| CSV/Excel formula injection in exports | Escape leading `= + - @ TAB CR` |
| Malware in 201 documents | ClamAV scan before file becomes downloadable (`scan_status`) |
| Path traversal | Random storage keys; original filename stored only as metadata |
| Content sniffing / XSS via files | `Content-Disposition: attachment` (inline only for PDFs/images), `X-Content-Type-Options: nosniff`, strict CSP |
| Public exposure | No static file serving; signed, short-lived, authorized downloads only |

## 7. Application security baseline

Helmet (strict CSP, frame-ancestors none), CORS allow-list (same-origin in prod), Zod validation on every input, parameterized queries only (Sequelize/raw `replacements`), rate limiting, request size limits, dependency scanning (`pnpm audit` + GitHub Dependabot), secret scanning in CI, container images from official slim bases run as non-root, read-only root FS where possible.

## 8. Backup & disaster recovery

| Item | Proposal (confirm with management) |
|---|---|
| **RPO** (max data loss) | **≤ 15 minutes** with continuous WAL archiving (pgBackRest); ≤ 24 h if only nightly dumps are used |
| **RTO** (max downtime) | **≤ 4 hours** to restore service on the same or standby host |
| Frequency | Continuous WAL + nightly full backup + weekly verified restore test; file storage synced nightly |
| Retention | Daily 14 days · weekly 8 weeks · monthly 12 months · year-end 10 years |
| Locations | (1) local backup disk on a separate device; (2) **offsite encrypted** copy (cloud object storage with object lock / immutability, or rotated encrypted drive kept offsite) |
| Encryption | Encrypted before upload; keys held by two named administrators, sealed copy stored offline |
| Verification | Automated weekly restore into a scratch database + integrity checks (row counts, audit hash chain, latest run totals); alert on failure |
| Restore drill | Full manual drill **quarterly**, documented with timing (proves RTO) |
| Responsible | Primary: IT/system administrator · Secondary: lead developer · Owner: HR head (business sign-off) — **names to be assigned** |
| Monitoring | Backup job success/failure, backup age, disk space, DB health → alert via email/Chat |
| Runbook | `docs/runbooks/restore.md` written in Phase 2 and tested before go-live |

An untested backup is not a backup: **go-live is blocked until one full restore drill has passed.**

## 9. Production security checklist (go-live gate)

- [ ] TLS everywhere, HSTS on, HTTP → HTTPS redirect
- [ ] MFA enforced for all privileged accounts; ≥ 2 Super Admins
- [ ] All default/demo accounts removed; seed data is synthetic only
- [ ] Secrets in secret store; `.env` absent from images and repo; keys unique to production
- [ ] DB not exposed to network beyond app hosts; app role cannot DDL or edit audit
- [ ] Field encryption key backed up securely (loss = loss of gov IDs/bank data)
- [ ] Authorization matrix tests green; IDOR tests green
- [ ] Dependency + container scans clean of high/critical
- [ ] Backups running; restore drill passed and documented
- [ ] Audit hash-chain verification job running
- [ ] Log redaction verified (grep logs for test SSS/TIN values)
- [ ] Rate limits and lockout verified
- [ ] Privacy notice live; DPO informed; PIA done
- [ ] Statutory tables verified against official PDFs and activated by maker–checker
- [ ] Parallel payroll run signed off by HR, Payroll and Bookkeeping
- [ ] Incident & breach-notification runbook distributed
