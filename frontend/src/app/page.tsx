"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, Bell, Boxes, CheckCircle2,
  ChevronDown, CircleDollarSign, Clock3, CreditCard, Database, ExternalLink,
  GitBranch, LayoutDashboard, Loader2, Network, Package, RefreshCw, Search,
  Server, ShieldCheck, Truck, Workflow, Zap, XCircle,
} from "lucide-react";
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

type Service = {
  id: string; name: string; host: string;
  status: "healthy" | "unhealthy" | "unreachable";
  latencyMs: number; detail: string;
};
type HealthData = {
  checkedAt: string; healthyCount: number; total: number;
  overallStatus: "healthy" | "degraded" | "unreachable"; services: Service[];
};
type MetricsData = {
  checkedAt: string; healthyTargets: number; totalTargets: number;
  targets: { job: string; instance: string; up: boolean }[];
  memory: { job: string; instance: string; bytes: number }[];
  heap: { job: string; bytes: number }[]; totalMemoryBytes: number;
};
type TrackedOrder = {
  orderId: string; status: string; sku: string; qty: number; amount: number;
  createdAt?: string;
};

type SagaTraceData = {
  traceId: string;
  spanCount: number;
  services: string[];
  jaegerUrl: string;
  spans: { spanId: string; service: string; operation: string; event: string; durationMs: number; startedAt: string; status: string; }[];
};

const serviceMeta = [
  { id: "order", icon: Package, color: "text-blue-400" },
  { id: "orchestrator", icon: Workflow, color: "text-violet-400" },
  { id: "payment", icon: CreditCard, color: "text-emerald-400" },
  { id: "inventory", icon: Boxes, color: "text-amber-400" },
  { id: "shipping", icon: Truck, color: "text-cyan-400" },
  { id: "mock_gateway", icon: CircleDollarSign, color: "text-pink-400" },
];
const jobNames: Record<string, string> = {
  order: "Order", orchestrator: "Orchestrator", payment: "Payment",
  inventory: "Inventory", shipping: "Shipping", "mock-gateway": "Gateway",
};

function StatusDot({ status }: { status: string }) {
  const color = status === "healthy" || status === "up" ? "bg-emerald-400" : status === "unhealthy" ? "bg-amber-400" : "bg-rose-400";
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} />;
}

function MetricCard({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: ReactNode }) {
  return <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5">
    <div className="flex items-center justify-between"><p className="text-sm text-slate-400">{label}</p><div className="rounded-lg bg-white/[0.05] p-2 text-slate-300">{icon}</div></div>
    <div className="mt-5"><h3 className="text-3xl font-semibold tracking-tight">{value}</h3><p className="mt-2 text-xs text-slate-500">{detail}</p></div>
  </div>;
}

function SectionHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="mb-5"><h2 className="text-base font-semibold text-white">{title}</h2><p className="mt-1 text-xs text-slate-500">{subtitle}</p></div>;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    CONFIRMED: "border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
    COMPLETED: "border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
    PENDING: "border-amber-400/20 bg-amber-400/10 text-amber-300",
    CANCELLED: "border-rose-400/20 bg-rose-400/10 text-rose-300",
  };
  return <span className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${styles[status] ?? "border-slate-500/20 bg-slate-500/10 text-slate-300"}`}>{status}</span>;
}

export default function Home() {
  const [health, setHealth] = useState<HealthData | null>(null);
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [healthError, setHealthError] = useState("");
  const [metricsError, setMetricsError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [sku, setSku] = useState("SKU-001");
  const [qty, setQty] = useState("1");
  const [amount, setAmount] = useState("12.50");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [recentOrders, setRecentOrders] = useState<TrackedOrder[]>([]);
  const [lookupId, setLookupId] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [traceOrderId, setTraceOrderId] = useState("");
  const [traceBusy, setTraceBusy] = useState(false);
  const [traceError, setTraceError] = useState("");
  const [traceData, setTraceData] = useState<SagaTraceData | null>(null);

  const refreshHealth = useCallback(async () => {
    try {
      const response = await fetch("/api/services", { cache: "no-store" });
      if (!response.ok) throw new Error(`Health API returned ${response.status}`);
      setHealth(await response.json() as HealthData);
      setHealthError("");
    } catch {
      setHealthError("Health checks unavailable. Check the SSH tunnels.");
    }
  }, []);

  const refreshMetrics = useCallback(async () => {
    try {
      const response = await fetch("/api/metrics", { cache: "no-store" });
      if (!response.ok) throw new Error(`Prometheus returned HTTP ${response.status}`);
      setMetrics(await response.json() as MetricsData);
      setMetricsError("");
    } catch {
      setMetricsError("Prometheus metrics unavailable. Check EC2-C access.");
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refreshHealth(), refreshMetrics()]);
    setRefreshing(false);
  }, [refreshHealth, refreshMetrics]);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 10000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const pendingIds = useMemo(
    () => recentOrders.filter((order) => order.status === "PENDING").map((order) => order.orderId).join(","),
    [recentOrders],
  );

  useEffect(() => {
    if (!pendingIds) return;
    const ids = pendingIds.split(",");
    const poll = async () => {
      const updates = await Promise.all(ids.map(async (id) => {
        try {
          const response = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
          if (!response.ok) return null;
          const order = await response.json();
          return { orderId: id, status: order.status as string };
        } catch { return null; }
      }));
      setRecentOrders((current) => current.map((order) => {
        const update = updates.find((item) => item?.orderId === order.orderId);
        return update && update.status !== order.status ? { ...order, status: update.status } : order;
      }));
    };
    const timer = window.setInterval(() => void poll(), 2500);
    void poll();
    return () => window.clearInterval(timer);
  }, [pendingIds]);

  const avgProbe = health?.services.length
    ? health.services.reduce((sum, item) => sum + item.latencyMs, 0) / health.services.length
    : null;
  const memoryMb = metrics ? metrics.totalMemoryBytes / 1024 / 1024 : null;
  const memoryChart = metrics?.memory.map((item) => ({
    service: jobNames[item.job] ?? item.job,
    memory: Number((item.bytes / 1024 / 1024).toFixed(1)),
  })) ?? [];

  async function submitCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCheckoutBusy(true);
    setCheckoutError("");
    try {
      const response = await fetch("/api/checkout", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku, qty: Number(qty), amount: Number(amount), customerToken: "demo-token" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Checkout failed");
      const order: TrackedOrder = {
        orderId: data.orderId, status: data.status, sku, qty: Number(qty), amount: Number(amount),
      };
      setRecentOrders((current) => [order, ...current.filter((item) => item.orderId !== order.orderId)].slice(0, 6));
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Checkout failed");
    } finally {
      setCheckoutBusy(false);
    }
  }

  async function lookupOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLookupBusy(true);
    setLookupError("");
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(lookupId.trim())}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Order lookup failed");
      const order: TrackedOrder = {
        orderId: data.order_id, status: data.status, sku: data.sku,
        qty: Number(data.qty), amount: Number(data.amount), createdAt: data.created_at,
      };
      setRecentOrders((current) => [order, ...current.filter((item) => item.orderId !== order.orderId)].slice(0, 6));
      setLookupId("");
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : "Order lookup failed");
    } finally {
      setLookupBusy(false);
    }
  }

  async function searchSagaTrace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTraceBusy(true);
    setTraceError("");
    setTraceData(null);
    try {
      const response = await fetch(`/api/traces?orderId=${encodeURIComponent(traceOrderId.trim())}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Trace lookup failed");
      if (!data.traces?.length) throw new Error("No sampled Jaeger trace found for this order in the last 24 hours.");
      setTraceData(data.traces[0] as SagaTraceData);
    } catch (error) {
      setTraceError(error instanceof Error ? error.message : "Trace lookup failed");
    } finally {
      setTraceBusy(false);
    }
  }

  const overall = health?.overallStatus ?? "checking";
  const overallText = health ? `${health.healthyCount}/${health.total} services healthy` : healthError ? "Health checks unavailable" : "Checking AWS services";

  return (
    <main className="min-h-screen bg-[#090f1b] text-slate-100">
      <div className="flex min-h-screen">
        <aside className="hidden w-64 shrink-0 border-r border-white/[0.07] bg-[#0c1422] lg:flex lg:flex-col">
          <div className="flex h-20 items-center gap-3 border-b border-white/[0.07] px-6">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-400 text-slate-950"><Network size={21} strokeWidth={2.5} /></div>
            <div><h1 className="text-lg font-bold tracking-wide">RelayMesh</h1><p className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Saga Infrastructure</p></div>
          </div>
          <div className="px-4 pt-7">
            <p className="mb-3 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-600">Workspace</p>
            <a href="#overview" className="flex items-center gap-3 rounded-lg border border-cyan-400/10 bg-cyan-400/10 px-3 py-3 text-sm font-medium text-cyan-300"><LayoutDashboard size={17} />Overview</a>
            <a href="#services" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><Server size={17} />Services</a>
            <a href="#checkout" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><Package size={17} />Checkout</a>
            <a href="#activity" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><Activity size={17} />Order Activity</a>
            <a href="#observability" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><GitBranch size={17} />Observability</a>
            <a href="/fault-lab" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-cyan-300 hover:bg-cyan-400/[0.07]"><Zap size={17} />Fault Injection Lab</a>
          </div>
          <div className="px-4 pt-8"><p className="mb-3 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-600">Infrastructure</p>
            <a href="#infrastructure" className="flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><Database size={17} />Databases & Broker</a>
            <a href="#observability" className="mt-1 flex items-center gap-3 rounded-lg px-3 py-3 text-sm text-slate-400 hover:bg-white/[0.04] hover:text-white"><ShieldCheck size={17} />Reliability</a>
          </div>
          <div className="mt-auto border-t border-white/[0.07] p-4"><div className="flex items-center gap-3 rounded-lg px-2 py-3"><div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold">RM</div><div><p className="text-sm font-medium">RelayMesh Admin</p><p className="text-xs text-slate-500">Infrastructure operator</p></div></div></div>
        </aside>

        <section className="min-w-0 flex-1">
          <header className="flex h-20 items-center justify-between border-b border-white/[0.07] px-5 sm:px-8">
            <div><p className="text-xs text-slate-500">Workspace / Overview</p><h2 className="mt-1 text-lg font-semibold">Operations Dashboard</h2></div>
            <div className="flex items-center gap-3">
              <button onClick={() => void refreshAll()} className="flex items-center gap-2 rounded-lg border border-white/[0.08] px-3 py-2 text-xs text-slate-300 hover:bg-white/[0.05]" disabled={refreshing}><RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />Refresh</button>
              <a href="http://18.208.106.140:16686" target="_blank" rel="noreferrer" aria-label="Open Jaeger" className="rounded-lg border border-white/[0.08] p-2.5 text-slate-400 hover:text-white"><Bell size={17} /></a>
              <div className="hidden items-center gap-2 rounded-lg border border-white/[0.08] px-3 py-2 text-xs text-slate-300 sm:flex"><StatusDot status={overall} />AWS Production</div>
            </div>
          </header>

          <div className="mx-auto max-w-[1600px] space-y-8 p-5 sm:p-8" id="overview">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div><h2 className="text-2xl font-semibold tracking-tight">System Overview</h2><p className="mt-1 text-sm text-slate-500">Live health, transaction controls, and infrastructure telemetry.</p></div>
              <div className={`flex items-center gap-2 rounded-full border px-3 py-2 text-xs ${overall === "healthy" ? "border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-300" : overall === "degraded" ? "border-amber-400/20 bg-amber-400/[0.06] text-amber-300" : "border-rose-400/20 bg-rose-400/[0.06] text-rose-300"}`}><StatusDot status={overall} />{overallText}</div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard label="Application Services" value={health ? `${health.healthyCount}/${health.total}` : "—"} detail={healthError || (health ? "Live /health endpoint checks" : "Checking AWS services")} icon={<Server size={18} />} />
              <MetricCard label="Prometheus Targets" value={metrics ? `${metrics.healthyTargets}/${metrics.totalTargets}` : "—"} detail={metricsError || (metrics ? "Latest scrape target status" : "Connecting to Prometheus")} icon={<Activity size={18} />} />
              <MetricCard label="Process Memory" value={memoryMb === null ? "—" : `${memoryMb.toFixed(1)} MB`} detail={metrics ? "Combined RSS across scraped services" : metricsError || "Waiting for metrics"} icon={<Database size={18} />} />
              <MetricCard label="Average Probe RTT" value={avgProbe === null ? "—" : `${avgProbe.toFixed(1)} ms`} detail="Local Next.js → SSH tunnel → AWS" icon={<Clock3 size={18} />} />
            </div>

            <div className="grid gap-6 xl:grid-cols-3">
              <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5 xl:col-span-2" id="services">
                <div className="mb-6 flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Application Service Health</h3><p className="mt-1 text-xs text-slate-500">Live checks refreshed every 10 seconds</p></div><span className="text-xs text-slate-500">{health ? `Checked ${new Date(health.checkedAt).toLocaleTimeString()}` : "Waiting for first check"}</span></div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {serviceMeta.map((meta) => {
                    const service = health?.services.find((item) => item.id === meta.id);
                    const Icon = meta.icon;
                    return <div key={meta.id} className="rounded-lg border border-white/[0.06] bg-[#0b1320] p-4">
                      <div className="flex items-center justify-between"><div className={`rounded-lg bg-white/[0.05] p-2 ${meta.color}`}><Icon size={18} /></div><span className={`flex items-center gap-2 text-xs ${service?.status === "healthy" ? "text-emerald-400" : service?.status === "unhealthy" ? "text-amber-400" : "text-rose-400"}`}><StatusDot status={service?.status ?? "checking"} />{service?.status ?? "checking"}</span></div>
                      <div className="mt-4"><p className="text-sm font-medium">{service?.name ?? meta.id}</p><p className="mt-1 text-xs text-slate-500">{service?.host ?? "—"}</p><p className="mt-3 text-[11px] text-slate-400">Probe RTT · {service ? `${service.latencyMs.toFixed(1)} ms` : "—"}</p></div>
                    </div>;
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5" id="checkout">
                <SectionHeading title="Checkout Simulator" subtitle="Submit a real order to the AWS Saga system" />
                <form onSubmit={submitCheckout} className="space-y-4">
                  <label className="block text-xs text-slate-400">SKU<input value={sku} onChange={(e) => setSku(e.target.value)} required className="mt-2 w-full rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50" /></label>
                  <div className="grid grid-cols-2 gap-3"><label className="block text-xs text-slate-400">Quantity<input type="number" min="1" step="1" value={qty} onChange={(e) => setQty(e.target.value)} required className="mt-2 w-full rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50" /></label><label className="block text-xs text-slate-400">Amount (USD)<input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required className="mt-2 w-full rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2.5 text-sm text-white outline-none focus:border-cyan-400/50" /></label></div>
                  <button disabled={checkoutBusy} className="flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-60">{checkoutBusy ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />} {checkoutBusy ? "Submitting order…" : "Place checkout"}</button>
                  {checkoutError && <p className="text-xs text-rose-400">{checkoutError}</p>}
                </form>
                <div className="mt-6 border-t border-white/[0.07] pt-5"><p className="mb-3 text-xs font-medium text-slate-300">Track an existing order</p><form onSubmit={lookupOrder} className="flex gap-2"><input value={lookupId} onChange={(e) => setLookupId(e.target.value)} placeholder="Order UUID" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2 text-xs text-white outline-none focus:border-cyan-400/50" /><button disabled={lookupBusy || !lookupId.trim()} className="rounded-lg border border-white/10 px-3 text-xs text-slate-300 hover:bg-white/[0.05] disabled:opacity-50">{lookupBusy ? "…" : <Search size={15} />}</button></form>{lookupError && <p className="mt-2 text-xs text-rose-400">{lookupError}</p>}</div>
              </div>
            </div>

            <div className="grid gap-6 xl:grid-cols-3">
              <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5 xl:col-span-2" id="observability">
                <div className="mb-6 flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">Process Memory by Service</h3><p className="mt-1 text-xs text-slate-500">Live Prometheus process RSS · MiB</p></div><span className="text-xs text-slate-500">{metrics ? `Scraped ${new Date(metrics.checkedAt).toLocaleTimeString()}` : "Prometheus metrics"}</span></div>
                {memoryChart.length ? <div className="h-[260px] w-full"><ResponsiveContainer width="100%" height="100%"><BarChart data={memoryChart}><CartesianGrid stroke="#263244" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="service" tick={{ fill: "#94a3b8", fontSize: 11 }} axisLine={false} tickLine={false} /><YAxis tick={{ fill: "#64748b", fontSize: 11 }} axisLine={false} tickLine={false} /><Tooltip contentStyle={{ background: "#111c2c", border: "1px solid #27364a", borderRadius: 10, color: "#fff" }} formatter={(value) => [`${value} MiB`, "RSS"]} /><Bar dataKey="memory" fill="#22d3ee" radius={[5, 5, 0, 0]} /></BarChart></ResponsiveContainer></div> : <div className="flex h-[260px] items-center justify-center text-sm text-slate-500">{metricsError || "Waiting for Prometheus process metrics…"}</div>}
                <div className="mt-4 flex flex-wrap gap-3"><a href="http://18.208.106.140:9090" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-cyan-300 hover:text-cyan-200">Prometheus <ExternalLink size={12} /></a><a href="http://18.208.106.140:3000" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-cyan-300 hover:text-cyan-200">Grafana <ExternalLink size={12} /></a><a href="http://18.208.106.140:16686" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-cyan-300 hover:text-cyan-200">Jaeger <ExternalLink size={12} /></a></div>
              </div>

              <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5" id="activity"><SectionHeading title="Recent Orders" subtitle="Orders submitted or looked up in this browser session" />
                {recentOrders.length ? <div className="space-y-4">{recentOrders.map((order) => <div key={order.orderId} className="border-b border-white/[0.06] pb-3 last:border-0"><div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">{order.sku} × {order.qty}</span><StatusBadge status={order.status} /></div><p className="mt-1 break-all font-mono text-[10px] text-slate-500">{order.orderId}</p><p className="mt-1 text-xs text-slate-400">${order.amount.toFixed(2)}</p></div>)}</div> : <div className="flex h-40 flex-col items-center justify-center text-center"><Package className="mb-3 text-slate-600" size={25} /><p className="text-sm text-slate-400">No orders in this session</p><p className="mt-1 text-xs text-slate-600">Submit a checkout to see its progress here.</p></div>}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5" id="saga-traces">
              <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
                <div><h3 className="font-semibold">Saga Trace Explorer</h3><p className="mt-1 text-xs text-slate-500">Find the distributed trace for an order across participating services.</p></div>
                {traceData && <a href={traceData.jaegerUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-cyan-300 hover:text-cyan-200">Open full trace in Jaeger <ExternalLink size={12} /></a>}
              </div>
              <form onSubmit={searchSagaTrace} className="flex flex-col gap-2 sm:flex-row">
                <input value={traceOrderId} onChange={(e) => setTraceOrderId(e.target.value)} placeholder="Paste an order UUID" required className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2.5 text-xs text-white outline-none focus:border-cyan-400/50" />
                <button disabled={traceBusy || !traceOrderId.trim()} className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 py-2.5 text-xs font-semibold text-slate-950 disabled:opacity-50">{traceBusy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />} Find trace</button>
              </form>
              {traceError && <p className="mt-3 text-xs text-rose-400">{traceError}</p>}
              {traceData && <div className="mt-5">
                <div className="mb-4 flex flex-wrap gap-2 text-xs text-slate-400"><span className="rounded-md bg-white/[0.05] px-2.5 py-1">{traceData.spanCount} spans</span><span className="rounded-md bg-white/[0.05] px-2.5 py-1">{traceData.services.length} services</span><span className="rounded-md bg-white/[0.05] px-2.5 py-1 font-mono">{traceData.traceId}</span></div>
                <div className="space-y-2">{traceData.spans.map((span, index) => <div key={span.spanId} className="flex flex-col gap-2 rounded-lg border border-white/[0.06] bg-[#0b1320] p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3"><div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cyan-400/10 text-xs text-cyan-300">{index + 1}</div><div className="min-w-0"><p className="text-xs font-medium text-slate-200">{span.service} <span className="text-slate-500">/ {span.operation}</span></p><p className="mt-1 truncate text-[10px] text-slate-500">{span.event || "Distributed span"} · {new Date(span.startedAt).toLocaleTimeString()}</p></div></div>
                  <div className="flex shrink-0 items-center gap-3 pl-10 text-[11px]"><span className={span.status === "ERROR" ? "text-rose-400" : "text-emerald-400"}>{span.status}</span><span className="text-slate-400">{span.durationMs.toFixed(2)} ms</span></div>
                </div>)}</div>
              </div>}
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5" id="infrastructure"><SectionHeading title="Infrastructure Overview" subtitle="Three-node AWS deployment across two availability zones" />
              <div className="grid gap-4 md:grid-cols-3">
                {[{ name: "EC2-A", role: "Order · Orchestrator · Payment", ip: "10.20.1.10", az: "us-east-1a" }, { name: "EC2-B", role: "Inventory · Shipping · Gateway", ip: "10.20.1.11", az: "us-east-1a" }, { name: "EC2-C", role: "PostgreSQL · RabbitMQ · Prometheus · Grafana · Jaeger", ip: "10.20.2.20", az: "us-east-1b" }].map((node) => <div key={node.name} className="rounded-lg border border-white/[0.06] bg-[#0b1320] p-4"><div className="flex items-center gap-2 text-cyan-400"><Server size={17} /><span className="text-sm font-medium text-white">{node.name}</span></div><p className="mt-3 text-xs text-slate-400">{node.role}</p><p className="mt-2 text-[11px] text-slate-600">{node.ip} · {node.az}</p></div>)}
              </div>
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-5 text-[11px] text-slate-600"><span>RelayMesh · Distributed Saga Orchestration</span><span className="flex items-center gap-2"><ShieldCheck size={13} />Live AWS integrations · Auto-refresh 10s</span></footer>
          </div>
        </section>
      </div>
    </main>
  );
}
