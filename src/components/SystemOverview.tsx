import { useEffect, useState } from "react";
import { useHouse, useStore } from "../store/useStore";
import type { HouseLayout } from "../data/world";
import { AGENT_HEX, type AgentStatus } from "../types";
import { STATUS_META, statusHex } from "../lib/meta";
import { cn } from "../lib/utils";
import { fetchMetrics, type RuntimeMetrics } from "../lib/backend";

const statusLabel = (s: string) => STATUS_META[s as AgentStatus]?.label ?? s;

function toPct(L: HouseLayout, x: number, z: number) {
  return {
    left: `${((x - L.bounds.minX) / L.width) * 100}%`,
    top: `${((z - L.bounds.minZ) / L.depth) * 100}%`,
  };
}

function fmtUptime(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

export function SystemOverview() {
  const agents = useStore((s) => s.agents);
  const selectedAgentId = useStore((s) => s.selectedAgentId);
  const selectAgent = useStore((s) => s.selectAgent);
  const backendOnline = useStore((s) => s.backendOnline);
  // La minimappa segue la casa: con le ali si allarga.
  const layout = useHouse();

  const active = agents.filter((a) => a.status !== "idle").length;

  const statusCounts = agents.reduce<Record<string, number>>((acc, a) => {
    acc[a.status] = (acc[a.status] ?? 0) + 1;
    return acc;
  }, {});

  const avgEnergy = agents.length
    ? Math.round(agents.reduce((s, a) => s + (a.energy ?? 100), 0) / agents.length)
    : 100;

  // Poll runtime metrics while the backend is online (defensive: ignore failures).
  const [metrics, setMetrics] = useState<RuntimeMetrics | null>(null);
  useEffect(() => {
    if (!backendOnline) {
      setMetrics(null);
      return;
    }
    let alive = true;
    const tick = () => void fetchMetrics().then((m) => alive && setMetrics(m));
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [backendOnline]);

  return (
    <div className="border-b border-line p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-mut">
          Panoramica sistema
        </span>
      </div>

      <div
        className="relative w-full overflow-hidden rounded-lg border border-line bg-gradient-to-br from-ink-850 to-ink-900"
        style={{ aspectRatio: `${layout.width} / ${layout.depth}` }}
      >
        {/* zones */}
        {layout.zones.map((z) => {
          const p = toPct(layout, z.position[0], z.position[1]);
          return (
            <div
              key={z.id}
              title={z.label}
              className="absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-sm border border-slate-500/30 bg-slate-500/10"
              style={p}
            />
          );
        })}

        {/* agents */}
        {agents.map((a) => {
          const [x, z] = a.target ?? a.position;
          const p = toPct(layout, x, z);
          const selected = a.id === selectedAgentId;
          return (
            <button
              key={a.id}
              title={a.name}
              aria-label={`Seleziona ${a.name}`}
              onClick={() => selectAgent(a.id)}
              // Area cliccabile 24×24 (WCAG 2.5.8) attorno al pallino da 12px che si vede.
              className="group absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
              style={p}
            >
              <span
                aria-hidden
                className={cn(
                  "h-3 w-3 rounded-full ring-2 transition-transform group-hover:scale-125",
                  selected ? "ring-white" : "ring-black/30",
                )}
                style={{ background: AGENT_HEX[a.color] }}
              />
            </button>
          );
        })}
      </div>

      {/* status distribution bar */}
      {agents.length > 0 && (
        <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full" title="Distribuzione stati">
          {Object.entries(statusCounts).map(([status, count]) => (
            <div
              key={status}
              className="transition-all"
              style={{
                width: `${(count / agents.length) * 100}%`,
                background: statusHex(status),
              }}
              title={`${statusLabel(status)}: ${count}`}
            />
          ))}
        </div>
      )}

      <div className="mt-2 flex items-center justify-between text-[11px] text-mut">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-emerald-400" />
          {active} / {agents.length} attivi
        </span>
        <span className="font-mono" title="Energia media">
          ⚡ {avgEnergy}%
        </span>
      </div>

      {/* per-status quick count */}
      {agents.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-mut">
          {Object.entries(statusCounts).map(([status, count]) => (
            <span key={status} className="flex items-center gap-0.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: statusHex(status) }} />
              {count} {statusLabel(status)}
            </span>
          ))}
        </div>
      )}

      {metrics && (
        <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-mut">
          <span title="Task completati / avviati">✔ {metrics.tasksCompleted}/{metrics.tasksStarted}</span>
          <span title="Token totali usati">{(metrics.lifetime?.tokens ?? 0) > 0 ? `⬡ ${((metrics.lifetime!.tokens) / 1000).toFixed(1)}k tok` : ""}</span>
          <span title="Errori" className={cn(metrics.errors > 0 && "text-rose-400")}>⚠ {metrics.errors}</span>
          {(metrics.peakClients ?? 0) > 0 && (
            <span title="Viste connesse ora · picco">👁 {metrics.clients}·{metrics.peakClients}</span>
          )}
          <span title="Uptime runtime">↑ {fmtUptime(metrics.uptimeSec)}</span>
        </div>
      )}
    </div>
  );
}
