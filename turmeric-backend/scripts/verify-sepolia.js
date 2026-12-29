/**
 * Verify the deployed TurmericSupplyChain contract on Ethereum Sepolia Etherscan.
 *
 * Prerequisites (set privately in .env or shell — never commit):
 *   SEPOLIA_RPC_URL, ETHERSCAN_API_KEY
 *   turmeric-backend/deployments/sepolia.json (created by `npm run deploy:sepolia`)
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== 11155111n) {
    throw new Error(
      `Expected Ethereum Sepolia (chainId 11155111), got chainId ${network.chainId}. Run with --network sepolia.`
    );
  }

  if (!process.env.ETHERSCAN_API_KEY || !process.env.ETHERSCAN_API_KEY.trim()) {
    throw new Error("ETHERSCAN_API_KEY is not set. Add it privately to turmeric-backend/.env before verifying.");
  }

  const manifestPath = path.join(__dirname, "..", "deployments", "sepolia.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error("deployments/sepolia.json not found. Deploy to Sepolia first via `npm run deploy:sepolia`.");
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const contractAddress = manifest.contractAddress || manifest.address;
  const adminAddress = manifest.deployer || manifest.admin;

  if (!contractAddress || !adminAddress) {
    throw new Error("deployments/sepolia.json is missing contractAddress or deployer/admin constructor argument.");
  }

  console.log(`Verifying TurmericSupplyChain at ${contractAddress} on Sepolia...`);
  await hre.run("verify:verify", {
    address: contractAddress,
    constructorArguments: [adminAddress],
  });

  console.log(`Verified: https://sepolia.etherscan.io/address/${contractAddress}#code`);
}

main().catch((err) => {
  console.error("Verification failed:", err.message);
  process.exit(1);
});
