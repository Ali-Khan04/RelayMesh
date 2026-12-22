import {
  poolFor,
  connectRabbit,
  publishConfirmed,
  QUEUES,
} from "../packages/shared/src/index.js";

import type { SagaReply } from "../packages/shared/src/index.js";

const sagaId = "e167f83a-05f3-4e91-bcbb-298370e4b990";
const expectedMessageId = "dec522a7-c1d6-45da-8a27-8d34b15cb47d";

const pool = poolFor("orchestrator_db");

async function main() {
  let rabbit: Awaited<ReturnType<typeof connectRabbit>> | undefined;

  try {
    const result = await pool.query<{ reply: SagaReply }>(
      `SELECT data->'reply' AS reply
       FROM saga_log
       WHERE saga_id = $1
         AND type = 'STEP_SUCCEEDED'
         AND data->'reply'->>'command' = 'CHARGE_PAYMENT'
       ORDER BY seq
       LIMIT 1`,
      [sagaId],
    );

    if (!result.rowCount) {
      throw new Error("Original Payment reply not found");
    }

    const reply = result.rows[0].reply;

    if (
      reply.messageId !== expectedMessageId ||
      reply.sagaId !== sagaId ||
      reply.command !== "CHARGE_PAYMENT"
    ) {
      throw new Error("Retrieved reply does not match the expected original reply");
    }

    const check = await pool.query(
      `SELECT
         s.state,
         (SELECT COUNT(*) FROM inbox WHERE message_id = $2) AS inbox_entries
       FROM sagas s
       WHERE s.saga_id = $1`,
      [sagaId, expectedMessageId],
    );

    if (
      !check.rowCount ||
      check.rows[0].state !== "COMPLETED" ||
      Number(check.rows[0].inbox_entries) !== 1
    ) {
      throw new Error("Saga or original inbox record is not in the expected state");
    }

    rabbit = await connectRabbit();

    for (let i = 1; i <= 50; i++) {
      await publishConfirmed(rabbit.channel, QUEUES.replies, reply);
    }

    console.log("SUCCESS: Published 50 duplicate Payment replies.");
    console.log(`Saga ID: ${sagaId}`);
    console.log(`Original message ID: ${reply.messageId}`);
    console.log("All 50 copies used the exact same message ID.");
  } finally {
    if (rabbit) {
      await rabbit.channel.close();
      await rabbit.connection.close();
    }

    await pool.end();
  }
}

main().catch((error) => {
  console.error("Replay failed:", error);
  process.exitCode = 1;
});
