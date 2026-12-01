/**
 * «Domanda a un collega» (doc «Agenti che si parlano tra loro», 01/12): un agente fa una
 * domanda a un compagno di Squadra, che risponde con un mini-task di sola lettura.
 * Qui: chi può rispondere (Squadra e storico dei task) e lo svolgimento della domanda.
 */
import type { SqlRunner } from "./sql";
import type { WorldAgentSnapshot } from "./worldState";

/** Squadra confrontabile: senza maiuscole né spazi ai bordi ("" = nessuna Squadra). */
export function squadKey(s: string | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

/** I compagni di Squadra di chi chiede: vivi, stessa Squadra non vuota, lui escluso. */
export function squadMates(agents: WorldAgentSnapshot[], askerId: string): WorldAgentSnapshot[] {
  const me = agents.find((a) => a.id === askerId && !a.deleted);
  const key = squadKey(me?.squad);
  if (!key) return [];
  return agents.filter((a) => !a.deleted && a.id !== askerId && squadKey(a.squad) === key);
}

/** I file di una riga di scrittura del log («write a.ts», «write atomico: a.ts, b.ts»). */
export function filesOfWriteMessage(message: string): string[] {
  const atomic = /^write atomico: (.+)$/.exec(message);
  if (atomic) return atomic[1].split(",").map((p) => p.trim()).filter(Boolean);
  const single = /^write (\S.*)$/.exec(message);
  return single ? [single[1].trim()] : [];
}

const WRITE_EVENTS_SCAN = 500;

interface WriteRow { agent_id: string; task_id: string; message: string; ts: number }

/** Le scritture recenti degli agenti indicati, più recenti prima. */
async function recentWrites(db: SqlRunner, agentIds: string[]): Promise<WriteRow[]> {
  if (agentIds.length === 0) return [];
  const marks = agentIds.map(() => "?").join(", ");
  return db.all<WriteRow>(
    `SELECT t.agent_id AS agent_id, e.task_id AS task_id, e.message AS message, e.ts AS ts
       FROM task_events e JOIN tasks t ON t.id = e.task_id
      WHERE e.level = 'SUCCESS' AND e.message LIKE 'write %' AND t.agent_id IN (${marks})
      ORDER BY e.ts DESC LIMIT ?`,
    [...agentIds, WRITE_EVENTS_SCAN],
  );
}

const touches = (row: WriteRow, files: Set<string>) => filesOfWriteMessage(row.message).some((f) => files.has(f));

/** Chi, tra gli agenti indicati, ha scritto per ultimo uno dei file (null = nessuno). */
export async function findWriter(db: SqlRunner, mateIds: string[], files: string[]): Promise<string | null> {
  const wanted = new Set(files.map((f) => f.trim()).filter(Boolean));
  if (wanted.size === 0) return null;
  const hit = (await recentWrites(db, mateIds)).find((r) => touches(r, wanted));
  return hit ? hit.agent_id : null;
}

/** I riassunti dei task di quell'agente che hanno scritto uno dei file, più recenti prima. */
export async function writerSummaries(db: SqlRunner, agentId: string, files: string[], limit = 3): Promise<string[]> {
  const wanted = new Set(files.map((f) => f.trim()).filter(Boolean));
  if (wanted.size === 0) return [];
  const taskIds: string[] = [];
  for (const r of await recentWrites(db, [agentId])) {
    if (touches(r, wanted) && !taskIds.includes(r.task_id)) taskIds.push(r.task_id);
    if (taskIds.length >= limit) break;
  }
  const out: string[] = [];
  for (const id of taskIds) {
    const row = await db.get<{ data: string | null }>(
      `SELECT data FROM task_events WHERE task_id = ? AND kind = 'result' ORDER BY seq DESC LIMIT 1`,
      [id],
    );
    try {
      const summary = row?.data ? String((JSON.parse(row.data) as { summary?: unknown }).summary ?? "").trim() : "";
      if (summary) out.push(summary);
    } catch {
      /* evento illeggibile: si salta */
    }
  }
  return out;
}

export type ColleagueChoice = { ok: true; agent: WorldAgentSnapshot } | { ok: false; error: string };

/** Il collega che risponde: per nome, oppure chi ha scritto quei file. */
export async function resolveColleague(o: {
  agents: WorldAgentSnapshot[];
  askerId: string;
  target: string;
  files: string[];
  db: SqlRunner;
}): Promise<ColleagueChoice> {
  const mates = squadMates(o.agents, o.askerId);
  if (mates.length === 0) {
    return { ok: false, error: "non hai compagni di Squadra a cui chiedere: le domande si fanno solo dentro la propria Squadra." };
  }
  const names = mates.map((a) => a.name).join(", ");
  const target = o.target.trim().toLowerCase();
  if (target) {
    const agent = mates.find((a) => a.name.trim().toLowerCase() === target);
    return agent ? { ok: true, agent } : { ok: false, error: `"${o.target.trim()}" non è nella tua Squadra. Compagni: ${names}.` };
  }
  const writer = await findWriter(o.db, mates.map((a) => a.id), o.files);
  const agent = writer ? mates.find((a) => a.id === writer) : undefined;
  return agent
    ? { ok: true, agent }
    : { ok: false, error: `nessun compagno ha scritto quei file: indica a chi chiedere con "target". Compagni: ${names}.` };
}
