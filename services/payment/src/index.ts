import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  currentTraceHeaders,
  poolFor,
  ensureBase,
  connectRabbit,
  consumeQueue,
  sendReply,
  startMetrics,
  startOutboxRelay,
  persistChoreoTransition,
  QUEUES,
  log,
  sleep,
} from "../../../packages/shared/src/index.js";
import type { SagaCommand, ChoreoEvent } from "../../../packages/shared/src/index.js";
const pool = poolFor("payment_db");
await ensureBase(pool);
await pool.query(
  `CREATE TABLE IF NOT EXISTS payments(idempotency_key TEXT PRIMARY KEY,order_id UUID NOT NULL,amount NUMERIC(12,2) NOT NULL,status TEXT NOT NULL,gateway_status TEXT,updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
);
const { connection, channel } = await connectRabbit();
startOutboxRelay(pool, channel, "payment");
startMetrics(9104, "payment");
const gateway = process.env.GATEWAY_URL ?? "http://127.0.0.1:3100";
log.info(
  {
    crashInjectionEnabled:
      process.env.PAYMENT_CRASH_AFTER_GATEWAY_SUCCESS === "1",
    nodeEnv: process.env.NODE_ENV ?? "unset",
  },
  "payment fault injection configuration",
);
async function gatewayGet(key: string) {
  const r = await fetch(`${gateway}/charge/${encodeURIComponent(key)}`, {
    headers: currentTraceHeaders(),
    signal: AbortSignal.timeout(180),
  });
  return ((await r.json()) as any).status as string;
}
async function charge(command: SagaCommand) {
  const key = command.idempotencyKey;
  const existing = await pool.query(
    "SELECT status FROM payments WHERE idempotency_key=$1",
    [key],
  );
  if (existing.rowCount && existing.rows[0].status === "CHARGED") return true;
  let result = "UNKNOWN";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${gateway}/charge`, {
        method: "POST",
        headers: { "content-type": "application/json", ...currentTraceHeaders() },
        body: JSON.stringify({
          key,
          amount: command.payload.amount,
        }),
        signal: AbortSignal.timeout(250),
      });

      const data = (await response.json()) as any;

      result = data.status ?? "UNKNOWN";

      if (response.status === 409) {
        result = "IDEMPOTENCY_CONFLICT";
        break;
      }
    } catch {
      result = "UNKNOWN";
    }
    if (result === "CHARGED" || result === "REFUNDED") break;
    if (result === "CANCELLED") break;
    try {
      result = await gatewayGet(key);
    } catch {
      result = "UNKNOWN";
    }
    if (result === "CHARGED" || result === "REFUNDED" || result === "CANCELLED")
      break;
    if (result === "NOT_FOUND") await sleep(60);
  }
  const ok = result === "CHARGED" || result === "REFUNDED";
  log.info(
    {
      key,
      result,
      crashInjectionEnabled:
        process.env.PAYMENT_CRASH_AFTER_GATEWAY_SUCCESS === "1",
      nodeEnv: process.env.NODE_ENV ?? "unset",
    },
    "payment charge result resolved",
  );
  // Controlled fault injection: simulate a process crash after
  // the gateway charges successfully but before payment persistence.
  if (
    result === "CHARGED" &&
    process.env.PAYMENT_CRASH_AFTER_GATEWAY_SUCCESS === "1" &&
    process.env.NODE_ENV !== "production"
  ) {
    log.fatal(
      { key },
      "FAULT INJECTION: crashing after gateway charge before payment persistence",
    );

    process.exit(86);
  }
  await pool.query(
    `INSERT INTO payments(idempotency_key,order_id,amount,status,gateway_status) VALUES($1,$2,$3,$4,$5)
 ON CONFLICT(idempotency_key) DO UPDATE SET status=EXCLUDED.status,gateway_status=EXCLUDED.gateway_status,updated_at=now()`,
    [
      key,
      command.orderId,
      command.payload.amount,
      ok ? "CHARGED" : "FAILED_UNKNOWN",
      result,
    ],
  );
  return ok;
}
async function refund(command: SagaCommand) {
  // The compensation key maps back to the original charge key; the gateway tombstone
  // prevents a delayed/in-flight charge from landing after compensation.
  const chargeKey = command.idempotencyKey.replace(
    ":REFUND_PAYMENT",
    ":CHARGE_PAYMENT",
  );
  const response = await fetch(`${gateway}/cancel-or-refund`, {
    method: "POST",
    headers: { "content-type": "application/json", ...currentTraceHeaders() },
    body: JSON.stringify({ key: chargeKey }),
    signal: AbortSignal.timeout(1000),
  });
  const data = (await response.json()) as any;
  await pool.query(
    `INSERT INTO payments(idempotency_key,order_id,amount,status,gateway_status) VALUES($1,$2,$3,'REFUNDED',$4)
 ON CONFLICT(idempotency_key) DO UPDATE SET status='REFUNDED',gateway_status=EXCLUDED.gateway_status,updated_at=now()`,
    [chargeKey, command.orderId, command.payload.amount, data.status],
  );
  return ["REFUNDED", "CANCELLED"].includes(data.status);
}
await consumeQueue(channel, QUEUES.payment, async (command: SagaCommand) => {
  let ok = false;
  if (command.command === "CHARGE_PAYMENT") ok = await charge(command);
  else if (command.command === "REFUND_PAYMENT") ok = await refund(command);
  else throw new Error(`unsupported payment command ${command.command}`);
  await sendReply(channel, command, ok, ok ? "OK" : "FAILED_UNKNOWN");
});

function choreographyCommand(
  event: ChoreoEvent,
  command: SagaCommand["command"],
): SagaCommand {
  return {
    messageId: event.messageId,
    sagaId: event.orderId,
    orderId: event.orderId,
    step: 0,
    attempt: 1,
    compIndex: null,
    command,
    idempotencyKey: `${event.orderId}:${command}`,
    payload: event.payload,
  };
}

await consumeQueue(channel, QUEUES.choreoPayment, async (event: ChoreoEvent) => {
  if (event.type === "CHECKOUT_STARTED") {
    const command = choreographyCommand(event, "CHARGE_PAYMENT");
    const ok = await charge(command);

    if (!ok) {
      const compensated = await refund(
        choreographyCommand(event, "REFUND_PAYMENT"),
      );
      if (!compensated) {
        throw new Error("payment failure could not be safely cancelled/refunded");
      }
    }

    await persistChoreoTransition(
      pool,
      event.messageId,
      ok ? QUEUES.choreoInventory : QUEUES.choreoOrder,
      {
        eventId: randomUUID(),
        type: ok ? "PAYMENT_SUCCEEDED" : "PAYMENT_FAILED",
        orderId: event.orderId,
        payload: event.payload,
      },
    );
    return;
  }

  if (event.type === "INVENTORY_FAILED" || event.type === "STOCK_RELEASED") {
    const refunded = await refund(
      choreographyCommand(event, "REFUND_PAYMENT"),
    );

    if (!refunded) throw new Error("payment refund/cancellation failed");

    await persistChoreoTransition(
      pool,
      event.messageId,
      QUEUES.choreoOrder,
      {
        eventId: randomUUID(),
        type: "PAYMENT_REFUNDED",
        orderId: event.orderId,
        payload: event.payload,
      },
    );
    return;
  }

  throw new Error(`unsupported payment choreography event: ${event.type}`);
});

log.info("payment service listening");
process.on("SIGTERM", async () => {
  await connection.close();
  await pool.end();
  process.exit(0);
});
