import { randomUUID } from "node:crypto";
import { describe, it, expect, afterAll } from "vitest";
import { poolFor } from "../../packages/shared/src/index.js";

const enabled = process.env.RUN_INTEGRATION === "1";
const baseUrl = process.env.ORDER_BASE_URL ?? "http://127.0.0.1:3001";

describe.skipIf(!enabled)("Inventory semantic-lock integration", () => {
  const pool = poolFor("inventory_db");

  afterAll(async () => {
    await pool.end();
  });

  it("prevents two concurrent Sagas from reserving the final unit", async () => {
    const sku = `SKU-SEMANTIC-${randomUUID()}`;
    const orderIds = [randomUUID(), randomUUID()];

    await pool.query(
      "INSERT INTO stock(sku, available) VALUES($1, 1)",
      [sku],
    );

    const responses = await Promise.all(
      orderIds.map((orderId) =>
        fetch(`${baseUrl}/checkout`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            orderId,
            sku,
            qty: 1,
            amount: 12.5,
            customerToken: `semantic-lock-${orderId}`,
          }),
        }),
      ),
    );

    for (const response of responses) {
      expect([200, 202]).toContain(response.status);
    }

    const deadline = Date.now() + 30000;
    let statuses: string[] = [];

    while (Date.now() < deadline) {
      statuses = await Promise.all(
        orderIds.map(async (orderId) => {
          const response = await fetch(`${baseUrl}/orders/${orderId}`);

          if (!response.ok) return "MISSING";

          const body = await response.json() as { status: string };
          return body.status;
        }),
      );

      if (statuses.every((status) =>
        ["CONFIRMED", "CANCELLED"].includes(status)
      )) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    expect([...statuses].sort()).toEqual(["CANCELLED", "CONFIRMED"]);

    const stock = await pool.query(
      "SELECT available FROM stock WHERE sku=$1",
      [sku],
    );

    const reservations = await pool.query(
      `SELECT status, COUNT(*)::int AS count
       FROM reservations
       WHERE sku=$1
       GROUP BY status`,
      [sku],
    );

    expect(stock.rows[0].available).toBe(0);

    const reservedCount = reservations.rows
      .filter((row) => row.status === "RESERVED")
      .reduce((sum, row) => sum + row.count, 0);

    expect(reservedCount).toBe(1);

    // Remove this test's temporary inventory data after successful verification.
    await pool.query("DELETE FROM reservations WHERE sku=$1", [sku]);
    await pool.query("DELETE FROM stock WHERE sku=$1", [sku]);
  }, 45000);
});
