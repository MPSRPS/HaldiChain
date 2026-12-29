# HaldiChain — Ethereum Sepolia, Render, Vercel & MongoDB Atlas Runbook

> **Security Rule:** Never use Hardhat Account #0 on Sepolia or any public network. Never commit private keys, RPC keys, JWT secrets, or MongoDB URIs. Enter all secrets directly in hosting dashboards or your gitignored local `.env`.

---

## Step 1 — Create Dedicated Sepolia Wallet & RPC Endpoint
1. Generate a **brand-new wallet** strictly for Sepolia testing (never reuse personal/mainnet funds or Hardhat Account #0):
   ```bash
   node -e "const w = require('ethers').Wallet.createRandom(); console.log('Address:', w.address); console.log('Keep private key offline/secret!')"
   ```
2. Fund the new address with small **Sepolia test ETH** via a public faucet (e.g. Google Cloud Web3 / Alchemy / Infura Sepolia faucet).
3. Create an RPC URL (Alchemy / Infura / QuickNode) for **Ethereum Sepolia (Chain ID `11155111`)**.
4. Create a free **Etherscan API key** for source verification.

---

## Step 2 — Deploy & Verify `TurmericSupplyChain.sol` on Sepolia
Add these privately to `turmeric-backend/.env` (or export them in your terminal):
```bash
SEPOLIA_RPC_URL="https://eth-sepolia.g.alchemy.com/v2/<YOUR_KEY>"
SEPOLIA_PRIVATE_KEY="0x<YOUR_DEDICATED_SEPOLIA_KEY>"
SEPOLIA_CHAIN_ID="11155111"
ETHERSCAN_API_KEY="<YOUR_ETHERSCAN_KEY>"
AUTO_GRANT_ROLES="true"
```

Deploy and verify:
```bash
cd turmeric-backend
npm run compile
npm run deploy:sepolia
# Confirm output prints contract address and writes deployments/sepolia.json (non-secret manifest)
npm run verify:sepolia
# Expected: https://sepolia.etherscan.io/address/<CONTRACT_ADDRESS>#code
```
*(Note: `scripts/deploy.js` automatically refuses to deploy to non-local chains if Hardhat Account #0 is detected.)*

---

## Step 3 — Provision MongoDB Atlas (Replica Set)
1. Create a free **MongoDB Atlas M0** cluster (provides replica-set support required for ACID `AuditLog` transactions).
2. Create a dedicated database user with a strong random password (least-privilege `readWrite` on the `haldichain` DB).
3. Restrict Network Access to your Render outbound IPs (or temporary access while configuring, tightened afterward).
4. Copy the `mongodb+srv://...` connection string for Step 4.

---

## Step 4 — Deploy Backend to Render (`render.yaml`)
1. Push your cleaned branch to your GitHub repository *(only after untracking `.env.local` and confirming zero secrets in git history!)*.
2. In Render Dashboard → **New → Blueprint**, select the repository (`render.yaml` is auto-detected).
3. Populate the `sync: false` environment variables privately:
   - `MONGODB_URI` — MongoDB Atlas URI from Step 3
   - `JWT_SECRET` — fresh 48-byte hex secret (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`)
   - `RPC_URL` — your Sepolia RPC URL
   - `PRIVATE_KEY` — your dedicated Sepolia operational key (same key granted stage roles in Step 2)
   - `CONTRACT_ADDRESS` — deployed Sepolia address from Step 2
   - `ALLOWED_ORIGINS` — exact Vercel HTTPS origin (e.g. `https://haldichain.vercel.app`)
4. Deploy and confirm `https://<backend-host>/api/health/ready` returns HTTP `200`.

---

## Step 5 — Deploy Frontend to Vercel (`turmeric-frontend/vercel.json`)
1. In Vercel Dashboard → **Add New Project**, select the repo and set **Root Directory** to `turmeric-frontend`.
2. Add environment variables:
   - `REACT_APP_API_URL` = `https://<backend-host>` (no trailing slash)
   - `REACT_APP_QR_BASE_URL` = `https://<frontend-host>`
   - `REACT_APP_EXPLORER_BASE_URL` = `https://sepolia.etherscan.io`
   - `REACT_APP_NETWORK_NAME` = `Ethereum Sepolia (11155111)`
   - `REACT_APP_CHATBOT_URL` = *(leave empty to disable Landbot iframe)*
3. Deploy and verify `ALLOWED_ORIGINS` on Render matches the exact Vercel URL (redeploy Render if changed).

---

## Step 6 — Bootstrap Admin, Seed Demo Batch & Smoke-Test
1. Open `https://<frontend-host>/admin/login` and complete **First-time setup? Create initial admin**.
2. Run the non-destructive live smoke check:
   ```bash
   cd turmeric-backend
   BACKEND_URL=https://<backend-host> FRONTEND_URL=https://<frontend-host> npm run smoke:live
   ```
3. *(Optional recruiter demo data)* Seed 1 `SOLD` + 1 `UNSOLD` packet on Sepolia using env-supplied passwords:
   ```bash
   SEED_CONFIRM=true \
   BACKEND_URL=https://<backend-host> \
   DEMO_ADMIN_USER=<your-admin> \
   DEMO_ADMIN_PASSWORD='<strong-password>' \
   DEMO_STAGE_PASSWORD='<strong-demo-password>' \
   npm run seed:demo
   ```
4. Test both printed packet IDs on `https://<frontend-host>/tracking?packetId=...` (and scan the QR code from a phone to verify HTTPS + mobile rendering + Etherscan links).

---

## Pre-Publication Git Hygiene Checklist
Before pushing to a public GitHub repo:
- Delete plaintext root `users` file manually.
- Rotate any previously exposed Atlas password or `JWT_SECRET`.
- Untrack legacy env files: `git rm --cached turmeric-frontend/.env.local turmeric-frontend/scripts/.env.local`.
- Update `README.md` with your live contract address, Sepolia Etherscan link, backend URL, and frontend URL.
