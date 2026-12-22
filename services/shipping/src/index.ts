import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { poolFor, ensureBase, connectRabbit, consumeQueue, sendReply, startMetrics, startOutboxRelay, persistChoreoTransition, withTransaction, QUEUES, log } from '../../../packages/shared/src/index.js';
import type { SagaCommand, ChoreoEvent } from '../../../packages/shared/src/index.js';
const pool=poolFor('shipping_db');await ensureBase(pool);
await pool.query(`CREATE TABLE IF NOT EXISTS shipments(idempotency_key TEXT PRIMARY KEY,order_id UUID NOT NULL,status TEXT NOT NULL CHECK(status IN ('CREATED','CANCELLED')),created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
const {connection,channel}=await connectRabbit();startOutboxRelay(pool,channel,'shipping');startMetrics(9106,'shipping');
const failureRate=Number(process.env.SHIPPING_FAIL_RATE??0);
await consumeQueue(channel,QUEUES.shipping,async(command:SagaCommand)=>{
 let ok=false;
 if(command.command==='CREATE_SHIPMENT'){
  const existing=await pool.query('SELECT status FROM shipments WHERE idempotency_key=$1',[command.idempotencyKey]);
  if(existing.rowCount)ok=existing.rows[0].status==='CREATED';
  else if(Math.random()>=failureRate){
   const inserted=await pool.query("INSERT INTO shipments(idempotency_key,order_id,status) VALUES($1,$2,'CREATED') ON CONFLICT DO NOTHING RETURNING idempotency_key",[command.idempotencyKey,command.orderId]);
   if(inserted.rowCount)ok=true;else{const row=await pool.query('SELECT status FROM shipments WHERE idempotency_key=$1',[command.idempotencyKey]);ok=row.rows[0]?.status==='CREATED';}
  }
 } else if(command.command==='CANCEL_SHIPMENT'){
  const createKey=command.idempotencyKey.replace(':CANCEL_SHIPMENT',':CREATE_SHIPMENT');
  await withTransaction(pool,async client=>{
   const row=await client.query('SELECT * FROM shipments WHERE idempotency_key=$1 FOR UPDATE',[createKey]);
   if(!row.rowCount)await client.query("INSERT INTO shipments(idempotency_key,order_id,status) VALUES($1,$2,'CANCELLED') ON CONFLICT DO NOTHING",[createKey,command.orderId]);
   else if(row.rows[0].status==='CREATED')await client.query("UPDATE shipments SET status='CANCELLED' WHERE idempotency_key=$1",[createKey]);
  });ok=true;
 } else throw new Error(`unsupported shipping command ${command.command}`);
 await sendReply(channel,command,ok,ok?'OK':'SHIPMENT_FAILED');
});

function choreographyCommand(
  event: ChoreoEvent,
  command: SagaCommand["command"],
): SagaCommand {
  return {
    messageId: event.messageId,
    sagaId: event.orderId,
    orderId: event.orderId,
    step: 2,
    attempt: 1,
    compIndex: null,
    command,
    idempotencyKey: `${event.orderId}:${command}`,
    payload: event.payload,
  };
}

await consumeQueue(channel, QUEUES.choreoShipping, async (event: ChoreoEvent) => {
  if (event.type !== "INVENTORY_RESERVED") {
    throw new Error(`unsupported shipping choreography event: ${event.type}`);
  }

  const command = choreographyCommand(event, "CREATE_SHIPMENT");
  let ok = false;

  const existing = await pool.query(
    "SELECT status FROM shipments WHERE idempotency_key=$1",
    [command.idempotencyKey],
  );

  if (existing.rowCount) {
    ok = existing.rows[0].status === "CREATED";
  } else if (Math.random() >= failureRate) {
    const inserted = await pool.query(
      `INSERT INTO shipments(idempotency_key,order_id,status)
       VALUES($1,$2,'CREATED')
       ON CONFLICT DO NOTHING RETURNING idempotency_key`,
      [command.idempotencyKey, command.orderId],
    );

    if (inserted.rowCount) {
      ok = true;
    } else {
      const row = await pool.query(
        "SELECT status FROM shipments WHERE idempotency_key=$1",
        [command.idempotencyKey],
      );
      ok = row.rows[0]?.status === "CREATED";
    }
  }

  await persistChoreoTransition(
    pool,
    event.messageId,
    ok ? QUEUES.choreoOrder : QUEUES.choreoInventory,
    {
      eventId: randomUUID(),
      type: ok ? "SHIPPING_CREATED" : "SHIPPING_FAILED",
      orderId: event.orderId,
      payload: event.payload,
    },
  );
});

log.info('shipping service listening');
process.on('SIGTERM',async()=>{await connection.close();await pool.end();process.exit(0);});
