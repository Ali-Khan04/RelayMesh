"use client";

import { useState } from "react";
import {
  Activity, AlertTriangle, ArrowLeft, CheckCircle2, Copy,
  Loader2, Network, Play, ShieldCheck, Truck, Workflow,
} from "lucide-react";

type Action = "crash-recovery" | "shipping-failure" | "duplicate-replay" | "semantic-lock" | "restore";
type RunState = { action: Action; startedAt: string; result?: any; error?: string };

const experiments: { id: Action; title: string; subtitle: string; description: string; icon: typeof Workflow; impact: string }[] = [
  { id: "crash-recovery", title: "Orchestrator crash recovery", subtitle: "EC2-A · Payment → Inventory transition", description: "Temporarily enables the built-in crash hook, submits a real checkout, verifies automatic container restart and completed saga, then restores production mode.", icon: Workflow, impact: "Creates one $12.50 test order" },
  { id: "shipping-failure", title: "Shipping failure & compensation", subtitle: "EC2-B · Shipping service", description: "Temporarily forces shipment creation to fail, submits a checkout, and verifies order cancellation, payment refund and inventory release. The shipping service is restored automatically.", icon: Truck, impact: "Creates one $12.50 charge and refund" },
  { id: "duplicate-replay", title: "50 duplicate payment replies", subtitle: "RabbitMQ · saga.replies", description: "Retrieves the original successful payment reply for a completed order and republishes 50 copies with the same message ID. Verifies inbox, payment event and gateway ledger counts.", icon: Copy, impact: "Requires a completed Order UUID" },
  { id: "semantic-lock", title: "Concurrent inventory reservation", subtitle: "EC2-B · PostgreSQL inventory", description: "Creates a temporary SKU with one unit, submits two competing checkouts, verifies one confirmation and one cancellation, then removes temporary stock records.", icon: ShieldCheck, impact: "Creates two small test orders; temporary SKU is cleaned up" },
];

function ActionButton({ title, busy, disabled = false, onClick, tone = "primary" }: { title: string; busy: boolean; disabled?: boolean; onClick: () => void; tone?: "primary" | "danger" | "neutral" }) {
  const styles = tone === "danger" ? "bg-rose-500/15 text-rose-300 border border-rose-400/20 hover:bg-rose-500/20" : tone === "neutral" ? "bg-white/[0.05] text-slate-200 border border-white/10 hover:bg-white/[0.08]" : "bg-cyan-400 text-slate-950 hover:bg-cyan-300";
  return <button onClick={onClick} disabled={busy || disabled} className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${styles}`}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}{busy ? "Running…" : title}</button>;
}

export default function FaultInjectionLabPage() {
  const [busy, setBusy] = useState<Action | null>(null);
  const [orderId, setOrderId] = useState("90e1956f-d0a0-4d78-b230-db3daa878e1a");
  const [run, setRun] = useState<RunState | null>(null);

  async function execute(action: Action) {
    const labels: Record<Action, string> = {
      "crash-recovery": "Run orchestrator crash recovery? This creates a real $12.50 AWS test order.",
      "shipping-failure": "Run shipping failure? This creates a $12.50 mock charge and compensating refund.",
      "duplicate-replay": "Replay 50 copies of the same payment reply for this completed order?",
      "semantic-lock": "Run two concurrent checkouts against a temporary one-unit SKU? Two test orders will be created.",
      restore: "Restore the orchestrator, shipping service and EC2-A traffic-control queue to their normal configuration?",
    };
    if (!window.confirm(labels[action])) return;
    const startedAt = new Date().toISOString();
    setBusy(action);
    setRun({ action, startedAt });
    try {
      const response = await fetch("/api/fault-lab", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, orderId: action === "duplicate-replay" ? orderId.trim() : undefined }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `Fault Lab returned HTTP ${response.status}`);
      setRun({ action, startedAt, result: data.result });
    } catch (error) {
      setRun({ action, startedAt, error: error instanceof Error ? error.message : "Experiment failed" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="min-h-screen bg-[#090f1b] text-slate-100">
      <div className="mx-auto max-w-[1450px] space-y-7 p-5 sm:p-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-5">
          <div>
            <a href="/" className="mb-3 inline-flex items-center gap-2 text-xs text-slate-500 hover:text-cyan-300"><ArrowLeft size={14} /> Back to Operations Dashboard</a>
            <div className="flex items-center gap-3"><div className="rounded-xl bg-cyan-400/10 p-3 text-cyan-300"><Network size={23} /></div><div><h1 className="text-2xl font-semibold tracking-tight">Fault Injection Lab</h1><p className="mt-1 text-sm text-slate-500">Run controlled distributed-systems experiments against your AWS deployment.</p></div></div>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs text-amber-200"><AlertTriangle size={14} /> Local demo controller · confirmation required</div>
        </header>

        <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4 text-xs leading-5 text-amber-100/80">
          <strong className="text-amber-200">Live AWS experiments:</strong> These actions create real test orders and temporarily restart selected services. Run them only during your demonstration window. Each fault experiment restores its temporary configuration in a cleanup step. Keep the laptop connected to the internet and your SSH key available. The control API is deliberately restricted to local Next.js development on localhost.
        </div>

        <section>
          <div className="mb-4 flex items-end justify-between gap-3"><div><h2 className="text-lg font-semibold">Live experiment controls</h2><p className="mt-1 text-xs text-slate-500">Predefined actions only · no arbitrary shell commands</p></div><span className="text-xs text-slate-500">4 experiments</span></div>
          <div className="grid gap-4 xl:grid-cols-2">
            {experiments.map((item) => {
              const Icon = item.icon;
              return <article key={item.id} className="rounded-xl border border-white/[0.07] bg-[#101827] p-5">
                <div className="flex items-start justify-between gap-3"><div className="rounded-lg bg-white/[0.05] p-2.5 text-cyan-300"><Icon size={20} /></div><span className="rounded-full border border-white/10 px-2.5 py-1 text-[10px] text-slate-400">AWS experiment</span></div>
                <h3 className="mt-4 text-base font-semibold">{item.title}</h3><p className="mt-1 text-xs text-cyan-300/80">{item.subtitle}</p><p className="mt-3 min-h-[48px] text-xs leading-5 text-slate-400">{item.description}</p><p className="mt-3 text-[11px] text-slate-500">Impact: {item.impact}</p>
                {item.id === "duplicate-replay" && <label className="mt-4 block text-xs text-slate-400">Completed Order UUID<input value={orderId} onChange={(event) => setOrderId(event.target.value)} className="mt-2 w-full rounded-lg border border-white/10 bg-[#0b1320] px-3 py-2.5 font-mono text-xs text-white outline-none focus:border-cyan-400/50" /></label>}
                <div className="mt-5"><ActionButton title="Run experiment" busy={busy === item.id} disabled={busy !== null && busy !== item.id} onClick={() => void execute(item.id)} /></div>
              </article>;
            })}
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5 lg:col-span-2">
            <h2 className="font-semibold">Latest execution evidence</h2><p className="mt-1 text-xs text-slate-500">Results returned from the AWS experiment controller.</p>
            {!run && <div className="flex h-44 flex-col items-center justify-center text-center text-slate-500"><Activity size={25} className="mb-3" /><p className="text-sm">No experiment executed in this session.</p><p className="mt-1 text-xs">Choose an experiment above to see its live evidence.</p></div>}
            {run && <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{experiments.find((item) => item.id === run.action)?.title ?? "Restore environment"}</span>{run.result?.passed ? <span className="inline-flex items-center gap-1 text-xs text-emerald-400"><CheckCircle2 size={14} /> PASS</span> : run.error ? <span className="text-xs text-rose-400">FAILED / INCOMPLETE</span> : <span className="text-xs text-amber-300">Running / verifying</span>}</div>
              <p className="text-[11px] text-slate-500">Started {new Date(run.startedAt).toLocaleString()}</p>
              {run.error && <p className="rounded-lg border border-rose-400/20 bg-rose-400/[0.05] p-3 text-xs text-rose-300">{run.error}</p>}
              {run.result && <><p className="rounded-lg border border-emerald-400/15 bg-emerald-400/[0.05] p-3 text-xs leading-5 text-emerald-200">{run.result.summary ?? "Environment restoration completed."}</p><pre className="max-h-[420px] overflow-auto rounded-lg border border-white/[0.07] bg-[#090f1b] p-3 text-[11px] leading-5 text-slate-300">{JSON.stringify(run.result, null, 2)}</pre></>}
            </div>}
          </div>
          <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5">
            <h2 className="font-semibold">Safety controls</h2><p className="mt-1 text-xs text-slate-500">Use after an interrupted experiment or before ending the demo.</p>
            <div className="mt-5 space-y-3 text-xs text-slate-400"><div className="flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-400" /> Fault flags restored after each run</div><div className="flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-400" /> Only fixed allow-listed actions</div><div className="flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-400" /> Localhost-only API controller</div><div className="flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-400" /> Per-action confirmation prompts</div></div>
            <div className="mt-6"><ActionButton title="Restore normal environment" tone="danger" busy={busy === "restore"} disabled={busy !== null && busy !== "restore"} onClick={() => void execute("restore")} /></div>
          </div>
        </section>

        <section>
          <div className="mb-4"><h2 className="text-lg font-semibold">Previously recorded network experiment</h2><p className="mt-1 text-xs text-slate-500">Actual PostgreSQL round-trip measurements from the completed 100 ms netem test.</p></div>
          <div className="grid gap-3 sm:grid-cols-3">
            {[{ label: "Baseline", value: "4.37 ms", detail: "Before injection" }, { label: "100 ms injected", value: "144.34 ms", detail: "Mean of 10 sequential queries" }, { label: "After restoration", value: "3.09 ms", detail: "Normal queue discipline restored" }].map((item) => <div key={item.label} className="rounded-xl border border-white/[0.07] bg-[#101827] p-4"><p className="text-xs text-slate-500">{item.label}</p><p className="mt-2 text-2xl font-semibold">{item.value}</p><p className="mt-1 text-[11px] text-slate-500">{item.detail}</p></div>)}
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5">
            <h2 className="font-semibold">Orchestration vs choreography</h2><p className="mt-1 text-xs text-slate-500">Previously recorded local benchmark · 1,000 requests per mode · concurrency 10.</p>
            <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="text-slate-500"><tr><th className="pb-2">Mode</th><th className="pb-2">Throughput</th><th className="pb-2">p99</th><th className="pb-2">Confirmed</th></tr></thead><tbody className="text-slate-300"><tr className="border-t border-white/[0.06]"><td className="py-3">Orchestration</td><td>12.30/s</td><td>985.09 ms</td><td>1,000/1,000</td></tr><tr className="border-t border-white/[0.06]"><td className="py-3">Choreography</td><td>15.35/s</td><td>770.16 ms</td><td>1,000/1,000</td></tr></tbody></table></div>
            <p className="mt-3 text-[11px] leading-5 text-slate-500">These are local benchmark results, not AWS production capacity measurements.</p>
          </div>
          <div className="rounded-xl border border-white/[0.07] bg-[#101827] p-5">
            <h2 className="font-semibold">Assignment performance targets</h2><p className="mt-1 text-xs text-slate-500">Targets are shown separately from verified results.</p>
            <div className="mt-4 space-y-3">{[{ label: "2,000 checkouts / second", status: "Not yet certified" }, { label: "p99 checkout latency below 400 ms", status: "Not yet certified" }, { label: "Zero double charges / oversold units across 1M orders", status: "Not yet certified" }].map((item) => <div key={item.label} className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3 last:border-0"><span className="text-xs text-slate-300">{item.label}</span><span className="rounded-full border border-amber-400/20 bg-amber-400/[0.05] px-2.5 py-1 text-[10px] text-amber-300">{item.status}</span></div>)}</div>
            <p className="mt-3 text-[11px] leading-5 text-slate-500">Do not present these targets as achieved. The recorded benchmark is far below 2,000/s and above the 400 ms p99 threshold.</p>
          </div>
        </section>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-5 text-[11px] text-slate-600"><span>RelayMesh · Fault Injection Lab</span><a href="/" className="text-cyan-300 hover:text-cyan-200">Return to dashboard</a></footer>
      </div>
    </main>
  );
}
