/**
 * Non-destructive post-deployment smoke test for a live HaldiChain backend + frontend.
 *
 * Usage:
 *   BACKEND_URL=https://haldichain-backend.onrender.com \
 *   FRONTEND_URL=https://haldichain.vercel.app \
 *   npm run smoke:live
 *
 * Checks only read-only public endpoints and auth rejection — never writes to DB or chain.
 */

const assert = require("assert");

function normalizeBase(raw, label) {
  if (!raw || !raw.trim()) {
    throw new Error(`${label} is required (e.g. https://your-service.example.com).`);
  }
  const url = new URL(raw.trim());
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`${label} must use HTTPS for non-local deployments.`);
  }
  return url.origin;
}

async function check(label, fn) {
  await fn();
  console.log(`PASS ${label}`);
}

async function main() {
  const backendUrl = normalizeBase(process.env.BACKEND_URL, "BACKEND_URL");
  const frontendUrl = process.env.FRONTEND_URL
    ? normalizeBase(process.env.FRONTEND_URL, "FRONTEND_URL")
    : null;

  await check("GET /api/health/live returns 200", async () => {
    const res = await fetch(`${backendUrl}/api/health/live`);
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  });

  await check("GET /api/health/ready returns 200 (DB + RPC + chainId + bytecode + indexer)", async () => {
    const res = await fetch(`${backendUrl}/api/health/ready`);
    const body = await res.json().catch(() => ({}));
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(body)}`);
  });

  await check("GET /api/auth/bootstrap-status returns boolean initialized", async () => {
    const res = await fetch(`${backendUrl}/api/auth/bootstrap-status`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(typeof body.initialized, "boolean");
  });

  await check("GET /api/journey/UNKNOWN-SMOKE-CHECK returns 404 (no fake data)", async () => {
    const res = await fetch(`${backendUrl}/api/journey/UNKNOWN-SMOKE-CHECK`);
    assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  });

  await check("GET /api/admin/audit-logs rejects unauthenticated access (401)", async () => {
    const res = await fetch(`${backendUrl}/api/admin/audit-logs`);
    assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
  });

  if (frontendUrl) {
    await check("Frontend root returns 200 HTML without CDN Tailwind", async () => {
      const res = await fetch(`${frontendUrl}/`);
      assert.strictEqual(res.status, 200);
      const html = await res.text();
      assert(html.includes("HaldiChain"), "Missing HaldiChain title/brand");
      assert(!/cdn\.jsdelivr\.net.*tailwind/i.test(html), "CDN Tailwind detected!");
    });

    await check("Frontend /manifest.json and /favicon.ico return 200", async () => {
      for (const asset of ["/manifest.json", "/favicon.ico", "/logo192.png"]) {
        const res = await fetch(`${frontendUrl}${asset}`);
        assert.strictEqual(res.status, 200, `${asset} returned ${res.status}`);
      }
    });

    await check("Frontend deep link /tracking returns 200 SPA shell", async () => {
      const res = await fetch(`${frontendUrl}/tracking`);
      assert.strictEqual(res.status, 200);
    });
  }

  console.log("\nAll HaldiChain deployment smoke checks PASSED.");
}

main().catch((err) => {
  console.error("Smoke test FAILED:", err.message);
  process.exit(1);
});
