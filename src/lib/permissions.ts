// Permessi per gruppo di strumenti, per agente (idea 2 da Paperclip, scelta B del 25/11/2026).
// Default "Chiedi prima" su tutto; si cambia nella scheda dell'agente o rispondendo
// «Approva sempre» quando arriva una richiesta.

import { create } from "zustand";
import { BASE, authHeaders, viewerName } from "./backend";

export type PermMode = "allow" | "ask" | "off";
export type PermDecision = "once" | "always" | "task" | "deny";

export const MODE_LABEL: Record<PermMode, string> = { allow: "Consentito", ask: "Chiedi prima", off: "Spento" };

export interface PermissionRequest {
  id: string;
  agentId: string;
  agentName: string;
  group: string;
  groupLabel: string;
  tool: string;
  detail: string;
  since: number;
}

export interface AgentPermissions {
  groups: Array<{ id: string; label: string }>;
  perms: Record<string, PermMode>;
  changes: Array<{ group: string; mode: PermMode; updatedBy: string; updatedAt: number }>;
  pending: PermissionRequest | null;
  /** percorsi di scrittura (design 29/11); assente con un runtime più vecchio */
  writeScope?: WriteScope;
}

export interface WriteScope {
  allow: string[];
  deny: string[];
  updatedBy: string;
  /** 0 = mai cambiati */
  updatedAt: number;
}

/** Richieste in attesa, per agente (dallo stream e, a pagina appena aperta, dal server). */
export const usePermissionRequests = create<{ pending: Record<string, PermissionRequest> }>(() => ({ pending: {} }));

/** Contatore degli eventi dello stream per agente: un elenco chiesto al server prima di un
 *  evento è più vecchio di quell'evento e non deve sovrascriverlo (30/11: una richiesta
 *  arrivata mentre l'elenco era in viaggio spariva finché non si ricaricava la pagina). */
let eventSeq = 0;
const lastEventSeq = new Map<string, number>();

/** Aggiorna le richieste da un evento dello stream (campo `permissionRequest`). */
export function notePermissionEvent(e: { agentId?: string; agentName?: string; permissionRequest?: Omit<PermissionRequest, "agentId" | "agentName"> | null }): void {
  if (!e.agentId || e.permissionRequest === undefined) return;
  const id = e.agentId;
  lastEventSeq.set(id, ++eventSeq);
  usePermissionRequests.setState((s) => {
    const pending = { ...s.pending };
    if (e.permissionRequest) pending[id] = { agentId: id, agentName: e.agentName ?? id, ...e.permissionRequest };
    else delete pending[id];
    return { pending };
  });
}

/** Chi ha cambiato un gruppo e quando, per il tooltip. */
export function changeNote(c: AgentPermissions["changes"][number] | undefined): string {
  if (!c) return "Mai cambiato: vale il default (Chiedi prima).";
  const when = new Date(c.updatedAt).toLocaleString([], { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `${MODE_LABEL[c.mode]} — scelto da ${c.updatedBy || "?"} il ${when}`;
}

async function asJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function fetchAgentPermissions(agentId: string): Promise<AgentPermissions> {
  return asJson(await fetch(`${BASE}/api/permissions/${encodeURIComponent(agentId)}`, { headers: authHeaders(false) }));
}

export async function refreshPendingPermissions(): Promise<void> {
  const startSeq = eventSeq;
  try {
    const list = await asJson<PermissionRequest[]>(await fetch(`${BASE}/api/permissions-pending`, { headers: authHeaders(false) }));
    usePermissionRequests.setState((s) => {
      const pending: Record<string, PermissionRequest> = Object.fromEntries(list.map((r) => [r.agentId, r]));
      // Per gli agenti con un evento arrivato dopo la partenza dell'elenco vale lo stream.
      for (const [agentId, seq] of lastEventSeq) {
        if (seq <= startSeq) continue;
        if (s.pending[agentId]) pending[agentId] = s.pending[agentId];
        else delete pending[agentId];
      }
      return { pending };
    });
  } catch {
    /* runtime vecchio o offline: restano quelle dello stream */
  }
}

export async function setPermissionRemote(agentId: string, group: string, mode: PermMode): Promise<void> {
  await asJson(
    await fetch(`${BASE}/api/permissions/${encodeURIComponent(agentId)}`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ group, mode, actor: viewerName() }),
    }),
  );
}

export async function answerPermissionRemote(agentId: string, requestId: string, decision: PermDecision): Promise<void> {
  await asJson(
    await fetch(`${BASE}/api/permissions/${encodeURIComponent(agentId)}/answer`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ decision, requestId, actor: viewerName() }),
    }),
  );
  // Toglie solo la richiesta a cui si è risposto: se intanto dallo stream ne è arrivata
  // un'altra dello stesso agente, quella resta visibile.
  usePermissionRequests.setState((s) => {
    if (s.pending[agentId]?.id !== requestId) return s;
    const pending = { ...s.pending };
    delete pending[agentId];
    return { pending };
  });
}

/** Salva i due elenchi di percorsi di scrittura; il server li valida e risponde con l'errore. */
export async function setWriteScopeRemote(agentId: string, allow: string[], deny: string[]): Promise<WriteScope> {
  const r = await asJson<{ writeScope: WriteScope }>(
    await fetch(`${BASE}/api/permissions/${encodeURIComponent(agentId)}/scope`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ allow, deny, actor: viewerName() }),
    }),
  );
  return r.writeScope;
}
