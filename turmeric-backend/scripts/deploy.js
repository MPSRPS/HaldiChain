const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

// Publicly known Hardhat Account #0 address — blocked on non-local networks
const HARDHAT_DEFAULT_ACCOUNT_0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";

const STAGE_ROLES = [
  "FARMER_ROLE",
  "PROCESSOR_ROLE",
  "DISTRIBUTOR_ROLE",
  "SUPPLIER_ROLE",
  "SHOPKEEPER_ROLE",
];

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const chainId = network.chainId;
  const networkName = hre.network.name;
  const isLocal = chainId === 31337n;

  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) {
    throw new Error(`No deployer signer configured for network "${networkName}" (chainId ${chainId}).`);
  }

  if (!isLocal && deployer.address.toLowerCase() === HARDHAT_DEFAULT_ACCOUNT_0) {
    throw new Error(
      `Refusing to deploy on non-local network "${networkName}" (chainId ${chainId}) with the public Hardhat Account #0 key. Configure a dedicated SEPOLIA_PRIVATE_KEY.`
    );
  }

  console.log(`Deploying TurmericSupplyChain to "${networkName}" (chainId ${chainId}) with account: ${deployer.address}`);

  const TurmericSupplyChain = await hre.ethers.getContractFactory("TurmericSupplyChain");
  const contract = await TurmericSupplyChain.deploy(deployer.address);
  await contract.waitForDeployment();

  const deployTx = contract.deploymentTransaction();
  const receipt = deployTx ? await deployTx.wait() : null;
  const address = await contract.getAddress();

  console.log("TurmericSupplyChain deployed to:", address);
  if (receipt) {
    console.log("Deployment block:", receipt.blockNumber, "txHash:", receipt.hash);
  }

  // Optionally grant operational stage roles to the deployer (custodial signer).
  // Enabled by default on local Hardhat; explicit opt-in required on public networks.
  const autoGrantEnv = process.env.AUTO_GRANT_ROLES;
  const shouldGrantRoles = isLocal ? autoGrantEnv !== "false" : autoGrantEnv === "true";

  if (shouldGrantRoles) {
    console.log("Granting stage roles to deployer signer:", deployer.address);
    for (const roleName of STAGE_ROLES) {
      const roleHash = await contract[roleName]();
      const tx = await contract.grantRole(roleHash, deployer.address);
      await tx.wait();
      console.log(`  Granted ${roleName}`);
    }
  } else {
    console.log("Skipping automatic role grants (AUTO_GRANT_ROLES not enabled).");
  }

  // 1) Sync compiled ABI into src/config/TurmericSupplyChain.json so fallback ABI never drifts
  const artifactPath = path.resolve(
    __dirname,
    "../artifacts/contracts/TurmericSupplyChain.sol/TurmericSupplyChain.json"
  );
  const bundledAbiPath = path.resolve(__dirname, "../src/config/TurmericSupplyChain.json");
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  fs.writeFileSync(
    bundledAbiPath,
    JSON.stringify({ contractName: artifact.contractName, abi: artifact.abi }, null, 2) + "\n"
  );
  console.log("Synced ABI to src/config/TurmericSupplyChain.json");

  // 2) Record deployment manifest (no secrets)
  const deploymentsDir = path.resolve(__dirname, "../deployments");
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const manifestPath = path.join(deploymentsDir, `${networkName}.json`);
  const manifest = {
    contractName: "TurmericSupplyChain",
    network: networkName,
    chainId: chainId.toString(),
    address,
    deployer: deployer.address,
    txHash: receipt?.hash || null,
    blockNumber: receipt?.blockNumber ?? null,
    deployedAt: new Date().toISOString(),
    rolesGrantedToDeployer: shouldGrantRoles,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Saved deployment manifest to deployments/${networkName}.json`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
