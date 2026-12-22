import { randomUUID } from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const orderId = randomUUID();

const db = new Pool({
  host: "127.0.0.1",
  port: 5433,
  user: "saga",
  password: "saga_dev_password",
  database: "shipping_db",
});

try {
  await db.query(
    `INSERT INTO shipments(idempotency_key, order_id, status)
     VALUES($1, $2, 'CANCELLED')`,
    [`${orderId}:CREATE_SHIPMENT`, orderId],
  );

  console.log("Failure scenario:", orderId);

  const response = await fetch("http://127.0.0.1:3001/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      orderId,
      sku: "SKU-001",
      qty: 1,
      amount: 12.5,
      customerToken: "otel-failure-demo",
    }),
  });

  console.log("Checkout:", await response.text());

  let status = "PENDING";
  const deadline = Date.now() + 30000;

  while (Date.now() < deadline && status === "PENDING") {
    await new Promise(r => setTimeout(r, 300));
    const poll = await fetch(`http://127.0.0.1:3001/orders/${orderId}`);
    if (poll.ok) status = (await poll.json()).status;
  }

  console.log("Final order status:", status);

  await new Promise(r => setTimeout(r, 1500));

  const result = await fetch(
    "http://127.0.0.1:16686/api/traces?service=order&limit=20"
  ).then(r => r.json());

  const trace = result.data?.find(t =>
    t.spans.some(s =>
      s.tags.some(tag =>
        tag.key === "saga.order_id" && tag.value === orderId
      )
    )
  );

  if (trace) {
    console.log("TRACE ID:", trace.traceID);
    console.log("SERVICES:", [...new Set(
      Object.values(trace.processes).map(p => p.serviceName)
    )]);
    console.log("SPANS:", trace.spans.length);
  } else {
    console.log("Trace not found yet. Order ID:", orderId);
  }
} finally {
  await db.end();
}
