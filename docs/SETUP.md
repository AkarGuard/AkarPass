# AkarPass Setup Guide

## Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| Node.js | ≥ 20 | JavaScript runtime |
| pnpm | ≥ 9 | Package manager (supply-chain hardened) |
| PostgreSQL | ≥ 14 | Only for your own sync server |
| Rust + Cargo | ≥ 1.77 | Tauri desktop backend |
| Xcode | ≥ 15 | iOS mobile (macOS only) |
| Android Studio | latest | Android mobile |

---

## 1. Clone & Install

```bash
git clone https://github.com/AkarGuard/AkarPass
cd AkarPass

# Install dependencies (frozen lockfile — no unexpected updates)
pnpm install --frozen-lockfile
```

---

## 2. Sync Server (optional)

The apps use the default sync server out of the box. To run your own, follow
[server/README.md](../server/README.md).

---

## 3. Environment Variables

None are required. `.env.example` lists the two variables for a self-hosted server.

---

## 4. Run the Web App

```bash
# From root
pnpm --filter @akarpass/web dev

# Open http://localhost:3000
```

---

## 5. Build the Desktop App (Tauri)

```bash
# Install Rust: https://rustup.rs
rustup update stable

# Build
pnpm --filter @akarpass/desktop build

# Or run in dev mode
pnpm --filter @akarpass/desktop dev
```

---

## 6. Run the Mobile App (React Native)

```bash
# iOS (macOS only)
pnpm --filter @akarpass/mobile ios

# Android
pnpm --filter @akarpass/mobile android
```

---

## 7. Build All Packages

```bash
# Build all packages and apps in correct order (via Turborepo)
pnpm build
```

---

## Security Audit

```bash
# Run dependency audit
pnpm audit

# Check for high/critical vulnerabilities
pnpm audit --audit-level=high
```

---

## Verify Supply Chain

```bash
# Verify lockfile integrity
pnpm install --frozen-lockfile

# Check package signatures (Node 22+)
node --experimental-require-module
```

---

## Production Checklist

- [ ] Run the sync server behind TLS and set `NEXT_PUBLIC_AKARPASS_API_URL`
- [ ] Enable HTTPS (required — HSTS header enforces it)
- [ ] Review and tighten CSP headers in `next.config.ts`
- [ ] Set up PostgreSQL backups
- [ ] Run `pnpm audit` and fix any high/critical findings
- [ ] Remove the `unsafe-eval` CSP directive (requires Next.js config update)
