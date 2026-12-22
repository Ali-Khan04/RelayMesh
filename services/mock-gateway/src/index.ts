import "dotenv/config";
import express from "express";
import {
  httpTracingMiddleware,
  poolFor,
  startMetrics,
  sleep,
  log,
  withTransaction,
} from "../../../packages/shared/src/index.js";
const pool = poolFor("gateway_db");
await pool.query(`CREATE TABLE IF NOT EXISTS charges(key TEXT PRIMARY KEY, amount NUMERIC(12,2) NOT NULL, status TEXT NOT NULL CHECK(status IN ('PENDING','CHARGED','REFUNDED','CANCELLED')), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ledger(id BIGSERIAL PRIMARY KEY, key TEXT NOT NULL, entry_type TEXT NOT NULL, amount NUMERIC(12,2) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS gateway_config(id INTEGER PRIMARY KEY CHECK(id=1), timeout_rate NUMERIC NOT NULL, charge_after_timeout_rate NUMERIC NOT NULL, latency_ms INTEGER NOT NULL);`);
await pool.query(
  "INSERT INTO gateway_config(id,timeout_rate,charge_after_timeout_rate,latency_ms) VALUES(1,$1,$2,$3) ON CONFLICT(id) DO NOTHING",
  [
    Number(process.env.GATEWAY_TIMEOUT_RATE ?? 0.03),
    Number(process.env.GATEWAY_CHARGE_AFTER_TIMEOUT_RATE ?? 0.5),
    Number(process.env.GATEWAY_LATENCY_MS ?? 25),
  ],
);
const app = express();
app.use(express.json());
app.use(httpTracingMiddleware("mock-gateway"));
app.post("/charge", async (req, res) => {
  const { key, amount } = req.body ?? {};
  const requestedAmount = Number(amount);

  if (!key || !Number.isFinite(requestedAmount) || requestedAmount < 0) {
    return res.status(400).json({
      error: "key and non-negative amount required",
    });
  }

  const inserted = await pool.query(
    "INSERT INTO charges(key,amount,status) VALUES($1,$2,'PENDING') ON CONFLICT DO NOTHING RETURNING key",
    [key, requestedAmount],
  );

  if (!inserted.rowCount) {
    const existing = await pool.query(
      "SELECT status, amount FROM charges WHERE key=$1",
      [key],
    );

    if (!existing.rowCount) {
      return res.status(404).json({ error: "charge not found" });
    }

    const existingCharge = existing.rows[0];
    const status = existingCharge.status;

    const sameAmount =
      Number(existingCharge.amount).toFixed(2) === requestedAmount.toFixed(2);

    if (status !== "CANCELLED" && !sameAmount) {
      return res.status(409).json({
        status: "IDEMPOTENCY_CONFLICT",
        error: "Idempotency key reused with a different amount",
      });
    }

    return res.status(status === "PENDING" ? 202 : 200).json({ status });
  }

  // Keep the remainder of your existing /charge implementation here.
  const cfg = (await pool.query("SELECT * FROM gateway_config WHERE id=1"))
    .rows[0];
  const timeout = Math.random() < Number(cfg.timeout_rate);
  const shouldCharge =
    !timeout || Math.random() < Number(cfg.charge_after_timeout_rate);
  if (timeout) {
    // Persist the financial outcome before delaying the HTTP response. The caller may time out,
    // but the subsequent GET can still discover CHARGED; compensation can also refund it.
    const result = await withTransaction(pool, async (client) => {
      const row = await client.query(
        "SELECT * FROM charges WHERE key=$1 FOR UPDATE",
        [key],
      );
      if (!row.rowCount || row.rows[0].status === "CANCELLED")
        return "CANCELLED";
      if (shouldCharge) {
        await client.query(
          "UPDATE charges SET status='CHARGED',updated_at=now() WHERE key=$1",
          [key],
        );
        await client.query(
          "INSERT INTO ledger(key,entry_type,amount) VALUES($1,'CHARGE',$2)",
          [key, amount],
        );
        return "CHARGED";
      }
      await client.query(
        "DELETE FROM charges WHERE key=$1 AND status='PENDING'",
        [key],
      );
      return "NOT_FOUND";
    });
    await sleep(700);
    return res.json({ status: result });
  }
  await sleep(Number(cfg.latency_ms));
  const result = await withTransaction(pool, async (client) => {
    const row = await client.query(
      "SELECT * FROM charges WHERE key=$1 FOR UPDATE",
      [key],
    );
    if (!row.rowCount || row.rows[0].status === "CANCELLED") return "CANCELLED";
    if (row.rows[0].status === "CHARGED" || row.rows[0].status === "REFUNDED")
      return row.rows[0].status;
    await client.query(
      "UPDATE charges SET status='CHARGED',updated_at=now() WHERE key=$1",
      [key],
    );
    await client.query(
      "INSERT INTO ledger(key,entry_type,amount) VALUES($1,'CHARGE',$2)",
      [key, amount],
    );
    return "CHARGED";
  });
  return res.json({ status: result });
});
app.get("/charge/:key", async (req, res) => {
  const row = await pool.query("SELECT status FROM charges WHERE key=$1", [
    req.params.key,
  ]);
  const status = row.rows[0]?.status;
  return res.json({
    status: status === "PENDING" ? "NOT_FOUND" : (status ?? "NOT_FOUND"),
  });
});
app.post("/cancel-or-refund", async (req, res) => {
  const { key } = req.body ?? {};
  if (!key) return res.status(400).json({ error: "key required" });
  const status = await withTransaction(pool, async (client) => {
    const row = await client.query(
      "SELECT * FROM charges WHERE key=$1 FOR UPDATE",
      [key],
    );
    if (!row.rowCount) {
      await client.query(
        "INSERT INTO charges(key,amount,status) VALUES($1,0,'CANCELLED') ON CONFLICT DO NOTHING",
        [key],
      );
      return "CANCELLED";
    }
    if (row.rows[0].status === "CHARGED") {
      await client.query(
        "UPDATE charges SET status='REFUNDED',updated_at=now() WHERE key=$1",
        [key],
      );
      await client.query(
        "INSERT INTO ledger(key,entry_type,amount) VALUES($1,'REFUND',$2)",
        [key, row.rows[0].amount],
      );
      return "REFUNDED";
    }
    if (row.rows[0].status === "PENDING")
      await client.query(
        "UPDATE charges SET status='CANCELLED',updated_at=now() WHERE key=$1",
        [key],
      );
    return row.rows[0].status === "REFUNDED" ? "REFUNDED" : "CANCELLED";
  });
  return res.json({ status });
});
app.put("/config", async (req, res) => {
  const { timeoutRate, chargeAfterTimeoutRate, latencyMs } = req.body ?? {};
  if (
    [timeoutRate, chargeAfterTimeoutRate, latencyMs].some(
      (v) => v === undefined,
    ) ||
    timeoutRate < 0 ||
    timeoutRate > 1 ||
    chargeAfterTimeoutRate < 0 ||
    chargeAfterTimeoutRate > 1 ||
    latencyMs < 0
  )
    return res.status(400).json({ error: "invalid config" });
  await pool.query(
    "UPDATE gateway_config SET timeout_rate=$1,charge_after_timeout_rate=$2,latency_ms=$3 WHERE id=1",
    [timeoutRate, chargeAfterTimeoutRate, latencyMs],
  );
  res.json({ timeoutRate, chargeAfterTimeoutRate, latencyMs });
});
app.get("/ledger", async (_req, res) => {
  const r = await pool.query("SELECT * FROM ledger ORDER BY id");
  res.json(r.rows);
});
app.listen(Number(process.env.GATEWAY_PORT ?? 3100), () =>
  log.info("mock gateway listening on :3100"),
);
startMetrics(9105, "mock_gateway");
