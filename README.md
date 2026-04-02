# Solar-Trading (Vidyut Setu)

Production-style peer-to-peer solar energy marketplace where households trade surplus clean power directly, settle instantly, and verify integrity in real time.

## Vision

India has millions of rooftop solar systems, but local households still cannot efficiently trade neighborhood surplus without friction, trust gaps, or heavy intermediary fees.

Solar-Trading (Vidyut Setu) creates a digital neighborhood energy exchange where:

- Prosumers publish real-time surplus energy.
- Consumers buy exact kWh on demand.
- Settlement is immediate, idempotent, and tamper-evident.
- Every trade contributes measurable carbon reduction.

## Why This Is Different

This project is not just a UI demo or a static marketplace. It is designed as a trust-first, judge-ready platform with practical reliability controls:

- Atomic-safe settlement flow (transaction-first, resilient fallback mode).
- Idempotent trade execution to prevent duplicate charging.
- Hash-chain ledger with signed integrity seals (HMAC) for authenticity.
- Runtime audit endpoint for chain and signature health.
- Real-time telemetry in the product UI (API/DB/WS/audit status).
- Listing expiry to prevent stale or unrealistic market inventory.

## Product Snapshot

### Roles

- Prosumer: monitors generation vs consumption, publishes surplus listings, manages active supply.
- Consumer: filters listings, buys exact quantity, verifies payment flow, downloads green certificate.

### Core Tabs

- Market: live listings, quantity-based buying, dynamic pricing signals, listing expiry countdown.
- Community: environmental impact, leaderboard, network metrics, security posture panel.
- Ledger: immutable transaction stream, audit badges, certificate export per transaction.

## Architecture (High Level)

### Frontend

- React + Vite
- Tailwind + custom design system
- Recharts for live energy visualization
- Socket.IO client for real-time updates

### Backend

- Node.js + Express
- MongoDB + Mongoose
- JWT-based auth
- Socket.IO server for trade/listing events

### Data Integrity

- Hash-chain model for transaction linking
- Signed integritySeal for each new settlement
- Audit API to report anomalies across chain and signature verification

## Security and Reliability Controls

### API and Access Hardening

- Helmet headers
- Request rate limiting (global and login-specific)
- Strict CORS allow-list behavior
- Request ID propagation for traceability

### Settlement Safety

- Idempotency key required for trade operations
- Duplicate replay detection returns original transaction metadata
- Wallet arithmetic performed in integer cents-equivalent math
- Optimistic fallback mode if Mongo transactions are unsupported

### Ledger Trust Model

- Hash-chain continuity verification
- HMAC-based integrity seal verification
- Legacy transaction compatibility mode (no false tampered flags)

## Real-Time Experience

- listing:new and trade:settled socket events
- Frontend health indicators for API, DB, and WebSocket state
- Live audit strip showing chain status, signature status, anomalies, and legacy count

## Green Impact Model

- Default carbon factor: 0.82 kg CO2 avoided per kWh traded vs coal-heavy baseline
- Auto-computed CO2 savings per trade
- Community trees-equivalent and aggregate impact metrics

## Quick Start

### Prerequisites

- Node.js 18+
- npm 9+
- MongoDB running at localhost:27017

Note: Docker compose support exists in the database folder, but local mongod works fine without Docker.

### 1) Clone and install

```bash
git clone https://github.com/adityagrinds/Solar-Trading.git
cd Solar-Trading
npm --prefix backend install
npm --prefix frontend install
```

### 2) Configure environment

Create backend env from template:

```bash
copy backend\.env.example backend\.env
```

Required backend variables:

- PORT=5055
- MONGO_URI=mongodb://localhost:27017/sauryasetu
- JWT_SECRET=<strong-random-secret>
- LEDGER_SIGNING_SECRET=<strong-random-secret>
- CLIENT_ORIGIN=http://localhost:5188
- LISTING_TTL_MINUTES=20

Frontend env:

```bash
copy frontend\.env.example frontend\.env
```

- VITE_API_BASE=http://localhost:5055/api
- VITE_WS_URL=http://localhost:5055

### 3) Seed demo users

```bash
npm --prefix backend run seed
```

### 4) Run backend and frontend

```bash
npm --prefix backend run dev
npm --prefix frontend run dev
```

Open: http://localhost:5188

## Demo Credentials

- Prosumer: prosumer@sauryasetu.local / 123456
- Consumer 1: consumer@sauryasetu.local / 123456
- Consumer 2: consumer2@sauryasetu.local / 123456
- Consumer 3: consumer3@sauryasetu.local / 123456

## API Surface (Essential)

### Auth

- POST /api/auth/login

### Market

- GET /api/wallet/me
- GET /api/listings
- POST /api/broadcast
- DELETE /api/listings/:id
- POST /api/trade (requires x-idempotency-key)

### Community

- GET /api/community/stats

### Ledger

- GET /api/ledger/recent
- GET /api/ledger/audit
- GET /api/ledger/certificate/:id

### Ops

- GET /api/health

## What Judges Can Verify Live

1. Real trade completion with payment token verification.
2. Idempotent replay protection by repeating same idempotency key.
3. Ledger audit endpoint reporting chain and signature health.
4. Certificate payload containing hash and integrity seal metadata.
5. UI trust telemetry showing live health and audit state.

## Hackathon Positioning

### Problem Fit

- Solves local energy exchange inefficiency and trust barriers.

### Technical Depth

- Real-time systems + distributed integrity primitives + resilient settlement semantics.

### Practicality

- Works with existing rooftop households, simple role-based UX, measurable climate outcomes.

### Scalability Path

- Neighborhood -> ward -> city rollouts with policy and utility integration potential.

## Next Milestones

- Smart meter ingestion and automated surplus discovery.
- Dynamic escrow / delayed settlement policies.
- Dispute workflows and compliance logs.
- Multi-zone price intelligence and grid signal integration.
- Deployment profiles for cloud + edge community nodes.

## License

This repository currently does not define a license file. Add a LICENSE before production or public commercial use.