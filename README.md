# Careview HRIS

Internal Philippine HRIS + payroll application (pnpm monorepo).

- `packages/shared` - role codes, permissions, error codes
- `packages/validation` - zod schemas shared by api and web
- `packages/payroll-engine` - decimal money math (server only)

```
pnpm install
pnpm test
pnpm lint
pnpm typecheck
```
