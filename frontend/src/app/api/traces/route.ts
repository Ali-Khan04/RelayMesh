import { NextRequest, NextResponse } from "next/server";

type JaegerTag = { key: string; value: unknown };
type JaegerSpan = {
  traceID: string;
  spanID: string;
  operationName: string;
  startTime: number;
  duration: number;
  processID: string;
  tags?: JaegerTag[];
};
type JaegerTrace = {
  traceID: string;
  spans: JaegerSpan[];
  processes?: Record<string, { serviceName?: string }>;
};

export async function GET(request: NextRequest) {
  const orderId = request.nextUrl.searchParams.get("orderId")?.trim() ?? "";
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  if (!uuid.test(orderId)) {
    return NextResponse.json({ error: "Provide a valid order UUID." }, { status: 400 });
  }

  const base = process.env.RELAYMESH_JAEGER_URL;
  if (!base) {
    return NextResponse.json({ error: "RELAYMESH_JAEGER_URL is not configured." }, { status: 503 });
  }

  try {
    const url = new URL("/api/traces", base);
    url.searchParams.set("service", "orchestrator");
    url.searchParams.set("tags", JSON.stringify({ "saga.order_id": orderId }));
    url.searchParams.set("start", String((Date.now() - 24 * 60 * 60 * 1000) * 1000));
    url.searchParams.set("end", String(Date.now() * 1000));
    url.searchParams.set("limit", "20");

    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      return NextResponse.json({ error: `Jaeger returned HTTP ${response.status}.` }, { status: 502 });
    }

    const payload = await response.json();
    const traces: JaegerTrace[] = Array.isArray(payload.data) ? payload.data : [];
    const mapped = traces.map((trace) => {
      const spans = (trace.spans ?? []).map((span) => {
        const tags = span.tags ?? [];
        const tag = (key: string) => tags.find((item) => item.key === key)?.value;
        const statusTag = String(tag("otel.status_code") ?? tag("status.code") ?? "");
        return {
          spanId: span.spanID,
          service: trace.processes?.[span.processID]?.serviceName ?? "unknown",
          operation: span.operationName,
          event: String(tag("saga.event.type") ?? ""),
          durationMs: Number((span.duration / 1000).toFixed(2)),
          startedAt: new Date(span.startTime / 1000).toISOString(),
          status: statusTag || (tag("error") === true ? "ERROR" : "RECORDED"),
        };
      }).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));

      return {
        traceId: trace.traceID,
        spanCount: spans.length,
        services: [...new Set(spans.map((span) => span.service))],
        spans,
        jaegerUrl: `${base.replace(/\/$/, "")}/trace/${trace.traceID}`,
      };
    });

    return NextResponse.json({ orderId, traces: mapped }, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Could not reach Jaeger.",
    }, { status: 502 });
  }
}
