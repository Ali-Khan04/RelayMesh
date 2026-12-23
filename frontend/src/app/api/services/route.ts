import { NextResponse } from "next/server";

const services = [
  { id: "order", name: "Order Service", host: "EC2-A", env: "RELAYMESH_ORDER_HEALTH_URL", fallback: "http://127.0.0.1:19101/health" },
  { id: "orchestrator", name: "Orchestrator", host: "EC2-A", env: "RELAYMESH_ORCHESTRATOR_HEALTH_URL", fallback: "http://127.0.0.1:19102/health" },
  { id: "payment", name: "Payment Service", host: "EC2-A", env: "RELAYMESH_PAYMENT_HEALTH_URL", fallback: "http://127.0.0.1:19104/health" },
  { id: "inventory", name: "Inventory Service", host: "EC2-B", env: "RELAYMESH_INVENTORY_HEALTH_URL", fallback: "http://127.0.0.1:19103/health" },
  { id: "shipping", name: "Shipping Service", host: "EC2-B", env: "RELAYMESH_SHIPPING_HEALTH_URL", fallback: "http://127.0.0.1:19106/health" },
  { id: "mock_gateway", name: "Mock Gateway", host: "EC2-B", env: "RELAYMESH_GATEWAY_HEALTH_URL", fallback: "http://127.0.0.1:19105/health" },
];

export async function GET() {
  const results = await Promise.all(services.map(async (service) => {
    const url = process.env[service.env] ?? service.fallback;
    const started = performance.now();
    try {
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(3500) });
      const body = await response.json().catch(() => null);
      const latencyMs = Number((performance.now() - started).toFixed(1));
      const healthy = response.ok && body?.status === "ok";
      return {
        id: service.id,
        name: service.name,
        host: service.host,
        status: healthy ? "healthy" : "unhealthy",
        latencyMs,
        detail: body?.service ?? `HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        id: service.id,
        name: service.name,
        host: service.host,
        status: "unreachable",
        latencyMs: Number((performance.now() - started).toFixed(1)),
        detail: error instanceof Error && error.name === "TimeoutError" ? "Health check timed out" : "Endpoint unreachable",
      };
    }
  }));

  const healthyCount = results.filter((item) => item.status === "healthy").length;
  return NextResponse.json({
    checkedAt: new Date().toISOString(),
    healthyCount,
    total: results.length,
    overallStatus: healthyCount === results.length ? "healthy" : healthyCount === 0 ? "unreachable" : "degraded",
    services: results,
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
