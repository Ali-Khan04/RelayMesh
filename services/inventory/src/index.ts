import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { poolFor, ensureBase, connectRabbit, consumeQueue, sendReply, startMetrics, startOutboxRelay, persistChoreoTransition, withTransaction, QUEUES, log } from '../../../packages/shared/src/index.js';
import type { SagaCommand, ChoreoEvent } from '../../../packages/shared/src/index.js';
const pool = poolFor('inventory_db'); await ensureBase(pool);
await pool.query(`CREATE TABLE IF NOT EXISTS stock(sku TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available>=0));
CREATE TABLE IF NOT EXISTS reservations(idempotency_key TEXT PRIMARY KEY, order_id UUID NOT NULL, sku TEXT NOT NULL, qty INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('RESERVED','RELEASED')), created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
await pool.query(`INSERT INTO stock(sku,available) VALUES('SKU-001',100000) ON CONFLICT(sku) DO NOTHING`);
for (let i=2;i<=100;i++) await pool.query('INSERT INTO stock(sku,available) VALUES($1,10000) ON CONFLICT(sku) DO NOTHING', [`SKU-${String(i).padStart(3,'0')}`]);
const { connection, channel } = await connectRabbit(); startOutboxRelay(pool, channel, 'inventory'); startMetrics(9103,'inventory');

async function reserve(command: SagaCommand) {
  return withTransaction(pool, async client => {
    const existing = await client.query('SELECT status FROM reservations WHERE idempotency_key=$1 FOR UPDATE', [command.idempotencyKey]);
    if (existing.rowCount) return existing.rows[0].status === 'RESERVED';
    const changed = await client.query('UPDATE stock SET available=available-$2 WHERE sku=$1 AND available >= $2 RETURNING sku', [command.payload.sku, command.payload.qty]);
    if (!changed.rowCount) return false;
    await client.query('INSERT INTO reservations(idempotency_key,order_id,sku,qty,status) VALUES($1,$2,$3,$4,\'RESERVED\')', [command.idempotencyKey, command.orderId, command.payload.sku, command.payload.qty]);
    return true;
  }).catch(async error => {
    if (error?.code === '23505') {
      const result = await pool.query('SELECT status FROM reservations WHERE idempotency_key=$1', [command.idempotencyKey]);
      return result.rows[0]?.status === 'RESERVED';
    }
    throw error;
  });
}
async function release(command: SagaCommand) {
  await withTransaction(pool, async client => {
    const row = await client.query('SELECT * FROM reservations WHERE idempotency_key=$1 FOR UPDATE', [command.idempotencyKey.replace(':RELEASE_STOCK', ':RESERVE_STOCK')]);
    const reserveKey = command.idempotencyKey.replace(':RELEASE_STOCK', ':RESERVE_STOCK');
    if (!row.rowCount) {
      await client.query('INSERT INTO reservations(idempotency_key,order_id,sku,qty,status) VALUES($1,$2,$3,$4,\'RELEASED\') ON CONFLICT DO NOTHING', [reserveKey, command.orderId, command.payload.sku, command.payload.qty]);
      return;
    }
    if (row.rows[0].status === 'RESERVED') {
      await client.query("UPDATE reservations SET status='RELEASED' WHERE idempotency_key=$1", [reserveKey]);
      await client.query('UPDATE stock SET available=available+$2 WHERE sku=$1', [row.rows[0].sku, row.rows[0].qty]);
    }
  });
}
await consumeQueue(channel, QUEUES.inventory, async (command: SagaCommand) => {
  let ok = false;
  if (command.command === 'RESERVE_STOCK') ok = await reserve(command);
  else if (command.command === 'RELEASE_STOCK') { await release(command); ok = true; }
  else throw new Error(`unsupported inventory command ${command.command}`);
  await sendReply(channel, command, ok, ok ? 'OK' : 'OUT_OF_STOCK');
});

function choreographyCommand(
  event: ChoreoEvent,
  command: SagaCommand["command"],
): SagaCommand {
  return {
    messageId: event.messageId,
    sagaId: event.orderId,
    orderId: event.orderId,
    step: 1,
    attempt: 1,
    compIndex: null,
    command,
    idempotencyKey: `${event.orderId}:${command}`,
    payload: event.payload,
  };
}

await consumeQueue(channel, QUEUES.choreoInventory, async (event: ChoreoEvent) => {
  if (event.type === "PAYMENT_SUCCEEDED") {
    const ok = await reserve(
      choreographyCommand(event, "RESERVE_STOCK"),
    );

    await persistChoreoTransition(
      pool,
      event.messageId,
      ok ? QUEUES.choreoShipping : QUEUES.choreoPayment,
      {
        eventId: randomUUID(),
        type: ok ? "INVENTORY_RESERVED" : "INVENTORY_FAILED",
        orderId: event.orderId,
        payload: event.payload,
      },
    );
    return;
  }

  if (event.type === "SHIPPING_FAILED") {
    await release(choreographyCommand(event, "RELEASE_STOCK"));

    await persistChoreoTransition(
      pool,
      event.messageId,
      QUEUES.choreoPayment,
      {
        eventId: randomUUID(),
        type: "STOCK_RELEASED",
        orderId: event.orderId,
        payload: event.payload,
      },
    );
    return;
  }

  throw new Error(`unsupported inventory choreography event: ${event.type}`);
});

log.info('inventory service listening');
process.on('SIGTERM', async()=>{await connection.close();await pool.end();process.exit(0);});
