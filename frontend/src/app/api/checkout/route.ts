import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  const base = process.env.RELAYMESH_ORDER_API_URL;
  if (!base) return NextResponse.json({ error: "RELAYMESH_ORDER_API_URL is not configured" }, { status: 503 });

  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Request body must be valid JSON" }, { status: 400 }); }

  const data = body as { sku?: unknown; qty?: unknown; amount?: unknown; customerToken?: unknown };
  if (typeof data.sku !== "string" || !data.sku.trim() || !Number.isInteger(Number(data.qty)) || Number(data.qty) <= 0 || !Number.isFinite(Number(data.amount)) || Number(data.amount) < 0) {
    return NextResponse.json({ error: "Provide a SKU, positive integer quantity, and non-negative amount." }, { status: 400 });
  }

  try {
    const upstream = await fetch(`${base.replace(/\/$/, "")}/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku: data.sku.trim(), qty: Number(data.qty), amount: Number(data.amount), customerToken: typeof data.customerToken === "string" ? data.customerToken : "demo-token" }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const result = await upstream.json().catch(() => ({ error: "Order API returned an invalid response" }));
    return NextResponse.json(result, { status: upstream.status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not reach the AWS Order API. Check the EC2-A connection and security-group access." }, { status: 502 });
  }
}
