import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

type LabAction = "crash-recovery" | "shipping-failure" | "duplicate-replay" | "semantic-lock" | "restore";
type RemoteResult = { stdout: string; stderr: string };

const HOST_A = "3.235.9.7";
const HOST_B = "98.82.32.66";
const ORDER_API = (process.env.RELAYMESH_ORDER_API_URL ?? "http://3.235.9.7:3001").replace(/\/$/, "");
const SSH_KEY = process.env.RELAYMESH_SSH_KEY ?? join(homedir(), ".ssh", "relaymesh-deploy-key.pem");
const SSH_BIN = process.env.RELAYMESH_SSH_BIN ?? "ssh";
let actionRunning = false;

function assertLocalDemo(request: NextRequest) {
  if (process.env.NODE_ENV !== "development" || process.env.FAULT_LAB_ENABLED !== "true") {
    throw new Error("Fault Lab controls are disabled. Use local development with FAULT_LAB_ENABLED=true.");
  }
  const host = (request.headers.get("host") ?? "").toLowerCase();
  const allowedHosts = new Set(["localhost:3000", "127.0.0.1:3000"]);
  if (!allowedHosts.has(host)) throw new Error("Fault Lab can only be controlled from localhost:3000.");
  const origin = request.headers.get("origin");
  if (origin && origin !== "http://localhost:3000" && origin !== "http://127.0.0.1:3000") {
    throw new Error("Cross-origin Fault Lab requests are blocked.");
  }
}

function ssh(host: string, remoteCommand: string, input = "", timeoutMs = 60000): Promise<RemoteResult> {
  return new Promise((resolve, reject) => {
    const args = [
      "-T", "-i", SSH_KEY,
      "-o", "IdentitiesOnly=yes",
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=10",
      "-o", "StrictHostKeyChecking=accept-new",
      "-o", "ServerAliveInterval=30",
      `ec2-user@${host}`,
      remoteCommand,
    ];
    const child = spawn(SSH_BIN, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`SSH operation timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
      }
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not start SSH. Ensure Git Bash OpenSSH is available. ${error.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`SSH command failed (exit ${code}). ${stderr.trim() || stdout.trim()}`));
      } else {
        resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

function remoteBash(host: string, script: string, timeoutMs = 60000) {
  return ssh(host, "bash -s", script, timeoutMs);
}

function remoteNodeA(script: string, timeoutMs = 45000) {
  return ssh(
    HOST_A,
    "sudo docker exec -i ec2-a-orchestrator-1 node --input-type=module",
    script,
    timeoutMs,
  );
}

function parseMarker<T>(output: string): T {
  const line = output.split(/\r?\n/).reverse().find((item) => item.startsWith("FAULT_LAB_RESULT="));
  if (!line) throw new Error(`Remote verification did not return a result. ${output.slice(-1200)}`);
  return JSON.parse(line.slice("FAULT_LAB_RESULT=".length)) as T;
}

async function createOrder(sku = "SKU-001", qty = 1, amount = 12.5) {
  const orderId = randomUUID();
  const response = await fetch(`${ORDER_API}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId, sku, qty, amount, customerToken: "relaymesh-fault-lab" }),
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.orderId !== orderId) {
    throw new Error(body.error ?? `Order API returned HTTP ${response.status}.`);
  }
  return { orderId, initialStatus: String(body.status ?? "PENDING") };
}

async function waitForOrder(orderId: string, timeoutMs = 50000) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "PENDING";
  while (Date.now() < deadline) {
    const response = await fetch(`${ORDER_API}/orders/${orderId}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (response.ok) {
      const body = await response.json();
      lastStatus = String(body.status ?? "UNKNOWN");
      if (lastStatus === "CONFIRMED" || lastStatus === "CANCELLED") return lastStatus;
    }
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  throw new Error(`Order ${orderId} did not reach a terminal state. Last status: ${lastStatus}.`);
}

async function getOrderEvidence(orderId: string) {
  const code = `
import pg from "pg";
const { Pool } = pg;
const db = (database) => new Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database });
const orderId = ${JSON.stringify(orderId)};
const o = db("order_db"), s = db("orchestrator_db"), p = db("payment_db"), g = db("gateway_db"), i = db("inventory_db");
try {
 const order = (await o.query("SELECT order_id,status,sku,qty,amount FROM orders WHERE order_id=$1", [orderId])).rows[0] ?? null;
 const saga = (await s.query("SELECT saga_id,state,step,compensation_plan,compensation_index FROM sagas WHERE order_id=$1", [orderId])).rows[0] ?? null;
 const payment = (await p.query("SELECT status,gateway_status FROM payments WHERE order_id=$1 ORDER BY updated_at DESC LIMIT 1", [orderId])).rows[0] ?? null;
 let ledger = [];
 let reservations = [];
 if (saga) {
   ledger = (await g.query("SELECT entry_type,COUNT(*)::int AS entries,COALESCE(SUM(amount),0)::numeric(12,2)::text AS amount FROM ledger WHERE key=$1 GROUP BY entry_type ORDER BY entry_type", [saga.saga_id + ":CHARGE_PAYMENT"])).rows;
   reservations = (await i.query("SELECT status,COUNT(*)::int AS entries FROM reservations WHERE order_id=$1 GROUP BY status ORDER BY status", [orderId])).rows;
 }
 console.log("FAULT_LAB_RESULT=" + JSON.stringify({ order, saga, payment, ledger, reservations }));
} finally { await Promise.all([o.end(),s.end(),p.end(),g.end(),i.end()]); }
`;
  const result = await remoteNodeA(code);
  return parseMarker<Record<string, unknown>>(result.stdout);
}

async function restoreFaults() {
  const scriptA = `set -e
cd /home/ec2-user/relaymesh/deploy/ec2-a
sudo docker compose -p ec2-a -f compose.yml up -d --no-deps orchestrator
sudo rm -f /tmp/relaymesh-fault-lab-orchestrator.yml
sudo tc qdisc replace dev ens5 root mq 2>/dev/null || true
echo "EC2-A restored"`;
  const scriptB = `set -e
cd /home/ec2-user/relaymesh/deploy/ec2-b
sudo docker compose -p ec2-b -f compose.yml up -d --no-deps shipping
sudo rm -f /tmp/relaymesh-fault-lab-shipping.yml
echo "EC2-B shipping restored"`;
  const results = await Promise.all([
    remoteBash(HOST_A, scriptA, 60000),
    remoteBash(HOST_B, scriptB, 60000),
  ]);
  return results.map((item) => item.stdout).join("; ");
}

async function runCrashRecovery() {
  const enable = `set -e
cd /home/ec2-user/relaymesh/deploy/ec2-a
cat > /tmp/relaymesh-fault-lab-orchestrator.yml <<'YAML'
services:
  orchestrator:
    environment:
      NODE_ENV: development
      ORCHESTRATOR_CRASH_AFTER_PAYMENT_SUCCESS: "1"
YAML
sudo docker compose -p ec2-a -f compose.yml -f /tmp/relaymesh-fault-lab-orchestrator.yml up -d --no-deps orchestrator
sleep 3
echo "FAULT_HOOK_ENABLED"`;
  let orderId = "";
  try {
    await remoteBash(HOST_A, enable, 60000);
    const order = await createOrder();
    orderId = order.orderId;
    const status = await waitForOrder(orderId);
    const crashInfo = await remoteBash(HOST_A, `
set -e
COUNT=$(sudo docker inspect ec2-a-orchestrator-1 --format '{{.RestartCount}}')
if sudo docker logs --since 4m ec2-a-orchestrator-1 2>&1 | grep -q 'FAULT INJECTION: orchestrator crashing after Payment success'; then FOUND=yes; else FOUND=no; fi
echo "RESTART_COUNT=$COUNT"
echo "CRASH_LOG_FOUND=$FOUND"
`, 30000);
    const restartCount = Number(crashInfo.stdout.match(/RESTART_COUNT=(\d+)/)?.[1] ?? 0);
    const crashLogFound = crashInfo.stdout.includes("CRASH_LOG_FOUND=yes");
    const evidence = await getOrderEvidence(orderId);
    if (status !== "CONFIRMED" || restartCount < 1 || !crashLogFound) {
      throw new Error(`Crash-recovery verification incomplete. Order=${status}, restarts=${restartCount}, crashLog=${crashLogFound}.`);
    }
    return { passed: true, orderId, orderStatus: status, restartCount, crashLogFound, evidence, summary: "Orchestrator crashed after durable inventory scheduling, restarted automatically, and the saga completed." };
  } finally {
    await remoteBash(HOST_A, `cd /home/ec2-user/relaymesh/deploy/ec2-a && sudo docker compose -p ec2-a -f compose.yml up -d --no-deps orchestrator && sudo rm -f /tmp/relaymesh-fault-lab-orchestrator.yml`, 60000);
  }
}

async function runShippingFailure() {
  const enable = `set -e
cd /home/ec2-user/relaymesh/deploy/ec2-b
cat > /tmp/relaymesh-fault-lab-shipping.yml <<'YAML'
services:
  shipping:
    environment:
      NODE_ENV: production
      SHIPPING_FAIL_RATE: "1"
YAML
sudo docker compose -p ec2-b -f compose.yml -f /tmp/relaymesh-fault-lab-shipping.yml up -d --no-deps shipping
sleep 3
echo "SHIPPING_FAILURE_ENABLED"`;
  let orderId = "";
  try {
    await remoteBash(HOST_B, enable, 60000);
    const order = await createOrder();
    orderId = order.orderId;
    const status = await waitForOrder(orderId);
    const evidence = await getOrderEvidence(orderId);
    const payment = evidence.payment as { status?: string } | null;
    const saga = evidence.saga as { state?: string } | null;
    if (status !== "CANCELLED" || saga?.state !== "CANCELLED" || payment?.status !== "REFUNDED") {
      throw new Error(`Compensation verification incomplete. Order=${status}, saga=${saga?.state ?? "unknown"}, payment=${payment?.status ?? "unknown"}.`);
    }
    return { passed: true, orderId, orderStatus: status, evidence, summary: "Shipping failure triggered saga compensation; payment refund and inventory release were recorded." };
  } finally {
    await remoteBash(HOST_B, `cd /home/ec2-user/relaymesh/deploy/ec2-b && sudo docker compose -p ec2-b -f compose.yml up -d --no-deps shipping && sudo rm -f /tmp/relaymesh-fault-lab-shipping.yml`, 60000);
  }
}

async function runDuplicateReplay(orderId: string) {
  const code = `
import pg from "pg";
import amqp from "amqplib";
const { Pool } = pg;
const orderId = ${JSON.stringify(orderId)};
const options = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD };
const pool = new Pool({ ...options, database: "orchestrator_db" });
let connection, channel;
try {
 const sagaResult = await pool.query("SELECT saga_id,state FROM sagas WHERE order_id=$1", [orderId]);
 if (!sagaResult.rowCount || sagaResult.rows[0].state !== "COMPLETED") throw new Error("Choose an order whose Saga is COMPLETED.");
 const sagaId = sagaResult.rows[0].saga_id;
 const replyResult = await pool.query("SELECT data->'reply' AS reply FROM saga_log WHERE saga_id=$1 AND type='STEP_SUCCEEDED' AND data->>'command'='CHARGE_PAYMENT' ORDER BY seq LIMIT 1", [sagaId]);
 const reply = replyResult.rows[0]?.reply;
 if (!reply?.messageId || reply.command !== "CHARGE_PAYMENT") throw new Error("Original successful Payment reply was not found.");
 const before = await pool.query("SELECT COUNT(*)::int AS count FROM inbox WHERE message_id=$1", [reply.messageId]);
 if (before.rows[0].count !== 1) throw new Error("Expected exactly one original inbox record before replay.");
 connection = await amqp.connect(process.env.RABBIT_URL);
 channel = await connection.createConfirmChannel();
 for (let n=0; n<50; n++) {
   await new Promise((resolve,reject) => channel.sendToQueue("saga.replies", Buffer.from(JSON.stringify(reply)), { persistent:true, contentType:"application/json", messageId:reply.messageId }, err => err ? reject(err) : resolve()));
 }
 await new Promise(resolve => setTimeout(resolve, 2500));
 const queue = await channel.checkQueue("saga.replies");
 const inbox = await pool.query("SELECT COUNT(*)::int AS count FROM inbox WHERE message_id=$1", [reply.messageId]);
 const successes = await pool.query("SELECT COUNT(*)::int AS count FROM saga_log WHERE saga_id=$1 AND type='STEP_SUCCEEDED' AND data->>'command'='CHARGE_PAYMENT'", [sagaId]);
 const paymentPool = new Pool({ ...options, database:"payment_db" });
 const gatewayPool = new Pool({ ...options, database:"gateway_db" });
 try {
   const payment = await paymentPool.query("SELECT status,gateway_status FROM payments WHERE order_id=$1 ORDER BY updated_at DESC LIMIT 1", [orderId]);
   const ledger = await gatewayPool.query("SELECT entry_type,COUNT(*)::int AS entries,COALESCE(SUM(amount),0)::numeric(12,2)::text AS amount FROM ledger WHERE key=$1 GROUP BY entry_type ORDER BY entry_type", [sagaId + ":CHARGE_PAYMENT"]);
   const charges = ledger.rows.filter(row => row.entry_type === "CHARGE").reduce((sum,row) => sum + row.entries,0);
   const result = { orderId, sagaId, publishedConfirmed:50, messageId:reply.messageId, inboxRows:inbox.rows[0].count, paymentSuccessEvents:successes.rows[0].count, payment:payment.rows[0] ?? null, ledger:ledger.rows, replyQueueReady:queue.messageCount, passed:inbox.rows[0].count===1 && successes.rows[0].count===1 && charges===1 && queue.messageCount===0 };
   console.log("FAULT_LAB_RESULT=" + JSON.stringify(result));
 } finally { await paymentPool.end(); await gatewayPool.end(); }
} finally { if (channel) await channel.close(); if (connection) await connection.close(); await pool.end(); }
`;
  const result = await remoteNodeA(code, 45000);
  const data = parseMarker<Record<string, unknown> & { passed: boolean }>(result.stdout);
  if (!data.passed) throw new Error(`Duplicate replay verification did not pass: ${JSON.stringify(data)}`);
  return { ...data, summary: "50 publisher-confirmed copies reused the original message ID; one inbox record, one payment event, and one gateway charge remain." };
}

async function runSemanticLock() {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  const sku = `SKU-LAB-${suffix}`;
  const orderIds = [randomUUID(), randomUUID()];
  const createStock = `
import pg from "pg";
const pool = new pg.Pool({ host:process.env.DB_HOST, port:Number(process.env.DB_PORT||5432), user:process.env.DB_USER, password:process.env.DB_PASSWORD, database:"inventory_db" });
try { await pool.query("INSERT INTO stock(sku,available) VALUES($1,1)", [${JSON.stringify(sku)}]); console.log("STOCK_READY"); } finally { await pool.end(); }
`;
  try {
    await remoteNodeA(createStock);
    await Promise.all(orderIds.map((orderId) => createOrderWithId(orderId, sku, 1, 12.5)));
    const statuses = await Promise.all(orderIds.map((orderId) => waitForOrder(orderId, 50000)));
    const check = `
import pg from "pg";
const pool = new pg.Pool({ host:process.env.DB_HOST, port:Number(process.env.DB_PORT||5432), user:process.env.DB_USER, password:process.env.DB_PASSWORD, database:"inventory_db" });
try {
 const stock=(await pool.query("SELECT available FROM stock WHERE sku=$1", [${JSON.stringify(sku)}])).rows[0];
 const reservations=(await pool.query("SELECT status,COUNT(*)::int AS count FROM reservations WHERE sku=$1 GROUP BY status ORDER BY status", [${JSON.stringify(sku)}])).rows;
 console.log("FAULT_LAB_RESULT="+JSON.stringify({sku,available:stock?.available ?? null,reservations}));
} finally { await pool.end(); }
`;
    const result = await remoteNodeA(check);
    const inventory = parseMarker<{ sku: string; available: number | null; reservations: { status: string; count: number }[] }>(result.stdout);
    const reserved = inventory.reservations.find((item) => item.status === "RESERVED")?.count ?? 0;
    const passed = statuses.filter((item) => item === "CONFIRMED").length === 1 && statuses.filter((item) => item === "CANCELLED").length === 1 && inventory.available === 0 && reserved === 1;
    if (!passed) throw new Error(`Semantic-lock invariant failed. Statuses=${statuses.join(",")}, inventory=${JSON.stringify(inventory)}.`);
    return { passed, sku, orderIds, statuses, inventory, summary: "Two concurrent sagas competed for one unit: one confirmed, one cancelled, with exactly one reserved unit and no negative stock." };
  } finally {
    const cleanup = `
import pg from "pg";
const pool = new pg.Pool({ host:process.env.DB_HOST, port:Number(process.env.DB_PORT||5432), user:process.env.DB_USER, password:process.env.DB_PASSWORD, database:"inventory_db" });
try { await pool.query("DELETE FROM reservations WHERE sku=$1", [${JSON.stringify(sku)}]); await pool.query("DELETE FROM stock WHERE sku=$1", [${JSON.stringify(sku)}]); console.log("TEMPORARY_STOCK_CLEANED"); } finally { await pool.end(); }
`;
    await remoteNodeA(cleanup).catch(() => undefined);
  }
}

async function createOrderWithId(orderId: string, sku: string, qty: number, amount: number) {
  const response = await fetch(`${ORDER_API}/checkout`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId, sku, qty, amount, customerToken: "relaymesh-semantic-lock" }),
    cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.orderId !== orderId) throw new Error(body.error ?? `Order API returned HTTP ${response.status}.`);
  return orderId;
}

export async function POST(request: NextRequest) {
  try {
    assertLocalDemo(request);
    if (actionRunning) return NextResponse.json({ error: "Another experiment is already running." }, { status: 409 });
    const body = await request.json().catch(() => null) as { action?: unknown; orderId?: unknown } | null;
    const action = body?.action as LabAction | undefined;
    const allowed: LabAction[] = ["crash-recovery", "shipping-failure", "duplicate-replay", "semantic-lock", "restore"];
    if (!action || !allowed.includes(action)) return NextResponse.json({ error: "Unsupported Fault Lab action." }, { status: 400 });
    if (action === "duplicate-replay" && (typeof body?.orderId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.orderId))) {
      return NextResponse.json({ error: "A valid completed Order UUID is required for duplicate replay." }, { status: 400 });
    }
    actionRunning = true;
    let result: unknown;
    try {
      if (action === "crash-recovery") result = await runCrashRecovery();
      else if (action === "shipping-failure") result = await runShippingFailure();
      else if (action === "duplicate-replay") result = await runDuplicateReplay(body!.orderId as string);
      else if (action === "semantic-lock") result = await runSemanticLock();
      else result = { passed: true, restored: await restoreFaults(), summary: "Temporary orchestrator/shipping overrides removed and EC2-A network queue discipline reset." };
      return NextResponse.json({ action, result }, { headers: { "Cache-Control": "no-store" } });
    } finally {
      actionRunning = false;
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Fault Lab action failed." }, { status: 500 });
  }
}
