# HaldiChain Backend (`turmeric-backend`)

Express 5 API, Mongoose 8 models, incremental blockchain event indexer, tamper-evident `AuditLog`, `Idempotency-Key` middleware, Hardhat smart contract project (`TurmericSupplyChain.sol` v2), and automated test suites.

## Common Commands

```bash
# Compile Solidity contract (0.8.28, viaIR, EIP-170 checked)
npm run compile

# Local Hardhat node & deployment
npx hardhat node
npx hardhat run scripts/deploy.js --network localhost

# Start API server
npm run dev       # development (nodemon)
npm start         # production (node src/index.js)

# Tests
npm run test:contracts   # 12 Solidity Mocha/Chai tests
npm run test:backend     # 8 backend security, signer, idempotency, audit, indexer & health suites
npm run test:replset     # Real isolated MongoDB replica-set suite (mongodb-memory-server)
npm test                 # Runs all three above

# Ethereum Sepolia deployment, verification & live smoke tests (requires private env vars)
npm run deploy:sepolia
npm run verify:sepolia
npm run smoke:live
npm run seed:demo        # Requires SEED_CONFIRM=true and DEMO_*_PASSWORD env vars
```

See [../docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md](../docs/SEPOLIA_DEPLOYMENT_RUNBOOK.md) for deployment instructions.
