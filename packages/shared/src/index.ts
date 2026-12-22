import "dotenv/config";
import { Pool, PoolClient } from "pg";
import amqp, { ConfirmChannel, ConsumeMessage } from "amqplib";
import pino from "pino";
import express, { Express } from "express";
import { Registry, collectDefaultMetrics } from "prom-client";
import { randomUUID } from "node:crypto";
import { traceCarrier, withConsumerSpan } from "./telemetry.js";
export { currentTraceHeaders, httpTracingMiddleware } from "./telemetry.js";

export const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
export const QUEUES = {
  start: "saga.start",
  replies: "saga.replies",
  inventory: "cmd.inventory",
  payment: "cmd.payment",
  shipping: "cmd.shipping",
  order: "cmd.order",

  // Event queues used by the choreography implementation.
  choreoPayment: "choreo.payment",
  choreoInventory: "choreo.inventory",
  choreoShipping: "choreo.shipping",
  choreoOrder: "choreo.order",
} as const;

export type CommandType =
  | "RESERVE_STOCK"
  | "CHARGE_PAYMENT"
  | "CREATE_SHIPMENT"
  | "CONFIRM_ORDER"
  | "RELEASE_STOCK"
  | "REFUND_PAYMENT"
  | "CANCEL_SHIPMENT"
  | "CANCEL_ORDER";
export type SagaCommand = {
  messageId: string;
  sagaId: string;
  orderId: string;
  step: number;
  attempt: number;
  compIndex: number | null;
  command: CommandType;
  idempotencyKey: string;
  payload: { sku: string; qty: number; amount: number; customerToken: string };
};
export type SagaReply = {
  messageId: string;
  sagaId: string;
  orderId: string;
  step: number;
  attempt: number;
  compIndex: number | null;
  command: CommandType;
  idempotencyKey: string;
  ok: boolean;
  code?: string;
  detail?: string;
};

export type ChoreoEventType =
  | "CHECKOUT_STARTED"
  | "PAYMENT_SUCCEEDED"
  | "PAYMENT_FAILED"
  | "INVENTORY_RESERVED"
  | "INVENTORY_FAILED"
  | "SHIPPING_CREATED"
  | "SHIPPING_FAILED"
  | "STOCK_RELEASED"
  | "PAYMENT_REFUNDED";

export type ChoreoEvent = {
  messageId: string;
  eventId: string;
  type: ChoreoEventType;
  orderId: string;
  payload: SagaCommand["payload"];
};

export function poolFor(database: string) {
  return new Pool({
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DB_PORT ?? 5432),
    user: process.env.DB_USER ?? "saga",
    password: process.env.DB_PASSWORD ?? "saga_dev_password",
    database,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export async function ensureBase(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS outbox (
      id BIGSERIAL PRIMARY KEY, message_id UUID NOT NULL UNIQUE,
      queue TEXT NOT NULL, body JSONB NOT NULL, headers JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), published_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox(id) WHERE published_at IS NULL;
    CREATE TABLE IF NOT EXISTS inbox (
      message_id UUID PRIMARY KEY, processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS idempotency (
      key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response JSONB, status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}


export async function persistChoreoTransition(
  pool: Pool,
  incomingMessageId: string,
  queue: string,
  outgoing: Omit<ChoreoEvent, "messageId">,
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const seen = await client.query(
      `INSERT INTO inbox(message_id)
       VALUES($1) ON CONFLICT DO NOTHING
       RETURNING message_id`,
      [incomingMessageId],
    );

    if (!seen.rowCount) return false;

    await enqueueOutbox(client, queue, {
      ...outgoing,
      messageId: randomUUID(),
    });

    return true;
  });
}

export async function connectRabbit() {
  const connection = await amqp.connect(
    process.env.RABBIT_URL ?? "amqp://saga:saga_dev_password@127.0.0.1:5672",
  );
  const channel = await connection.createConfirmChannel();
  for (const q of Object.values(QUEUES)) {
    await channel.assertQueue(q, {
      durable: true,
      arguments: { "x-queue-type": "classic" },
    });
  }
  await channel.assertQueue("saga.dead", { durable: true });
  return { connection, channel };
}

export function publishConfirmed(
  channel: ConfirmChannel,
  queue: string,
  body: unknown,
  headers: Record<string, unknown> = {},
) {
  return new Promise<void>((resolve, reject) => {
    channel.sendToQueue(
      queue,
      Buffer.from(JSON.stringify(body)),
      {
        persistent: true,
        contentType: "application/json",
        messageId: (body as any)?.messageId,
        headers: { ...traceCarrier(), ...headers },
      },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

export async function enqueueOutbox(
  client: PoolClient,
  queue: string,
  body: unknown,
) {
  const messageId = (body as any)?.messageId ?? randomUUID();
  const value = { ...(body as any), messageId };
  await client.query(
    "INSERT INTO outbox(message_id, queue, body, headers) VALUES($1,$2,$3,$4) ON CONFLICT(message_id) DO NOTHING",
    [messageId, queue, value, traceCarrier()],
  );
}

// Publisher confirms plus a DB transaction make the relay at-least-once; a crash
// after publish but before commit can duplicate a message, which consumers dedupe.
export function startOutboxRelay(
  pool: Pool,
  channel: ConfirmChannel,
  label: string,
) {
  let active = false;
  let stopped = false;

  const tick = async () => {
    if (active || stopped) return;

    active = true;
    let client: PoolClient | undefined;

    try {
      client = await pool.connect();

      await client.query("BEGIN");

      const { rows } = await client.query(
        `SELECT id, queue, body, headers
         FROM outbox
         WHERE published_at IS NULL
         ORDER BY id
         FOR UPDATE SKIP LOCKED
         LIMIT 50`,
      );

      for (const row of rows) {
        await publishConfirmed(channel, row.queue, row.body, row.headers ?? {});

        await client.query("UPDATE outbox SET published_at=now() WHERE id=$1", [
          row.id,
        ]);
      }

      await client.query("COMMIT");

      if (rows.length) {
        log.info(
          { service: label, published: rows.length },
          "outbox batch published",
        );
      }
    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => undefined);
      }

      log.error(
        { service: label, err: error },
        "outbox relay failed; messages remain eligible for retry",
      );
    } finally {
      client?.release();
      active = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, 150);

  void tick();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function consumeQueue(
  channel: ConfirmChannel,
  queue: string,
  handler: (body: any, msg: ConsumeMessage) => Promise<void>,
) {
  await channel.assertQueue(queue, { durable: true });
  await channel.prefetch(25);
  await channel.consume(
    queue,
    async (msg) => {
      if (!msg) return;
      try {
        const body = JSON.parse(msg.content.toString());
        await withConsumerSpan(
          queue,
          msg.properties.headers ?? {},
          body,
          () => handler(body, msg),
        );
        channel.ack(msg);
      } catch (error) {
        log.error({ queue, err: error }, "message handler failed; requeueing");
        channel.nack(msg, false, true);
      }
    },
    { noAck: false },
  );
}

export async function sendReply(
  channel: ConfirmChannel,
  command: SagaCommand,
  ok: boolean,
  code = "OK",
  detail = "",
) {
  const reply: SagaReply = {
    messageId: randomUUID(),
    sagaId: command.sagaId,
    orderId: command.orderId,
    step: command.step,
    attempt: command.attempt,
    compIndex: command.compIndex,
    command: command.command,
    idempotencyKey: command.idempotencyKey,
    ok,
    code,
    detail,
  };
  await publishConfirmed(channel, QUEUES.replies, reply);
}

export function startMetrics(port: number, service: string) {
  const app: Express = express();
  const registry = new Registry();
  collectDefaultMetrics({
    register: registry,
    prefix: `${service.replace(/-/g, "_")}_`,
  });
  app.get("/health", (_req, res) => res.json({ status: "ok", service }));
  app.get("/metrics", async (_req, res) => {
    res.set("Content-Type", registry.contentType);
    res.end(await registry.metrics());
  });
  const server = app.listen(port, () =>
    log.info({ service, port }, "metrics/health server listening"),
  );
  return server;
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
