import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";

const enabled = process.env.RUN_INTEGRATION === "1";
const baseUrl = process.env.ORDER_BASE_URL ?? "http://127.0.0.1:3001";

describe.skipIf(!enabled)("Order API integration", () => {
  it("rejects malformed UUIDs with HTTP 400", async () => {
    const response = await fetch(`${baseUrl}/orders/not-a-valid-uuid`);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Invalid order ID. A valid UUID is required.",
    });
  });

  it("returns HTTP 404 for a valid but nonexistent UUID", async () => {
    const orderId = randomUUID();
    const response = await fetch(`${baseUrl}/orders/${orderId}`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: "order not found",
    });
  });

  it("returns HTTP 200 for an existing order", async () => {
    const orderId = randomUUID();

    const checkout = await fetch(`${baseUrl}/checkout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderId,
        sku: "SKU-TEST",
        qty: 1,
        amount: 12.5,
        customerToken: "order-api-test",
      }),
    });

    expect([200, 202]).toContain(checkout.status);

    const checkoutBody = await checkout.json() as { orderId: string };
    expect(checkoutBody.orderId).toBe(orderId);

    const response = await fetch(`${baseUrl}/orders/${orderId}`);

    expect(response.status).toBe(200);

    const order = await response.json() as {
      order_id: string;
      status: string;
    };

    expect(order.order_id).toBe(orderId);
    expect(order.status).toBeTruthy();
  });

  it("keeps the service responsive after repeated invalid requests", async () => {
    for (let i = 0; i < 5; i++) {
      const response = await fetch(`${baseUrl}/orders/invalid-${i}`);
      expect(response.status).toBe(400);
    }

    const orderId = randomUUID();
    const response = await fetch(`${baseUrl}/orders/${orderId}`);

    expect(response.status).toBe(404);
  });
});
