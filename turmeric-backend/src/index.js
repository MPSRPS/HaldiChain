require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { validateRuntimeEnv, getAllowedOrigins, isOriginAllowed } = require("./config/env");
const harvestRoutes = require("./route");
const authRoutes = require("./routes/auth");
const stageAuthRoutes = require("./routes/stageAuth");
const roleRoutes = require("./routes/roles");
const auditRoutes = require("./routes/audit");
const mongoose = require("mongoose");
const reconcileRoutes = require("./routes/reconcile");
const healthRoutes = require("./routes/health");
const { setShuttingDown } = require("./routes/health");
const { startIndexer, stopIndexer } = require("./services/indexer");
const requestIdMiddleware = require("./middleware/requestId");
const connectDB = require("./config/database");
const { resetNonce } = require("./services/contractService");
const errorHandler = require("./middleware/errorHandler");

// Fail fast on invalid/missing critical security configuration before accepting traffic
validateRuntimeEnv();

const app = express();
app.disable("x-powered-by");

// Trust reverse proxy (Caddy / Render / Railway / Nginx) for accurate rate-limit IPs
if (process.env.TRUST_PROXY === "true" || process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

// Security headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// Environment-based CORS allowlisting (allows local Wi-Fi LAN origins ONLY in dev when ALLOWED_ORIGINS is unset)
const allowedOrigins = getAllowedOrigins();
app.use(
  cors({
    origin(origin, callback) {
      if (isOriginAllowed(origin, allowedOrigins)) {
        return callback(null, true);
      }
      const err = new Error("Origin not allowed by CORS policy.");
      err.code = "CORS_ORIGIN_DENIED";
      return callback(err);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
  })
);

// Request correlation ID for tracing & audit logs
app.use(requestIdMiddleware);

// Single JSON parser with strict size limit (fixes duplicate express.json() bug)
app.use(express.json({ limit: "100kb" }));

// Mount routes
app.use("/api", harvestRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/stage", stageAuthRoutes);
app.use("/api/roles", roleRoutes);
app.use("/api/admin", auditRoutes);
app.use("/api/admin", reconcileRoutes);
app.use("/api/health", healthRoutes);

// Root status endpoint
app.get("/", (req, res) => {
  res.json({ service: "HaldiChain API", status: "ok" });
});

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({ error: "Route not found.", message: "Route not found." });
});

// Centralized sanitized error handler (must be last)
app.use(errorHandler);

const PORT = process.env.PORT || 3000;

async function startServer() {
  await connectDB();
  const server = app.listen(PORT, () => {
    console.log(`HaldiChain backend running on port ${PORT} (${process.env.NODE_ENV || "development"})`);
  });
  resetNonce();
  if (process.env.DISABLE_INDEXER !== "true") {
    startIndexer();
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    setShuttingDown(true);
    console.log(`Received ${signal}, shutting down gracefully...`);
    const forceTimer = setTimeout(() => process.exit(1), 10000);
    if (typeof forceTimer.unref === "function") forceTimer.unref();

    try {
      await stopIndexer(5000);
    } catch (_) {}

    server.close(async () => {
      try {
        if (mongoose.connection.readyState !== 0) {
          await mongoose.connection.close();
        }
      } catch (_) {}
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err.message);
    process.exit(1);
  });
}

module.exports = { app, startServer };
