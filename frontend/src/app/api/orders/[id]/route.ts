import { NextRequest, NextResponse } from "next/server";

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const base = process.env.RELAYMESH_ORDER_API_URL;
  if (!base) return NextResponse.json({ error: "RELAYMESH_ORDER_API_URL is not configured" }, { status: 503 });
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: "A valid order UUID is required." }, { status: 400 });
  }

  try {
    const upstream = await fetch(`${base.replace(/\/$/, "")}/orders/${encodeURIComponent(id)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const result = await upstream.json().catch(() => ({ error: "Order API returned an invalid response" }));
    return NextResponse.json(result, { status: upstream.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not reach the AWS Order API." }, { status: 502 });
  }
}
