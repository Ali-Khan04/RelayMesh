import { NextResponse } from "next/server";

type PrometheusSample = {
  metric: Record<string, string>;
  value: [number, string];
};

async function queryPrometheus(
  base: string,
  expression: string,
): Promise<PrometheusSample[]> {
  const url = new URL("/api/v1/query", base);
  url.searchParams.set("query", expression);

  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) throw new Error(`Prometheus HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.status !== "success") throw new Error("Prometheus query failed");
  return payload.data?.result ?? [];
}

export async function GET() {
  const base = process.env.RELAYMESH_PROMETHEUS_URL;
  if (!base) {
    return NextResponse.json(
      { error: "RELAYMESH_PROMETHEUS_URL is not configured" },
      { status: 503 },
    );
  }

  try {
    const [upSamples, memorySamples, heapSamples] = await Promise.all([
      queryPrometheus(base, "up"),
      // Services prefix their default metrics with names such as order_ and payment_.
      queryPrometheus(base, '{__name__=~".*_process_resident_memory_bytes"}'),
      queryPrometheus(base, '{__name__=~".*_nodejs_heap_size_used_bytes"}'),
    ]);

    const targets = upSamples.map((sample) => ({
      job: sample.metric.job ?? "unknown",
      instance: sample.metric.instance ?? "unknown",
      up: Number(sample.value[1]) === 1,
    }));

    const memory = memorySamples.map((sample) => ({
      job: sample.metric.job ?? "unknown",
      metric: sample.metric.__name__ ?? "unknown",
      instance: sample.metric.instance ?? "unknown",
      bytes: Number(sample.value[1]),
    }));

    const heap = heapSamples.map((sample) => ({
      job: sample.metric.job ?? "unknown",
      metric: sample.metric.__name__ ?? "unknown",
      bytes: Number(sample.value[1]),
    }));

    return NextResponse.json(
      {
        checkedAt: new Date().toISOString(),
        healthyTargets: targets.filter((target) => target.up).length,
        totalTargets: targets.length,
        targets,
        memory,
        heap,
        totalMemoryBytes: memory.reduce((sum, item) => sum + item.bytes, 0),
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Prometheus unavailable" },
      { status: 502 },
    );
  }
}
