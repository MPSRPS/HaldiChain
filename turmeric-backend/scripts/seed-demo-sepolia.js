/**
 * Opt-in recruiter demo seed script for a deployed HaldiChain backend (Sepolia or local).
 *
 * Strict safety guards:
 *   - Requires SEED_CONFIRM=true (prevents accidental runs).
 *   - Reads ALL passwords from environment variables — zero hardcoded credentials!
 *   - Uses unique batch ID (`DEMO_BATCH_ID`, default `SEPOLIA-DEMO-01`).
 *
 * Usage:
 *   SEED_CONFIRM=true \
 *   BACKEND_URL=https://haldichain-backend.onrender.com \
 *   DEMO_ADMIN_USER=demo_admin \
 *   DEMO_ADMIN_PASSWORD=... \
 *   DEMO_STAGE_PASSWORD=... \
 *   npm run seed:demo
 */

async function postJson(baseUrl, path, body, { token, idempotencyKey } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${path} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function main() {
  if (process.env.SEED_CONFIRM !== "true") {
    throw new Error("Refusing to seed without SEED_CONFIRM=true.");
  }

  const baseUrl = (process.env.BACKEND_URL || "").trim().replace(/\/+$/, "");
  const adminUser = (process.env.DEMO_ADMIN_USER || "").trim();
  const adminPass = process.env.DEMO_ADMIN_PASSWORD || "";
  const stagePass = process.env.DEMO_STAGE_PASSWORD || "";
  const batchId = (process.env.DEMO_BATCH_ID || "SEPOLIA-DEMO-01").trim();

  if (!baseUrl || !adminUser || adminPass.length < 8 || stagePass.length < 8) {
    throw new Error(
      "Set BACKEND_URL, DEMO_ADMIN_USER, DEMO_ADMIN_PASSWORD (>=8 chars), and DEMO_STAGE_PASSWORD (>=8 chars)."
    );
  }

  const loginAdmin = await postJson(baseUrl, "/api/auth/login", {
    username: adminUser,
    password: adminPass,
  });
  const adminToken = loginAdmin.token;

  const users = [
    ["farmer", "demo_farmer"],
    ["processing", "demo_processor"],
    ["distributor", "demo_distributor"],
    ["supplier", "demo_supplier"],
    ["shopkeeper", "demo_shopkeeper"],
  ];

  const tokens = {};
  for (const [stage, username] of users) {
    try {
      await postJson(
        baseUrl,
        "/api/stage/create",
        { username, password: stagePass, stage },
        { token: adminToken }
      );
    } catch (err) {
      if (!String(err.message).includes("409")) throw err;
    }
    const login = await postJson(baseUrl, "/api/stage/login", {
      username,
      password: stagePass,
      stage,
    });
    tokens[stage] = login.token;
  }

  const runPrefix = `seed-${batchId}`;
  const harvest = await postJson(
    baseUrl,
    "/api/harvest",
    {
      farmer_id: "demo_farmer",
      product_name: "Sangli Golden Turmeric",
      batch_id: batchId,
      harvest_date: new Date().toISOString().slice(0, 10),
      gps_coordinates: "16.8524, 74.5815",
      fertilizer: "Organic Vermicompost",
      organic_status: "Organic",
      quantity_gm: 1000,
    },
    { token: tokens.farmer, idempotencyKey: `${runPrefix}-harvest` }
  );
  console.log("Harvest tx:", harvest.txHash);

  const mint = await postJson(
    baseUrl,
    `/api/batches/${encodeURIComponent(batchId)}/create-packets`,
    {
      processing_gps: "16.8600, 74.5900",
      grinding_facility_name: "Sangli Heritage Mill",
      moisture_content: 5.5,
      curcumin_content: 3.25,
      heavy_metals: "Pass",
      physical_properties: "Fine vibrant saffron powder",
      packaging_date: new Date().toISOString().slice(0, 10),
      expiry_date: "2027-12-31",
      sending_box_code: `${batchId}-BOX1`,
      distributor_id: "demo_distributor",
      packet_size_gm: 100,
      count: 2,
    },
    { token: tokens.processing, idempotencyKey: `${runPrefix}-mint` }
  );
  const packetIds = mint.packetIds;
  console.log("Minted packets:", packetIds);

  await postJson(
    baseUrl,
    "/api/distributor/receive",
    {
      batch_id: batchId,
      farmer_id: "demo_farmer",
      distributor_id: "demo_distributor",
      count: 2,
      received_box_code: `${batchId}-BOX1`,
      sending_box_code: `${batchId}-BOX2`,
      dispatch_date: new Date().toISOString().slice(0, 10),
      gps_coordinates: "18.5204, 73.8567",
      supplier_id: "demo_supplier",
    },
    { token: tokens.distributor, idempotencyKey: `${runPrefix}-dist` }
  );

  await postJson(
    baseUrl,
    "/api/supplier/receive",
    {
      batch_id: batchId,
      farmer_id: "demo_farmer",
      supplier_id: "demo_supplier",
      count: 2,
      received_box_code: `${batchId}-BOX2`,
      receipt_date: new Date().toISOString().slice(0, 10),
      gps_coordinates: "19.0760, 72.8777",
      shopkeeper_id: "demo_shopkeeper",
    },
    { token: tokens.supplier, idempotencyKey: `${runPrefix}-sup` }
  );

  await postJson(
    baseUrl,
    "/api/shopkeeper/receive",
    {
      batch_id: batchId,
      farmer_id: "demo_farmer",
      shopkeeper_id: "demo_shopkeeper",
      count: 2,
      date_received: new Date().toISOString().slice(0, 10),
      gps_coordinates: "19.1136, 72.8697",
    },
    { token: tokens.shopkeeper, idempotencyKey: `${runPrefix}-shop` }
  );

  const sold = await postJson(
    baseUrl,
    `/api/shopkeeper/packets/${encodeURIComponent(packetIds[0])}/mark-sold`,
    { shopkeeper_id: "demo_shopkeeper" },
    { token: tokens.shopkeeper, idempotencyKey: `${runPrefix}-sold` }
  );

  console.log("\nDemo seed complete!");
  console.log("SOLD packet (shows reuse warning):  ", packetIds[0], "tx:", sold.txHash);
  console.log("UNSOLD packet (shows authentic):    ", packetIds[1]);
}

main().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
