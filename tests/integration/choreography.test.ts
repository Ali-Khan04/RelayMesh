import amqp from "amqplib";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { poolFor } from "../../packages/shared/src/index.js";

const enabled = process.env.RUN_INTEGRATION === "1";
const baseUrl = process.env.ORDER_BASE_URL ?? "http://127.0.0.1:3001";

describe.skipIf(!enabled)("Choreography correctness integration", () => {
  const orderDb = poolFor("order_db");
  const paymentDb = poolFor("payment_db");
  const gatewayDb = poolFor("gateway_db");
  const inventoryDb = poolFor("inventory_db");
  const shippingDb = poolFor("shipping_db");

  const servicePools = [orderDb, paymentDb, inventoryDb, shippingDb];
  const allPools = [...servicePools, gatewayDb];

  const records: Array<{ orderId: string; sku: string }> = [];

  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  async function count(
    pool: Pool,
    sql: string,
    params: unknown[] = [],
  ): Promise<number> {
    const result = await pool.query(sql, params);
    return Number(result.rows[0]?.count ?? 0);
  }

  async function createScenario(available: number) {
    const orderId = randomUUID();
    const sku = `TEST-${orderId}`;

    records.push({ orderId, sku });

    await inventoryDb.query(
      "INSERT INTO stock(sku, available) VALUES($1, $2)",
      [sku, available],
    );

    return { orderId, sku };
  }

  async function checkout(orderId: string, sku: string): Promise<string> {
    const response = await fetch(`${baseUrl}/checkout/choreography`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderId,
        sku,
        qty: 1,
        amount: 12.5,
        customerToken: `test-${orderId}`,
      }),
    });

    const body = await response.json() as {
      orderId?: string;
      status?: string;
      error?: string;
    };

    if (!response.ok || body.orderId !== orderId) {
      throw new Error(body.error ?? `Checkout failed: HTTP ${response.status}`);
    }

    let status = body.status ?? "PENDING";
    const deadline = Date.now() + 30_000;

    while (!["CONFIRMED", "CANCELLED"].includes(status)) {
      if (Date.now() >= deadline) {
        throw new Error(`Order ${orderId} did not reach a terminal state`);
      }

      await sleep(150);

      const poll = await fetch(`${baseUrl}/orders/${orderId}`);
      if (!poll.ok) {
        throw new Error(`Order polling failed: HTTP ${poll.status}`);
      }

      const result = await poll.json() as { status: string };
      status = result.status;
    }

    return status;
  }

  async function expectLedger(
    orderId: string,
    charges: number,
    refunds: number,
  ) {
    const key = `${orderId}:CHARGE_PAYMENT`;

    expect(await count(
      gatewayDb,
      "SELECT COUNT(*)::int AS count FROM ledger WHERE key=$1 AND entry_type='CHARGE'",
      [key],
    )).toBe(charges);

    expect(await count(
      gatewayDb,
      "SELECT COUNT(*)::int AS count FROM ledger WHERE key=$1 AND entry_type='REFUND'",
      [key],
    )).toBe(refunds);
  }

  async function expectPayment(orderId: string, status: string) {
    const result = await paymentDb.query(
      "SELECT status FROM payments WHERE idempotency_key=$1",
      [`${orderId}:CHARGE_PAYMENT`],
    );

    expect(result.rows[0]?.status).toBe(status);
  }

  async function expectEvent(
    pool: Pool,
    orderId: string,
    type: string,
    expected: number,
  ) {
    expect(await count(
      pool,
      `SELECT COUNT(*)::int AS count
       FROM outbox
       WHERE body->>'orderId'=$1 AND body->>'type'=$2`,
      [orderId, type],
    )).toBe(expected);
  }

  async function waitForChoreographyQueues(channel: any) {
    const queues = [
      "choreo.payment",
      "choreo.inventory",
      "choreo.shipping",
      "choreo.order",
    ];

    const deadline = Date.now() + 15_000;
    let consecutiveEmptyChecks = 0;

    while (Date.now() < deadline) {
      const counts = await Promise.all(
        queues.map(async (queue) =>
          (await channel.checkQueue(queue)).messageCount
        ),
      );

      if (counts.every((value) => value === 0)) {
        consecutiveEmptyChecks++;
        if (consecutiveEmptyChecks >= 4) {
          await sleep(300);
          return;
        }
      } else {
        consecutiveEmptyChecks = 0;
      }

      await sleep(150);
    }

    throw new Error("Choreography queues did not drain");
  }

  it("confirms checkout exactly once, including 50 duplicate event deliveries", async () => {
    const { orderId, sku } = await createScenario(3);

    expect(await checkout(orderId, sku)).toBe("CONFIRMED");

    await expectPayment(orderId, "CHARGED");
    await expectLedger(orderId, 1, 0);

    expect(await count(
      inventoryDb,
      "SELECT COUNT(*)::int AS count FROM reservations WHERE order_id=$1 AND status='RESERVED'",
      [orderId],
    )).toBe(1);

    expect(await count(
      shippingDb,
      "SELECT COUNT(*)::int AS count FROM shipments WHERE order_id=$1 AND status='CREATED'",
      [orderId],
    )).toBe(1);

    const stock = await inventoryDb.query(
      "SELECT available FROM stock WHERE sku=$1",
      [sku],
    );
    expect(stock.rows[0].available).toBe(2);

    await expectEvent(paymentDb, orderId, "PAYMENT_SUCCEEDED", 1);
    await expectEvent(inventoryDb, orderId, "INVENTORY_RESERVED", 1);
    await expectEvent(shippingDb, orderId, "SHIPPING_CREATED", 1);

    // Retrieve the original CHECKOUT_STARTED event from the order outbox.
    const original = await orderDb.query(
      `SELECT body FROM outbox
       WHERE queue='choreo.payment'
         AND body->>'orderId'=$1
         AND body->>'type'='CHECKOUT_STARTED'
       ORDER BY id LIMIT 1`,
      [orderId],
    );

    expect(original.rowCount).toBe(1);
    const event = original.rows[0].body;

    const connection = await amqp.connect(
      process.env.RABBIT_URL ??
        "amqp://saga:saga_dev_password@127.0.0.1:5672",
    );

    try {
      const channel = await connection.createConfirmChannel();

      for (let i = 0; i < 50; i++) {
        channel.sendToQueue(
          "choreo.payment",
          Buffer.from(JSON.stringify(event)),
          { persistent: true, contentType: "application/json" },
        );
      }

      await channel.waitForConfirms();
      await waitForChoreographyQueues(channel);

      await channel.close();
    } finally {
      await connection.close();
    }

    // Replays must not create additional business events or financial entries.
    await expectLedger(orderId, 1, 0);
    await expectEvent(paymentDb, orderId, "PAYMENT_SUCCEEDED", 1);
    await expectEvent(inventoryDb, orderId, "INVENTORY_RESERVED", 1);
    await expectEvent(shippingDb, orderId, "SHIPPING_CREATED", 1);

    expect(await count(
      paymentDb,
      "SELECT COUNT(*)::int AS count FROM inbox WHERE message_id=$1",
      [event.messageId],
    )).toBe(1);
  }, 45_000);

  it("releases reserved stock and refunds payment when shipping fails", async () => {
    const { orderId, sku } = await createScenario(4);

    // Force the shipping participant down its failure path for this order.
    await shippingDb.query(
      `INSERT INTO shipments(idempotency_key, order_id, status)
       VALUES($1, $2, 'CANCELLED')`,
      [`${orderId}:CREATE_SHIPMENT`, orderId],
    );

    expect(await checkout(orderId, sku)).toBe("CANCELLED");

    await expectPayment(orderId, "REFUNDED");
    await expectLedger(orderId, 1, 1);

    const reservation = await inventoryDb.query(
      "SELECT status FROM reservations WHERE idempotency_key=$1",
      [`${orderId}:RESERVE_STOCK`],
    );
    expect(reservation.rows[0]?.status).toBe("RELEASED");

    const stock = await inventoryDb.query(
      "SELECT available FROM stock WHERE sku=$1",
      [sku],
    );
    expect(stock.rows[0].available).toBe(4);

    const shipment = await shippingDb.query(
      "SELECT status FROM shipments WHERE idempotency_key=$1",
      [`${orderId}:CREATE_SHIPMENT`],
    );
    expect(shipment.rows[0]?.status).toBe("CANCELLED");
  }, 45_000);

  it("refunds payment when inventory cannot reserve stock", async () => {
    const { orderId, sku } = await createScenario(0);

    expect(await checkout(orderId, sku)).toBe("CANCELLED");

    await expectPayment(orderId, "REFUNDED");
    await expectLedger(orderId, 1, 1);

    expect(await count(
      inventoryDb,
      "SELECT COUNT(*)::int AS count FROM reservations WHERE order_id=$1",
      [orderId],
    )).toBe(0);

    const stock = await inventoryDb.query(
      "SELECT available FROM stock WHERE sku=$1",
      [sku],
    );
    expect(stock.rows[0].available).toBe(0);

    expect(await count(
      shippingDb,
      "SELECT COUNT(*)::int AS count FROM shipments WHERE order_id=$1 AND status='CREATED'",
      [orderId],
    )).toBe(0);
  }, 45_000);

  afterAll(async () => {
    try {
      for (const { orderId, sku } of records) {
        const messageIds = new Set<string>();

        for (const pool of servicePools) {
          const result = await pool.query(
            `SELECT body->>'messageId' AS message_id
             FROM outbox WHERE body->>'orderId'=$1`,
            [orderId],
          );

          for (const row of result.rows) {
            if (row.message_id) messageIds.add(row.message_id);
          }
        }

        if (messageIds.size) {
          for (const pool of servicePools) {
            await pool.query(
              "DELETE FROM inbox WHERE message_id = ANY($1::uuid[])",
              [[...messageIds]],
            );
          }
        }

        for (const pool of servicePools) {
          await pool.query(
            "DELETE FROM outbox WHERE body->>'orderId'=$1",
            [orderId],
          );
        }

        await shippingDb.query(
          "DELETE FROM shipments WHERE order_id=$1",
          [orderId],
        );
        await inventoryDb.query(
          "DELETE FROM reservations WHERE order_id=$1",
          [orderId],
        );
        await inventoryDb.query(
          "DELETE FROM stock WHERE sku=$1",
          [sku],
        );
        await gatewayDb.query(
          "DELETE FROM ledger WHERE key=$1",
          [`${orderId}:CHARGE_PAYMENT`],
        );
        await gatewayDb.query(
          "DELETE FROM charges WHERE key=$1",
          [`${orderId}:CHARGE_PAYMENT`],
        );
        await paymentDb.query(
          "DELETE FROM payments WHERE order_id=$1",
          [orderId],
        );
        await orderDb.query(
          "DELETE FROM orders WHERE order_id=$1",
          [orderId],
        );
      }
    } finally {
      await Promise.all(allPools.map((pool) => pool.end()));
    }
  });
});
