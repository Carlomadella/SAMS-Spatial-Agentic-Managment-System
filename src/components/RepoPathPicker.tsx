import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { File, Folder, X } from "lucide-react";
import { fetchRepoTree, type RepoTreeResponse } from "../lib/backend";
import { cn } from "../lib/utils";

export type ScopeList = "allow" | "deny";

/** Righe mostrate insieme: oltre si restringe con la ricerca (repo grandi). */
const SHOW_MAX = 400;

/**
 * «Scegli dalla repo…» (percorsi di scrittura, design 29/11): l'elenco completo di file e
 * cartelle della repo (lo stesso albero di «Esplora risorse»), con ricerca e una casella
 * per riga. Una cartella si aggiunge come `cartella/` (tutto quello che c'è dentro).
 */
export function RepoPathPicker({
  initialList,
  onAdd,
  onClose,
}: {
  initialList: ScopeList;
  onAdd: (list: ScopeList, paths: string[]) => void;
  onClose: () => void;
}) {
  const [tree, setTree] = useState<RepoTreeResponse | null | "loading">("loading");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<ScopeList>(initialList);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    void fetchRepoTree().then((t) => alive && setTree(t));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const entries = useMemo(() => {
    if (!tree || tree === "loading") return [];
    const q = query.trim().toLowerCase();
    const all = tree.entries.map((e) => ({ path: e.type === "tree" ? `${e.path}/` : e.path, dir: e.type === "tree" }));
    return q ? all.filter((e) => e.path.toLowerCase().includes(q)) : all;
  }, [tree, query]);

  const toggle = (p: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const info = tree === "loading" ? null : tree;
  const unreachable = tree === null || (info !== null && !info.connected);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-start justify-center bg-black/50 px-3 py-[8vh] backdrop-blur-xs" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Scegli dalla repo"
        className="flex max-h-[80vh] w-full max-w-lg animate-fade-in flex-col rounded-xl border border-line bg-ink-850 p-4 shadow-panel"
        onClick={(e) => e.stopPropagation()}
        data-testid="repo-path-picker"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">Scegli dalla repo</h2>
          <button onClick={onClose} aria-label="Chiudi" className="btn h-7 w-7 px-0">
            <X size={16} />
          </button>
        </div>

        <div className="mb-2 flex items-center gap-2 text-[11px] text-mut">
          <span>Aggiungi a</span>
          <div className="flex overflow-hidden rounded-md border border-line">
            {(["allow", "deny"] as const).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setList(l)}
                className={cn("px-2 py-0.5", list === l ? (l === "allow" ? "bg-emerald-500/25 text-emerald-200" : "bg-rose-500/25 text-rose-200") : "hover:text-slate-200")}
              >
                {l === "allow" ? "Solo in" : "Mai"}
              </button>
            ))}
          </div>
        </div>

        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Cerca un file o una cartella…"
          className="mb-2 w-full rounded-md border border-line bg-ink-800 px-2 py-1.5 text-[12px] text-slate-200 outline-hidden placeholder:text-mut focus:border-brand/50"
        />

        <div className="min-h-[8rem] flex-1 overflow-y-auto rounded-md border border-line bg-ink-900/40">
          {tree === "loading" && <p className="p-2 text-[11px] text-mut">Carico l'elenco dei file…</p>}
          {unreachable && (
            <p className="p-2 text-[11px] text-amber-200">
              La repo non è raggiungibile{info?.needsGithub ? `: ${info.needsGithub}` : ""}. Puoi scrivere i percorsi a mano nei campi.
            </p>
          )}
          {info && !unreachable && entries.length === 0 && <p className="p-2 text-[11px] text-mut">Nessun file corrisponde.</p>}
          {entries.slice(0, SHOW_MAX).map((e) => (
            <label key={e.path} className="flex cursor-pointer items-center gap-2 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/5">
              <input type="checkbox" checked={picked.has(e.path)} onChange={() => toggle(e.path)} />
              {e.dir ? <Folder size={12} className="shrink-0 text-amber-300/80" /> : <File size={12} className="shrink-0 text-mut" />}
              <span className="truncate font-mono">{e.path}</span>
            </label>
          ))}
          {entries.length > SHOW_MAX && (
            <p className="p-2 text-[10px] text-mut">Altri {entries.length - SHOW_MAX} elementi: restringi con la ricerca.</p>
          )}
        </div>
        {info?.truncated && (
          <p className="mt-1 text-[10px] text-amber-200">La repo è molto grande: GitHub ha restituito solo una parte dei file. Quelli mancanti scrivili a mano.</p>
        )}

        <div className="mt-3 flex items-center justify-between gap-2">
          <span className="text-[11px] text-mut">{picked.size} scelti</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn h-8 px-3 text-[12px]">Annulla</button>
            <button
              type="button"
              disabled={picked.size === 0}
              onClick={() => {
                onAdd(list, [...picked]);
                onClose();
              }}
              className="btn btn-primary h-8 px-3 text-[12px]"
            >
              Aggiungi
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
