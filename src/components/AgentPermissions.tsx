import { useEffect, useRef, useState } from "react";
import { ShieldQuestion } from "lucide-react";
import { useStore } from "../store/useStore";
import { backendEnabled } from "../lib/backend";
import { canAssign } from "../lib/roleUi";
import { cn } from "../lib/utils";
import {
  answerPermissionRemote,
  changeNote,
  fetchAgentPermissions,
  MODE_LABEL,
  refreshPendingPermissions,
  setPermissionRemote,
  setWriteScopeRemote,
  usePermissionRequests,
  type AgentPermissions,
  type PermDecision,
  type PermMode,
  type WriteScope,
} from "../lib/permissions";
import { DOC_PATHS, linesOf, mergeLines, TEST_PATHS } from "../lib/writeScope";
import { RepoPathPicker, type ScopeList } from "./RepoPathPicker";

const MODES: PermMode[] = ["allow", "ask", "off"];

/** Ritrova le richieste in attesa quando il runtime si collega (montato nella barra in basso). */
export function usePendingPermissionsSync(): void {
  const online = useStore((s) => s.backendOnline);
  useEffect(() => {
    if (backendEnabled && online) void refreshPendingPermissions();
  }, [online]);
}

/** L'agente chiede il permesso: una persona sceglie una volta, sempre o no. */
export function PermissionPrompt({ agentId }: { agentId: string }) {
  const req = usePermissionRequests((s) => s.pending[agentId]);
  const viewerRole = useStore((s) => s.viewerRole);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  // Il riquadro sta in fondo alla scheda: il badge della barra lo porta in vista.
  const reqId = req?.id;
  useEffect(() => {
    if (reqId) boxRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [reqId]);
  if (!req) return null;
  const answer = (d: PermDecision) => {
    setBusy(true);
    setErr("");
    answerPermissionRemote(agentId, req.id, d)
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div ref={boxRef} className="mt-3 rounded-lg border border-amber-400/40 bg-amber-400/5 p-2.5" data-testid="permission-prompt">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
        <ShieldQuestion size={13} /> {req.agentName} chiede il permesso: {req.groupLabel}
      </div>
      <p className="mt-1 break-all font-mono text-[11px] text-slate-300">{req.detail}</p>
      {canAssign(viewerRole) ? (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button disabled={busy} onClick={() => answer("once")} className="btn btn-primary text-[11px]">Approva una volta</button>
          <button
            disabled={busy}
            onClick={() => answer("task")}
            className="btn text-[11px]"
            title="Vale solo per questo task, anche fuori dai percorsi. I file della CI chiedono sempre."
          >
            Approva per questo task
          </button>
          <button
            disabled={busy}
            onClick={() => answer("always")}
            className="btn text-[11px]"
            title={`Il gruppo «${req.groupLabel}» diventa Consentito per questo agente`}
          >
            Approva sempre
          </button>
          <button disabled={busy} onClick={() => answer("deny")} className="btn text-[11px]">Nega</button>
        </div>
      ) : (
        <p className="mt-1 text-[11px] text-slate-400">👁 Sola lettura: decide un editor o l'owner.</p>
      )}
      {err && <p className="mt-1 text-[11px] text-rose-400">{err}</p>}
    </div>
  );
}

/** I sette gruppi con le tre posizioni, nella scheda dell'agente. */
export function AgentPermissionsBox({ agentId }: { agentId: string }) {
  const viewerRole = useStore((s) => s.viewerRole);
  const pending = usePermissionRequests((s) => s.pending[agentId]);
  const [data, setData] = useState<AgentPermissions | null>(null);
  const [err, setErr] = useState("");
  // Si rilegge anche quando una richiesta si chiude (un «Approva sempre» cambia un gruppo).
  useEffect(() => {
    let alive = true;
    fetchAgentPermissions(agentId)
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [agentId, pending]);
  if (!data) return err ? <p className="mt-2 text-[11px] text-rose-400">Permessi: {err}</p> : null;

  const change = (group: string, mode: PermMode) => {
    setErr("");
    setData({ ...data, perms: { ...data.perms, [group]: mode } });
    setPermissionRemote(agentId, group, mode)
      .then(() => fetchAgentPermissions(agentId).then(setData))
      .catch((e: Error) => setErr(e.message));
  };
  const editable = canAssign(viewerRole);

  return (
    <details className="mt-2 rounded-lg border border-line bg-ink-850/60" data-testid="agent-permissions">
      <summary className="flex cursor-pointer select-none items-center justify-between px-2.5 py-2 text-[11px] font-medium text-mut hover:text-slate-200">
        <span>Permessi</span>
        <span className="text-[10px] opacity-60">per gruppo di strumenti</span>
      </summary>
      <div className="space-y-1 px-2.5 pb-2.5">
        {data.groups.map((g) => {
          const mode = data.perms[g.id] ?? "ask";
          const row = (
            <div key={g.id} className="flex items-center justify-between gap-2" title={changeNote(data.changes.find((c) => c.group === g.id))}>
              <span className="min-w-0 truncate text-[11px] text-slate-300">{g.label}</span>
              <div className="flex shrink-0 overflow-hidden rounded-md border border-line">
                {MODES.map((m) => (
                  <button
                    key={m}
                    disabled={!editable}
                    onClick={() => mode !== m && change(g.id, m)}
                    className={cn(
                      "px-1.5 py-0.5 text-[10px]",
                      mode === m
                        ? m === "allow" ? "bg-emerald-500/25 text-emerald-200" : m === "off" ? "bg-rose-500/25 text-rose-200" : "bg-amber-400/20 text-amber-200"
                        : "text-mut hover:text-slate-200",
                    )}
                  >
                    {MODE_LABEL[m]}
                  </button>
                ))}
              </div>
            </div>
          );
          // percorsi di scrittura (design 29/11), solo se il runtime li conosce
          if (g.id !== "write" || !data.writeScope) return row;
          return (
            <div key={g.id}>
              {row}
              <WriteScopeEditor
                agentId={agentId}
                scope={data.writeScope}
                editable={editable}
                onSaved={(writeScope) => setData((d) => (d ? { ...d, writeScope } : d))}
              />
            </div>
          );
        })}
        <p className="pt-1 text-[10px] leading-snug text-mut">
          Chiedi prima: l'agente si ferma finché una persona decide. Spento: lo strumento non gli viene nemmeno offerto. Il
          server ricorda chi ha cambiato ogni gruppo (passa il mouse sulla riga).
        </p>
        {err && <p className="text-[11px] text-rose-400">{err}</p>}
      </div>
    </details>
  );
}

function scopeNote(s: WriteScope): string {
  if (!s.updatedAt) return "Mai cambiati: nessun limite.";
  const when = new Date(s.updatedAt).toLocaleString([], { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `Cambiato da ${s.updatedBy || "?"}, ${when}`;
}

/**
 * Dove l'agente può scrivere o eliminare file (design 29/11): due elenchi, una riga per
 * percorso. Fuori dai percorsi permessi l'agente chiede prima; lo fa rispettare il server.
 */
function WriteScopeEditor({
  agentId,
  scope,
  editable,
  onSaved,
}: {
  agentId: string;
  scope: WriteScope;
  editable: boolean;
  onSaved: (s: WriteScope) => void;
}) {
  const [allow, setAllow] = useState(scope.allow.join("\n"));
  const [deny, setDeny] = useState(scope.deny.join("\n"));
  const [picker, setPicker] = useState<ScopeList | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  // Salvati altrove (o ricaricati): il campo segue il server.
  // Dipende dal testo, non dagli array: una rilettura uguale non cancella le modifiche in corso.
  const savedAllow = scope.allow.join("\n");
  const savedDeny = scope.deny.join("\n");
  useEffect(() => {
    setAllow(savedAllow);
    setDeny(savedDeny);
  }, [savedAllow, savedDeny]);

  const dirty = linesOf(allow).join("\n") !== savedAllow || linesOf(deny).join("\n") !== savedDeny;
  const save = () => {
    setBusy(true);
    setErr("");
    setWriteScopeRemote(agentId, linesOf(allow), linesOf(deny))
      .then((s) => {
        onSaved(s);
        setSaved(true);
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  const field = "w-full resize-y rounded-md border border-line bg-ink-800 px-2 py-1 font-mono text-[11px] leading-snug text-slate-200 outline-hidden placeholder:text-mut focus:border-brand/50 disabled:opacity-70";

  return (
    <div className="mb-1 mt-1 space-y-1.5 border-l border-line pl-2" data-testid="write-scope">
      <label className="block">
        <span className="mb-0.5 block text-[10px] text-mut">Solo in questi percorsi (vuoto = ovunque)</span>
        <textarea
          value={allow}
          disabled={!editable}
          onChange={(e) => {
            setAllow(e.target.value);
            setSaved(false);
          }}
          rows={2}
          placeholder="docs/"
          className={field}
          aria-label="Solo in questi percorsi"
        />
      </label>
      <label className="block">
        <span className="mb-0.5 block text-[10px] text-mut">Mai in questi percorsi</span>
        <textarea
          value={deny}
          disabled={!editable}
          onChange={(e) => {
            setDeny(e.target.value);
            setSaved(false);
          }}
          rows={2}
          placeholder="README.md"
          className={field}
          aria-label="Mai in questi percorsi"
        />
      </label>
      {editable && (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="btn h-6 px-2 text-[10px]" onClick={() => (setAllow(TEST_PATHS.join("\n")), setSaved(false))}>
            Solo file di test
          </button>
          <button type="button" className="btn h-6 px-2 text-[10px]" onClick={() => (setAllow(DOC_PATHS.join("\n")), setSaved(false))}>
            Solo documentazione
          </button>
          <button type="button" className="btn h-6 px-2 text-[10px]" onClick={() => setPicker("allow")}>
            Scegli dalla repo…
          </button>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-mut">{saved && !dirty ? "Salvato: vale subito." : scopeNote(scope)}</span>
        {editable && (
          <button type="button" disabled={busy || !dirty} onClick={save} className="btn btn-primary h-6 px-2 text-[10px]">
            Salva
          </button>
        )}
      </div>
      <p className="text-[10px] leading-snug text-mut">
        Una riga per percorso: <code>cartella/</code> = tutto dentro, <code>*</code> = un nome, <code>**</code> = qualunque cartella. «Mai» vince.
        Fuori da questi percorsi l'agente chiede prima (vale anche per eliminare).
      </p>
      {err && <p className="text-[11px] text-rose-400">{err}</p>}
      {picker && (
        <RepoPathPicker
          initialList={picker}
          onClose={() => setPicker(null)}
          onAdd={(list, paths) => {
            if (list === "allow") setAllow((t) => mergeLines(t, paths));
            else setDeny((t) => mergeLines(t, paths));
            setSaved(false);
          }}
        />
      )}
    </div>
  );
}
