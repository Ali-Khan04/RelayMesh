import { describe, it, expect, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import type { ConfirmChannel } from "amqplib";
import { startOutboxRelay } from "../../packages/shared/src/index.js";

describe("Outbox relay reliability", () => {
  it("recovers when acquiring a database connection initially fails", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const release = vi.fn();

    const client = {
      query,
      release,
    } as unknown as PoolClient;

    const connect = vi.fn()
      .mockRejectedValueOnce(new Error("Temporary database outage"))
      .mockResolvedValue(client);

    const pool = { connect } as unknown as Pool;

    const stop = startOutboxRelay(
      pool,
      {} as ConfirmChannel,
      "test"
    );

    try {
      expect(connect).toHaveBeenCalledTimes(1);

      await vi.waitFor(
        () => expect(query).toHaveBeenCalledWith("COMMIT"),
        { timeout: 2000, interval: 25 }
      );

      expect(connect).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledWith("BEGIN");
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining("SELECT id, queue, body")
      );
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});
