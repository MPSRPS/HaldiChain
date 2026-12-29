# HaldiChain — Turmeric Supply-Chain Provenance

**HaldiChain** is a full-stack Web3 provenance platform inspired by **Sangli Turmeric (Maharashtra)** — renowned for its rich saffron colour, distinctive aroma, traditional underground ***Peve*** storage, and **Geographical Indication (GI) registration (7 November 2018, Application No. 496)**.

It tracks turmeric across **5 authorized supply-chain stages** — **Farmer → Processor → Distributor → Supplier → Shopkeeper** — and lets consumers verify any packet via QR code with **EN | मराठी | हिंदी** language support, a **Turmeric Passport** card, and an **in-app camera QR scanner**.

> **Honest Scope:** HaldiChain provides digital supply-chain traceability. It does not issue official GI certification or independently certify GI authenticity.

---

## Key Features

- **5-Stage Role Workspaces:** Distinct dashboards and authenticated flows for Farmer (locked read-only GPS), Processor (lab metrics `0.00–100.00%` ×100 on-chain, weight-checked packet creation, all-stage QR reprinting), Distributor, Supplier, and Shopkeeper (atomic `1–100` packet handoffs, irreversible sale marking).
- **Consumer Verification & Anti-Reuse Protection:** Honest `404` for unknown IDs, unmistakable **`ALREADY SOLD — Inspect Physical Seal`** warnings, **Turmeric Passport** summary (`"Not recorded"` for missing fields), local XSS-safe QR printing (`qrcode`), in-app camera QR scanner (`jsqr`), and verified Leaflet/OpenStreetMap GPS journey map.
- **Admin Governance Console:** Live operational KPIs, Recharts analytics, role management, tamper-evident SHA-256 hash-chained `AuditLog` verification, incremental reorg-aware blockchain event indexer, reconciliation & guarded rebuild, and `/api/health/live` + `/api/health/ready` probes.
- **Security & Transaction Reliability:** Fail-fast `JWT_SECRET` (≥32 chars), bootstrap-only admin registration, server-side actor identity binding, pluggable `SignerProvider` (`hardhat` / `env` / `kms` interface), serialized `AsyncMutex` nonce management, SHA-256 `Idempotency-Key` deduplication, Helmet, CORS allowlisting, Zod validation, and rate limiting.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Smart Contract** | Solidity `0.8.28`, OpenZeppelin `AccessControl` & `Pausable`, Hardhat |
| **Backend API** | Node.js `22`, Express `5`, Mongoose `8`, Ethers `6`, Zod, Helmet |
| **Database** | MongoDB (replica set for multi-document ACID `AuditLog` transactions) |
| **Frontend** | React `18`, Tailwind CSS `3.4`, React Router `6`, Axios, Recharts, Leaflet, `qrcode`, `jsqr` |
| **Testing & Infra** | Hardhat Mocha/Chai, Jest, Playwright (Chrome), Docker Compose, Caddy HTTPS, GitHub Actions CI |

---

## Architecture Overview

```mermaid
flowchart LR
  Consumer["Consumer (Web / Mobile QR)"] -->|GET /api/journey/:id| FE["React 18 Frontend (Tailwind 3.4 + Leaflet)"]
  Stage["5 Stage Operators (Farmer..Shopkeeper)"] -->|JWT + Idempotency-Key| FE
  Admin["Admin Console"] -->|JWT + Audit + Reconcile| FE
  FE -->|publicApi / stageApi / adminApi| API["Express 5 API (Helmet, CORS, Zod, Rate Limit)"]
  API -->|ACID Tx + Unique + TTL| Mongo[("MongoDB Replica Set (AuditLog, Idempotency, Indexer)")]
  API -->|SignerProvider + AsyncMutex Nonce| Chain["TurmericSupplyChain.sol v2 (Hardhat / Sepolia)"]
  Indexer["Incremental Event Indexer + Reconciler"] -->|eth_getLogs + Block-Hash Reorg Guard| Chain
  Indexer --> Mongo
```

---

## Screenshots (Captured From Chrome E2E)

| Landing Page | Admin Dashboard & Readiness |
| :---: | :---: |
| ![Home](docs/screenshots/01-home.png) | ![Admin Dashboard](docs/screenshots/02-admin-dashboard.png) |

| Farmer Harvest (Read-Only GPS + On-Chain Tx) | Consumer Tracking (`ALREADY SOLD` + Leaflet Map) |
| :---: | :---: |
| ![Farmer Confirmed](docs/screenshots/03-farmer-confirmed.png) | ![Tracking Sold](docs/screenshots/04-tracking-sold.png) |

---

## Local Setup

```bash
# Option A: Docker Compose (MongoDB 7 rs0 + Hardhat + Backend + Nginx Frontend)
export JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")"
docker compose up --build

# Option B: Manual local stack
cd turmeric-backend && npm install && npm run compile
cd ../turmeric-frontend && npm install && npm run build
```

Run automated tests (`turmeric-backend/test/` organized by layer, `turmeric-frontend/src/__tests__/`):
```bash
cd turmeric-backend && npm test                                # Solidity + 8 backend + MongoDB replica-set
cd ../turmeric-frontend && CI=true npm test -- --watchAll=false
```

Full deployment steps: [docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md](docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md).

---

## Deployment Status

| Area | Status |
| :--- | :--- |
| **Core App & Smart Contract v2** | Implemented & Tested Locally (`0`-warning frontend build, Solidity/backend/MongoDB replset/Chrome E2E passing) |
| **Ethereum Sepolia, Render & Vercel** | Blueprints ready ([render.yaml](render.yaml), [turmeric-frontend/vercel.json](turmeric-frontend/vercel.json), [docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md](docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md)) — **Not deployed yet** (awaiting credentials & hosting access) |
| **Local HTTPS (Mobile GPS)** | Configured via [Caddyfile](Caddyfile) |
| **Third-Party Solidity Audit** | Not performed |

---

## Documentation

- [docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md](docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md) — Step-by-step Sepolia, Render, Vercel & MongoDB Atlas deployment guide
- [turmeric-backend/README.md](turmeric-backend/README.md) — Backend & smart contract command reference
