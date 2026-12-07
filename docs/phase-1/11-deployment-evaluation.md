# K. Deployment Evaluation — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval** · Cost figures are planning estimates (Dec 2026, ~₱58/USD); get actual quotes before committing.

## 1. The deciding question

**Do employees need to open their payslips and file leave from their phones outside the office?** The master prompt says yes (mobile-first self-service). That favors cloud: an internal-only server would force every employee onto a VPN or office Wi-Fi.

## 2. Options

### Option A — Internal company server

```
Office LAN ── [Server: Docker Compose: nginx · web · api · worker · postgres · clamav] ── UPS
                     │                                   │
               VPN (WireGuard/Tailscale)          Encrypted backup → NAS + offsite cloud bucket
```

| Item | Requirement |
|---|---|
| Hardware | Small business server or mini-PC: 8 cores, 32 GB RAM, 2× 1 TB SSD in RAID 1, ECC preferred |
| Power / network | UPS (≥ 30 min), stable internet with static IP or VPN overlay |
| Software | Ubuntu LTS, Docker, encrypted disk, automatic security updates |
| Remote access | VPN for HR/Payroll/Bookkeeping working remotely; **every employee** needs VPN for self-service from outside |
| Backups | Local NAS + offsite encrypted bucket (mandatory — a fire/theft/ransomware event must not take payroll with it) |

### Option B — Secure cloud (recommended)

```
Internet ─ HTTPS ─ [Cloud VM / container service in Singapore region: nginx · web · api · worker · clamav]
                                   │                         │
                    Managed PostgreSQL (private network,     Private object storage
                    automated backups + PITR)                (201 docs, payslips)
                                   │
                    Cross-region encrypted backup copy
```

| Item | Requirement |
|---|---|
| Compute | 1 VM (2–4 vCPU, 4–8 GB) running Docker Compose — or a managed container service |
| Database | Managed PostgreSQL 18 with daily backups + point-in-time recovery, private networking |
| Storage | Private S3-compatible bucket with encryption, versioning, no public access |
| Region | **Singapore** (lowest latency to PH among major providers); cross-border transfer is permitted under the DPA with the company remaining accountable — note in privacy notice |
| Access control | HTTPS + MFA for privileged roles; optional IP allow-list for HR/Payroll/Bookkeeping admin routes |
| Staging | Second, smaller environment (can be shut down when idle) |

## 3. Comparison

| Criterion | A. Internal server | B. Secure cloud |
|---|---|---|
| **Initial cost** | ₱90k–₱180k (server, UPS, NAS, setup) | ≈ ₱0 hardware; setup effort only |
| **Monthly cost** | ₱1.5k–₱4k (power, offsite backup storage, VPN plan, domain/TLS) + IT time | ₱4k–₱9k production (VM ₱1.5–3k, managed Postgres ₱1.5–4k, storage/backup ₱0.5–1k, monitoring/email ₱0–1k) + ₱1–2k staging |
| **Maintenance** | High: OS patching, hardware failures, disk replacement, UPS, physical security, backup media | Low–medium: app & VM updates; DB patching/backups handled by provider |
| **Security** | Data stays on premises; but security depends on office physical security and in-house patching discipline | Strong provider baseline (encryption, isolation, DDoS); risk is misconfiguration → mitigated by IaC + checklist |
| **Availability** | Single box; office power/internet outages = downtime | Provider SLA (typically 99.9%+); no dependence on office power |
| **Backup & recovery** | Must build offsite copy yourself; restore = rebuild hardware if box dies (RTO days if no spare) | PITR built in; restore to new instance in minutes–hours |
| **Remote access** | VPN for everyone outside office | Native — any browser, phone included |
| **Scalability** | Fine for hundreds of employees; scaling = buy hardware | Resize in minutes |
| **Data Privacy Act** | Simplest story (local) | Allowed; requires provider due diligence + data processing terms |

**Free-tier warning:** free or "sleeping" tiers (instances that spin down when idle, free databases that pause or expire) are **not acceptable for production payroll** — cold starts, data limits, no PITR, and risk of deletion. Fine for throwaway demos only.

## 4. Recommendation

**Option B — secure cloud in the Singapore region**, Docker Compose on a VM + managed PostgreSQL + private object storage, plus an **independent offsite backup** (a second provider or region) so a single account problem cannot lose payroll history.

Choose **Option A** instead if: the company already has IT staff and a server room, management requires on-premises data, *and* employees will use self-service mainly on office Wi-Fi.

Provider choice (e.g. DigitalOcean, AWS, Google Cloud, Azure, Linode/Akamai — all have Singapore regions) is deferred to Phase 10 quotes; the architecture is provider-neutral (Docker + Postgres + S3 API).

## 5. Environments & CI/CD

| Env | Purpose | Data | Deploy |
|---|---|---|---|
| Development | Local Docker Compose per developer | Synthetic seed (50 fictional employees) | — |
| Staging | UAT, parallel payroll testing, restore drills | Synthetic or anonymized | Auto on merge to `main` |
| Production | Live | Real | Manual approval of a tagged release |

GitHub Actions: `ci.yml` (install → lint → typecheck → unit + golden payroll tests → API integration tests with Postgres service → build) on every PR; `release.yml` builds versioned images, pushes to registry, deploys to staging; production deploy requires manual approval in a protected GitHub Environment.

**Migrations:** run as a separate one-shot step with the migrator role *before* the new app version starts; every migration must be backward compatible with the previous app version (expand → migrate → contract); a fresh backup is taken automatically before any production migration.

## 6. Monitoring

Health endpoints (`/healthz`, `/readyz`), uptime check, structured logs shipped to a log service, alerts for: API errors spike, job failures (esp. payroll/backup), DB storage > 80%, certificate expiry, backup age > 26 h, audit chain verification failure.
