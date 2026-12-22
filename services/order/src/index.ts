import "dotenv/config";
import express from "express";
import { randomUUID } from "node:crypto";
import {
  httpTracingMiddleware,
  poolFor,
  ensureBase,
  connectRabbit,
  startOutboxRelay,
  enqueueOutbox,
  consumeQueue,
  sendReply,
  startMetrics,
  withTransaction,
  QUEUES,
  log,
} from "../../../packages/shared/src/index.js";
import type { SagaCommand, ChoreoEvent } from "../../../packages/shared/src/index.js";

const pool = poolFor("order_db");

await ensureBase(pool);

await pool.query(`CREATE TABLE IF NOT EXISTS orders(
  order_id UUID PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('PENDING','CONFIRMED','CANCELLED')),
  sku TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty > 0),
  amount NUMERIC(12,2) NOT NULL CHECK(amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);

const { connection, channel } = await connectRabbit();

startOutboxRelay(pool, channel, "order");
startMetrics(9101, "order");

// Process Saga commands for the Order service.
await consumeQueue(channel, QUEUES.order, async (command: SagaCommand) => {
  const ok = await withTransaction(pool, async (client) => {
    const isConfirmOrder = command.command === "CONFIRM_ORDER";
    const isCancelOrder = command.command === "CANCEL_ORDER";

    if (!isConfirmOrder && !isCancelOrder) {
      return false;
    }

    const target = isConfirmOrder ? "CONFIRMED" : "CANCELLED";

    // Deduplicate messages using the inbox table.
    const dedupe = await client.query(
      `INSERT INTO inbox(message_id)
       VALUES($1)
       ON CONFLICT DO NOTHING
       RETURNING message_id`,
      [command.messageId],
    );

    // A previously processed command must not execute again.
    if (!dedupe.rowCount) {
      const found = await client.query(
        "SELECT status FROM orders WHERE order_id=$1",
        [command.orderId],
      );

      return found.rows[0]?.status === target;
    }

    let result;

    if (isCancelOrder) {
      // Compensation can cancel both pending orders and orders whose
      // confirmation succeeded but whose reply was lost or delayed.
      result = await client.query(
        `UPDATE orders
         SET status='CANCELLED', updated_at=now()
         WHERE order_id=$1
         AND status IN ('PENDING','CONFIRMED')
         RETURNING order_id`,
        [command.orderId],
      );
    } else {
      // Normal confirmation is only valid for pending orders.
      result = await client.query(
        `UPDATE orders
         SET status='CONFIRMED', updated_at=now()
         WHERE order_id=$1
         AND status='PENDING'
         RETURNING order_id`,
        [command.orderId],
      );
    }

    if (result.rowCount) {
      return true;
    }

    // Handle already-reached target states idempotently.
    const existing = await client.query(
      "SELECT status FROM orders WHERE order_id=$1",
      [command.orderId],
    );

    return existing.rows[0]?.status === target;
  });

  await sendReply(channel, command, ok, ok ? "OK" : "ORDER_STATE_CONFLICT");
});

const app = express();

app.use(express.json());
app.use(httpTracingMiddleware("order"));

// Create an order and start its Saga.
app.post("/checkout", async (req, res) => {
  const {
    orderId = randomUUID(),
    sku,
    qty,
    amount,
    customerToken = "demo-token",
  } = req.body ?? {};

  if (
    !sku ||
    !Number.isInteger(qty) ||
    qty <= 0 ||
    !Number.isFinite(Number(amount)) ||
    Number(amount) < 0
  ) {
    return res.status(400).json({
      error: "sku, positive integer qty and non-negative amount are required",
    });
  }

  try {
    await withTransaction(pool, async (client) => {
      const inserted = await client.query(
        `INSERT INTO orders(
          order_id, status, sku, qty, amount
        )
        VALUES($1, 'PENDING', $2, $3, $4)
        ON CONFLICT(order_id) DO NOTHING
        RETURNING order_id`,
        [orderId, sku, qty, amount],
      );

      if (inserted.rowCount) {
        await enqueueOutbox(client, QUEUES.start, {
          messageId: randomUUID(),
          orderId,
          payload: {
            sku,
            qty,
            amount: Number(amount),
            customerToken,
          },
        });
      }
    });

    // Short HTTP wait for the resulting order state.
    // Saga correctness is based on persisted state, not this HTTP wait.
    const deadline = Date.now() + 1800;

    let order;

    do {
      const result = await pool.query(
        "SELECT * FROM orders WHERE order_id=$1",
        [orderId],
      );

      order = result.rows[0];

      if (!order) {
        return res.status(404).json({
          error: "order not found",
        });
      }

      if (order.status !== "PENDING") {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);

    return res.status(order.status === "PENDING" ? 202 : 200).json({
      orderId,
      status: order.status,
      poll: `/orders/${orderId}`,
    });
  } catch (error: any) {
    log.error({ err: error }, "checkout failed");

    return res.status(500).json({
      error: "checkout could not be accepted",
    });
  }
});


// Choreography participant: update order state from domain events.
await consumeQueue(channel, QUEUES.choreoOrder, async (event: ChoreoEvent) => {
  await withTransaction(pool, async (client) => {
    const seen = await client.query(
      `INSERT INTO inbox(message_id) VALUES($1)
       ON CONFLICT DO NOTHING RETURNING message_id`,
      [event.messageId],
    );

    if (!seen.rowCount) return;

    let target: "CONFIRMED" | "CANCELLED";

    if (event.type === "SHIPPING_CREATED") {
      target = "CONFIRMED";
    } else if (
      event.type === "PAYMENT_FAILED" ||
      event.type === "PAYMENT_REFUNDED"
    ) {
      target = "CANCELLED";
    } else {
      throw new Error(`unsupported order choreography event: ${event.type}`);
    }

    await client.query(
      `UPDATE orders
       SET status=$2, updated_at=now()
       WHERE order_id=$1 AND status='PENDING'`,
      [event.orderId, target],
    );
  });
});

// Separate endpoint keeps the original orchestrated checkout unchanged.
app.post("/checkout/choreography", async (req, res) => {
  const {
    orderId = randomUUID(),
    sku,
    qty,
    amount,
    customerToken = "demo-token",
  } = req.body ?? {};

  if (
    !sku ||
    !Number.isInteger(qty) ||
    qty <= 0 ||
    !Number.isFinite(Number(amount)) ||
    Number(amount) < 0
  ) {
    return res.status(400).json({
      error: "sku, positive integer qty and non-negative amount are required",
    });
  }

  try {
    await withTransaction(pool, async (client) => {
      const inserted = await client.query(
        `INSERT INTO orders(order_id,status,sku,qty,amount)
         VALUES($1,'PENDING',$2,$3,$4)
         ON CONFLICT(order_id) DO NOTHING
         RETURNING order_id`,
        [orderId, sku, qty, amount],
      );

      if (inserted.rowCount) {
        await enqueueOutbox(client, QUEUES.choreoPayment, {
          messageId: randomUUID(),
          eventId: randomUUID(),
          type: "CHECKOUT_STARTED",
          orderId,
          payload: {
            sku,
            qty,
            amount: Number(amount),
            customerToken,
          },
        });
      }
    });

    const deadline = Date.now() + 1800;
    let order;

    do {
      const result = await pool.query(
        "SELECT * FROM orders WHERE order_id=$1",
        [orderId],
      );
      order = result.rows[0];

      if (!order) return res.status(404).json({ error: "order not found" });
      if (order.status !== "PENDING") break;

      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);

    return res.status(order.status === "PENDING" ? 202 : 200).json({
      orderId,
      status: order.status,
      mode: "choreography",
      poll: `/orders/${orderId}`,
    });
  } catch (error: any) {
    log.error({ err: error, orderId }, "choreography checkout failed");
    return res.status(500).json({ error: "checkout could not be accepted" });
  }
});

// Retrieve an order by UUID.
app.get("/orders/:id", async (req, res) => {
  const orderId = req.params.id;

  const uuidRegex = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

  if (!uuidRegex.test(orderId)) {
    return res.status(400).json({
      error: "Invalid order ID. A valid UUID is required.",
    });
  }

  try {
    const result = await pool.query("SELECT * FROM orders WHERE order_id=$1", [
      orderId,
    ]);

    if (!result.rowCount) {
      return res.status(404).json({
        error: "order not found",
      });
    }

    return res.json(result.rows[0]);
  } catch (error: any) {
    log.error({ err: error, orderId }, "order lookup failed");

    return res.status(500).json({
      error: "Failed to retrieve order",
    });
  }
});

app.listen(Number(process.env.ORDER_PORT ?? 3001), () =>
  log.info("order API listening on :3001"),
);

process.on("SIGTERM", async () => {
  await connection.close();
  await pool.end();
  process.exit(0);
});
