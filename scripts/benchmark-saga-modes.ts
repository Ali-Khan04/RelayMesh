import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

type Mode = "orchestration" | "choreography";

type Outcome = {
  status: string;
  latencyMs: number;
  error?: string;
};

const BASE_URL =
  process.env.ORDER_BASE_URL ?? "http://127.0.0.1:3001";

const REQUESTS = Number(process.env.BENCH_REQUESTS ?? 1000);
const CONCURRENCY = Number(process.env.BENCH_CONCURRENCY ?? 10);
const BATCH_SIZE = 100;
const ORDER_TIMEOUT = 20_000;

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(p * sorted.length) - 1);

  return Number(sorted[index].toFixed(2));
}

async function runOne(mode: Mode): Promise<Outcome> {
  const started = performance.now();

  try {
    const endpoint =
      mode === "orchestration"
        ? "/checkout"
        : "/checkout/choreography";

    const response = await fetch(`${BASE_URL}${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sku: "SKU-001",
        qty: 1,
        amount: 12.5,
        customerToken: `benchmark-${mode}-${randomUUID()}`,
      }),
    });

    const body = await response.json() as {
      orderId?: string;
      status?: string;
      error?: string;
    };

    if (!response.ok || !body.orderId) {
      throw new Error(body.error ?? `HTTP ${response.status}`);
    }

    let status = body.status;

    while (status === "PENDING") {
      if (performance.now() - started > ORDER_TIMEOUT) {
        throw new Error(`Order ${body.orderId} timed out`);
      }

      await sleep(40);

      const poll = await fetch(
        `${BASE_URL}/orders/${body.orderId}`,
      );

      if (!poll.ok) {
        throw new Error(`Polling failed: HTTP ${poll.status}`);
      }

      const order = await poll.json() as { status: string };
      status = order.status;
    }

    return {
      status: status ?? "UNKNOWN",
      latencyMs: Number((performance.now() - started).toFixed(2)),
    };
  } catch (error) {
    return {
      status: "ERROR",
      latencyMs: Number((performance.now() - started).toFixed(2)),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runBatch(
  mode: Mode,
  count: number,
): Promise<{ outcomes: Outcome[]; wallMs: number }> {
  const outcomes: Outcome[] = new Array(count);
  let next = 0;

  const started = performance.now();

  const workers = Array.from(
    { length: Math.min(CONCURRENCY, count) },
    async () => {
      while (true) {
        const index = next++;

        if (index >= count) return;

        outcomes[index] = await runOne(mode);
      }
    },
  );

  await Promise.all(workers);

  return {
    outcomes,
    wallMs: performance.now() - started,
  };
}

function summarize(
  mode: Mode,
  outcomes: Outcome[],
  wallMs: number,
) {
  const confirmed = outcomes.filter(
    (item) => item.status === "CONFIRMED",
  );

  const cancelled = outcomes.filter(
    (item) => item.status === "CANCELLED",
  );

  const errors = outcomes.filter(
    (item) =>
      item.status !== "CONFIRMED" &&
      item.status !== "CANCELLED",
  );

  const latencies = confirmed.map((item) => item.latencyMs);
  const seconds = wallMs / 1000;

  return {
    mode,
    requests: outcomes.length,
    concurrency: CONCURRENCY,
    wallMs: Number(wallMs.toFixed(2)),
    confirmed: confirmed.length,
    cancelled: cancelled.length,
    errors: errors.length,
    attemptedPerSecond: Number((outcomes.length / seconds).toFixed(2)),
    confirmedPerSecond: Number((confirmed.length / seconds).toFixed(2)),
    latencyMs: {
      p50: percentile(latencies, 0.50),
      p99: percentile(latencies, 0.99),
      p999: percentile(latencies, 0.999),
    },
    errorSamples: errors.slice(0, 5).map((item) => item.error ?? item.status),
  };
}

async function main() {
  if (
    !Number.isInteger(REQUESTS) ||
    REQUESTS < 1 ||
    !Number.isInteger(CONCURRENCY) ||
    CONCURRENCY < 1
  ) {
    throw new Error("BENCH_REQUESTS and BENCH_CONCURRENCY must be positive integers");
  }

  console.log("RelayMesh Saga architecture benchmark");
  console.log(`API: ${BASE_URL}`);
  console.log(`Requests per mode: ${REQUESTS}`);
  console.log(`Concurrency: ${CONCURRENCY}`);
  console.log(`Batch size: ${BATCH_SIZE}`);

  // Warm both implementations. Warmup results are excluded.
  console.log("\nWarming up...");

  await runBatch("orchestration", Math.min(20, REQUESTS));
  await runBatch("choreography", Math.min(20, REQUESTS));

  const samples: Record<Mode, {
    outcomes: Outcome[];
    wallMs: number;
  }> = {
    orchestration: { outcomes: [], wallMs: 0 },
    choreography: { outcomes: [], wallMs: 0 },
  };

  const rounds = Math.ceil(REQUESTS / BATCH_SIZE);

  console.log("\nStarting measured batches...");

  for (let round = 0; round < rounds; round++) {
    const remaining = Math.min(
      BATCH_SIZE,
      REQUESTS - round * BATCH_SIZE,
    );

    const order: Mode[] =
      round % 2 === 0
        ? ["orchestration", "choreography"]
        : ["choreography", "orchestration"];

    for (const mode of order) {
      const batch = await runBatch(mode, remaining);

      samples[mode].outcomes.push(...batch.outcomes);
      samples[mode].wallMs += batch.wallMs;

      console.log(
        `Round ${round + 1}/${rounds}: ${mode}, ` +
        `${batch.outcomes.length} requests`,
      );
    }
  }

  const results = [
    summarize(
      "orchestration",
      samples.orchestration.outcomes,
      samples.orchestration.wallMs,
    ),
    summarize(
      "choreography",
      samples.choreography.outcomes,
      samples.choreography.wallMs,
    ),
  ];

  const timestamp = new Date().toISOString();
  const safeTimestamp = timestamp.replace(/[:.]/g, "-");

  await mkdir("artifacts/benchmarks", { recursive: true });

  const jsonPath =
    `artifacts/benchmarks/saga-comparison-${safeTimestamp}.json`;

  const csvPath =
    `artifacts/benchmarks/saga-comparison-${safeTimestamp}.csv`;

  const report = {
    timestamp,
    environment: {
      baseUrl: BASE_URL,
      requestsPerMode: REQUESTS,
      concurrency: CONCURRENCY,
      batchSize: BATCH_SIZE,
      warmupRequestsPerMode: Math.min(20, REQUESTS),
      execution: "Alternating orchestration/choreography batches",
      latencyDefinition: "POST checkout until terminal order status",
      throughputDefinition: "Confirmed orders divided by accumulated measured batch wall time",
    },
    results,
  };

  await writeFile(jsonPath, JSON.stringify(report, null, 2));

  const columns = [
    "mode",
    "requests",
    "concurrency",
    "wall_ms",
    "confirmed",
    "cancelled",
    "errors",
    "attempted_per_second",
    "confirmed_per_second",
    "p50_ms",
    "p99_ms",
    "p999_ms",
  ];

  const csvRows = results.map((r) => [
    r.mode,
    r.requests,
    r.concurrency,
    r.wallMs,
    r.confirmed,
    r.cancelled,
    r.errors,
    r.attemptedPerSecond,
    r.confirmedPerSecond,
    r.latencyMs.p50 ?? "",
    r.latencyMs.p99 ?? "",
    r.latencyMs.p999 ?? "",
  ].join(","));

  await writeFile(
    csvPath,
    [columns.join(","), ...csvRows].join("\n") + "\n",
  );

  console.log("\nBENCHMARK RESULTS");
  console.table(results.map((r) => ({
    mode: r.mode,
    requests: r.requests,
    confirmed: r.confirmed,
    cancelled: r.cancelled,
    errors: r.errors,
    throughput: r.confirmedPerSecond,
    p50: r.latencyMs.p50,
    p99: r.latencyMs.p99,
    p999: r.latencyMs.p999,
  })));

  console.log(`\nJSON: ${jsonPath}`);
  console.log(`CSV:  ${csvPath}`);

  if (results.some((r) => r.errors > 0 || r.cancelled > 0)) {
    process.exitCode = 1;
    console.error("\nWARNING: Not all benchmark orders were confirmed.");
  }
}

main().catch((error) => {
  console.error("Benchmark failed:", error);
  process.exitCode = 1;
});
