import "dotenv/config";
import { randomUUID } from "node:crypto";
import {
  poolFor,
  ensureBase,
  connectRabbit,
  startOutboxRelay,
  enqueueOutbox,
  consumeQueue,
  startMetrics,
  withTransaction,
  QUEUES,
  log,
} from "../../../packages/shared/src/index.js";
import type {
  SagaCommand,
  SagaReply,
  CommandType,
} from "../../../packages/shared/src/index.js";
import {
  MAIN_STEPS,
  compensationPlanFor,
} from "../../../packages/core/src/decide.js";

const pool = poolFor("orchestrator_db");
await ensureBase(pool);
await pool.query(`CREATE TABLE IF NOT EXISTS sagas(
  saga_id UUID PRIMARY KEY, order_id UUID NOT NULL UNIQUE, payload JSONB NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('RUNNING','COMPENSATING','COMPLETED','CANCELLED','NEEDS_MANUAL')),
  step INTEGER NOT NULL DEFAULT 0, step_attempt INTEGER NOT NULL DEFAULT 1,
  compensation_plan JSONB NOT NULL DEFAULT '[]'::jsonb, compensation_index INTEGER NOT NULL DEFAULT 0,
  last_command_at TIMESTAMPTZ NOT NULL DEFAULT now(), version BIGINT NOT NULL DEFAULT 1,
  owner TEXT, lease_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS saga_log(
  id BIGSERIAL PRIMARY KEY, saga_id UUID NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(saga_id,seq)
);`);
const { connection, channel } = await connectRabbit();
startOutboxRelay(pool, channel, "orchestrator");
startMetrics(9102, "orchestrator");

const queueFor = (type: CommandType) => {
  if (["RESERVE_STOCK", "RELEASE_STOCK"].includes(type))
    return QUEUES.inventory;
  if (["CHARGE_PAYMENT", "REFUND_PAYMENT"].includes(type))
    return QUEUES.payment;
  if (["CREATE_SHIPMENT", "CANCEL_SHIPMENT"].includes(type))
    return QUEUES.shipping;
  return QUEUES.order;
};
async function logEvent(
  client: any,
  sagaId: string,
  type: string,
  data: unknown,
) {
  const result = await client.query(
    "SELECT COALESCE(MAX(seq),0)+1 AS seq FROM saga_log WHERE saga_id=$1",
    [sagaId],
  );
  await client.query(
    "INSERT INTO saga_log(saga_id,seq,type,data) VALUES($1,$2,$3,$4)",
    [sagaId, result.rows[0].seq, type, data],
  );
}
async function emit(
  client: any,
  saga: any,
  command: CommandType,
  attempt: number,
  compIndex: number | null,
) {
  const key =
    compIndex === null
      ? `${saga.saga_id}:${command}`
      : `${saga.saga_id}:${command}`;
  const message: SagaCommand = {
    messageId: randomUUID(),
    sagaId: saga.saga_id,
    orderId: saga.order_id,
    step: Number(saga.step),
    attempt,
    compIndex,
    command,
    idempotencyKey: key,
    payload: saga.payload,
  };
  await enqueueOutbox(client, queueFor(command), message);
  await logEvent(client, saga.saga_id, "COMMAND_SENT", {
    command,
    attempt,
    compIndex,
    idempotencyKey: key,
  });
  await client.query(
    "UPDATE sagas SET step_attempt=$2,last_command_at=now(),version=version+1,updated_at=now() WHERE saga_id=$1",
    [saga.saga_id, attempt],
  );
}

await consumeQueue(channel, QUEUES.start, async (start: any) => {
  if (!start?.orderId || !start?.payload)
    throw new Error("invalid START_SAGA payload");
  await withTransaction(pool, async (client) => {
    const seen = await client.query(
      "INSERT INTO inbox(message_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING message_id",
      [start.messageId],
    );
    if (!seen.rowCount) return;
    const sagaId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO sagas(saga_id,order_id,payload,state,step,step_attempt)
       VALUES($1,$2,$3,'RUNNING',0,1) ON CONFLICT(order_id) DO NOTHING RETURNING *`,
      [sagaId, start.orderId, start.payload],
    );
    if (!inserted.rowCount) return;
    const saga = inserted.rows[0];
    await logEvent(client, sagaId, "SAGA_STARTED", { orderId: start.orderId });
    await emit(client, saga, MAIN_STEPS[0], 1, null);
  });
});

await consumeQueue(channel, QUEUES.replies, async (reply: SagaReply) => {
  // Set only after the database transaction successfully commits.
  let crashAfterPaymentTransition = false;

  await withTransaction(pool, async (client) => {
    const seen = await client.query(
      `INSERT INTO inbox(message_id)
       VALUES($1)
       ON CONFLICT DO NOTHING
       RETURNING message_id`,
      [reply.messageId],
    );

    // Duplicate replies are acknowledged without reprocessing.
    if (!seen.rowCount) return;

    const found = await client.query(
      "SELECT * FROM sagas WHERE saga_id=$1 FOR UPDATE",
      [reply.sagaId],
    );

    if (!found.rowCount) return;

    const saga = found.rows[0];

    if (saga.state === "RUNNING") {
      // Reject stale replies from earlier attempts or steps.
      if (
        reply.step !== Number(saga.step) ||
        reply.attempt !== Number(saga.step_attempt) ||
        reply.compIndex !== null
      ) {
        return;
      }

      // Persist the original reply so we can replay it during
      // the 50-duplicate hidden-viva experiment.
      await logEvent(
        client,
        saga.saga_id,
        reply.ok ? "STEP_SUCCEEDED" : "STEP_FAILED",
        {
          command: reply.command,
          code: reply.code,
          messageId: reply.messageId,
          reply,
        },
      );

      if (!reply.ok) {
        const plan = compensationPlanFor(Number(saga.step));

        await client.query(
          `UPDATE sagas
           SET state='COMPENSATING',
               compensation_plan=$2,
               compensation_index=0,
               step_attempt=1,
               updated_at=now(),
               version=version+1
           WHERE saga_id=$1`,
          [saga.saga_id, JSON.stringify(plan)],
        );

        const refreshed = {
          ...saga,
          state: "COMPENSATING",
          compensation_plan: plan,
          compensation_index: 0,
        };

        if (plan.length) {
          await emit(client, refreshed, plan[0], 1, 0);
        } else {
          await client.query(
            "UPDATE sagas SET state='CANCELLED' WHERE saga_id=$1",
            [saga.saga_id],
          );
        }

        return;
      }

      if (Number(saga.step) === MAIN_STEPS.length - 1) {
        await client.query(
          `UPDATE sagas
           SET state='COMPLETED',
               updated_at=now(),
               version=version+1
           WHERE saga_id=$1`,
          [saga.saga_id],
        );

        await logEvent(client, saga.saga_id, "SAGA_COMPLETED", {
          outcome: "CONFIRMED",
        });

        return;
      }

      const nextStep = Number(saga.step) + 1;

      await client.query(
        `UPDATE sagas
         SET step=$2,
             step_attempt=1,
             last_command_at=now(),
             updated_at=now(),
             version=version+1
         WHERE saga_id=$1`,
        [saga.saga_id, nextStep],
      );

      const nextSaga = {
        ...saga,
        step: nextStep,
      };

      // Inventory command is committed to the outbox in the
      // same database transaction as the Saga state transition.
      await emit(client, nextSaga, MAIN_STEPS[nextStep], 1, null);

      // Arm the fault only for the Payment -> Inventory transition.
      crashAfterPaymentTransition =
        reply.command === "CHARGE_PAYMENT" &&
        MAIN_STEPS[nextStep] === "RESERVE_STOCK";

      return;
    }

    if (saga.state === "COMPENSATING") {
      if (
        reply.step !== Number(saga.step) ||
        reply.compIndex !== Number(saga.compensation_index) ||
        reply.attempt !== Number(saga.step_attempt)
      ) {
        return;
      }

      await logEvent(
        client,
        saga.saga_id,
        reply.ok ? "COMPENSATION_SUCCEEDED" : "COMPENSATION_RETRY",
        {
          command: reply.command,
          code: reply.code,
          messageId: reply.messageId,
        },
      );

      const plan: CommandType[] = saga.compensation_plan;

      if (!reply.ok) {
        await emit(
          client,
          saga,
          plan[Number(saga.compensation_index)],
          Number(saga.step_attempt) + 1,
          Number(saga.compensation_index),
        );

        return;
      }

      const nextIndex = Number(saga.compensation_index) + 1;

      if (nextIndex >= plan.length) {
        await client.query(
          `UPDATE sagas
           SET state='CANCELLED',
               updated_at=now(),
               version=version+1
           WHERE saga_id=$1`,
          [saga.saga_id],
        );

        await logEvent(client, saga.saga_id, "SAGA_CANCELLED", {
          outcome: "COMPENSATED",
        });
      } else {
        await client.query(
          `UPDATE sagas
           SET compensation_index=$2,
               step_attempt=1,
               last_command_at=now(),
               updated_at=now(),
               version=version+1
           WHERE saga_id=$1`,
          [saga.saga_id, nextIndex],
        );

        const nextSaga = {
          ...saga,
          compensation_index: nextIndex,
        };

        await emit(client, nextSaga, plan[nextIndex], 1, nextIndex);
      }
    }
  });

  // IMPORTANT: This executes after COMMIT, but before consumeQueue()
  // acknowledges the original RabbitMQ reply.
  if (
    crashAfterPaymentTransition &&
    process.env.ORCHESTRATOR_CRASH_AFTER_PAYMENT_SUCCESS === "1" &&
    process.env.NODE_ENV !== "production"
  ) {
    log.fatal(
      {
        sagaId: reply.sagaId,
        replyMessageId: reply.messageId,
        reply,
      },
      "FAULT INJECTION: orchestrator crashing after Payment success and durable Inventory scheduling",
    );

    process.exit(86);
  }
});

// Database time is authoritative for retry detection; the host clock is not used for deadlines.
setInterval(async () => {
  try {
    await withTransaction(pool, async (client) => {
      const { rows } = await client.query(`SELECT * FROM sagas
        WHERE state IN ('RUNNING','COMPENSATING') AND last_command_at < now() - interval '5 seconds'
        ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 25`);
      for (const saga of rows) {
        const attempt = Number(saga.step_attempt) + 1;
        if (saga.state === "RUNNING") {
          if (attempt > 5) {
            const plan = compensationPlanFor(Number(saga.step));
            await client.query(
              "UPDATE sagas SET state='COMPENSATING',compensation_plan=$2,compensation_index=0,step_attempt=1,updated_at=now() WHERE saga_id=$1",
              [saga.saga_id, JSON.stringify(plan)],
            );
            if (plan.length)
              await emit(
                client,
                { ...saga, compensation_plan: plan },
                plan[0],
                1,
                0,
              );
          } else {
            await emit(
              client,
              saga,
              MAIN_STEPS[Number(saga.step)],
              attempt,
              null,
            );
          }
        } else {
          const plan: CommandType[] = saga.compensation_plan;
          if (plan[Number(saga.compensation_index)])
            await emit(
              client,
              saga,
              plan[Number(saga.compensation_index)],
              attempt,
              Number(saga.compensation_index),
            );
        }
      }
    });
  } catch (error) {
    log.error({ err: error }, "saga retry sweep failed");
  }
}, 1000);

log.info("orchestrator started; waiting for saga messages");
process.on("SIGTERM", async () => {
  await connection.close();
  await pool.end();
  process.exit(0);
});
