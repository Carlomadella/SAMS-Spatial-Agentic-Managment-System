/**
 * «Domanda a un collega» (doc «Agenti che si parlano tra loro», 01/12): un agente fa una
 * domanda a un compagno di Squadra, che risponde con un mini-task di sola lettura.
 * Qui: chi può rispondere (Squadra e storico dei task) e lo svolgimento della domanda.
 */
import type { ToolContext } from "./agentTools";
import { db as defaultDb, loadWorldAgents } from "./db";
import type { SqlRunner } from "./sql";
import { cancelPermission } from "./permissions";
import { beginRun, currentRun, endRun, requestCancel, TaskCancelledError, throwIfCancelled } from "./taskRuns";
import type { AssignBody, WireEvent } from "./types";
import { agentRequestsToday, getAgentCap } from "./usage";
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

// --- la domanda ----------------------------------------------------------------------------

/** Domande con risposta per task (doc 01/12, D4). */
export const MAX_QUESTIONS = 3;
/** Quanto aspetta una domanda se il collega è occupato (D2 = a), e ogni quanto riguarda. */
export const WAIT_MS = 5 * 60_000;
export const POLL_MS = 5_000;
/** Passi del mini-task con cui il collega risponde. */
export const ANSWER_STEPS = 4;

/** Esegue il mini-task di risposta col provider attivo (lo registra server.ts). */
export type AnswerRunner = (body: AssignBody) => Promise<void>;

let runner: AnswerRunner | null = null;
let colleagueEmit: (e: WireEvent) => void = () => {};
let answerAvailable: () => boolean = () => true;

/** null = nessun runner. `emit` porta alla UI gli eventi del collega (non finiscono nella
 *  storia del task di chi chiede); `available` dice, a ogni domanda, se il provider attivo
 *  sa rispondere (il provider si cambia da ⚙ mentre il server gira). */
export function setAnswerRunner(r: AnswerRunner | null, emit?: (e: WireEvent) => void, available?: () => boolean): void {
  runner = r;
  colleagueEmit = emit ?? (() => {});
  answerAvailable = available ?? (() => true);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface AskDeps {
  db?: SqlRunner;
  agents?: WorldAgentSnapshot[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const NL = "\n";

/** Il primo messaggio per il collega: la domanda, dove guardare e cosa aveva fatto lui. */
function answerContext(from: string, question: string, branch: string, files: string[], summaries: string[]): string {
  const parts = [
    `${from} (della tua Squadra) ti fa questa domanda:${NL}${question}`,
    `Il lavoro di cui parla è sul branch ${branch}: leggi i file da lì.`,
  ];
  if (files.length) parts.push(`File in questione: ${files.join(", ")}`);
  if (summaries.length) {
    const list = summaries.map((s) => `- ${clip(s, 800)}`).join(NL);
    parts.push(`Riassunti dei tuoi task che hanno scritto questi file (più recenti prima):${NL}${list}`);
  }
  return parts.join(NL + NL);
}

/**
 * ask_agent: sceglie il collega, aspetta che sia libero (al massimo WAIT_MS), lo fa
 * rispondere in sola lettura e restituisce la risposta. Il testo restituito va al modello.
 */
export async function askColleague(
  ctx: ToolContext,
  args: { question: string; target?: string; files?: string[] },
  deps: AskDeps = {},
): Promise<string> {
  const question = (args.question ?? "").trim();
  if (!question) return "ERRORE: scrivi la domanda in \"question\".";
  if ((ctx.questionsAsked ?? 0) >= MAX_QUESTIONS) {
    return `Hai già fatto ${MAX_QUESTIONS} domande in questo task: continua da solo.`;
  }
  const run = runner;
  if (!run || !answerAvailable()) return "Chiedere a un collega: non disponibile con questo provider.";

  const db = deps.db ?? defaultDb();
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const files = (args.files ?? []).map((f) => String(f).trim()).filter(Boolean);
  const agents = deps.agents ?? (await loadWorldAgents(db));
  const choice = await resolveColleague({ agents, askerId: ctx.agentId, target: args.target ?? "", files, db });
  if (!choice.ok) return `ERRORE: ${choice.error}`;
  const mate = choice.agent;

  const cap = await getAgentCap(db, mate.id);
  if (cap > 0 && (await agentRequestsToday(db, mate.id, now())) >= cap) {
    return `${mate.name} ha raggiunto il tetto giornaliero di richieste: oggi non può rispondere. Continua da solo.`;
  }

  // Si chiedono a vicenda: chi arriva secondo non aspetta i 5 minuti (revisione 01/12).
  if (waitingOn.get(mate.id) === ctx.agentId) {
    return `${mate.name} ti sta già facendo una domanda e aspetta te: rispondigli con quello che sai nel riassunto, o continua da solo.`;
  }
  // Ogni domanda vera conta, anche se finisce a vuoto: altrimenti il modello potrebbe
  // aspettare 5 minuti a ogni passo (revisione 01/12).
  ctx.questionsAsked = (ctx.questionsAsked ?? 0) + 1;
  ctx.emit({ agentId: ctx.agentId, agentName: ctx.agentName, level: "INFO", message: `❓ Chiede a ${mate.name}: ${clip(question, 160)}` });

  waitingOn.set(ctx.agentId, mate.id);
  try {
    // Collega occupato (in un task o in un'altra risposta): si aspetta senza consumare passi.
    const title = clip(`Risponde a ${ctx.agentName}: ${question}`, 200);
    const deadline = now() + WAIT_MS;
    while (currentRun(mate.id) || !beginRun(mate.id, title)) {
      throwIfCancelled(ctx.agentId);
      if (now() >= deadline) {
        return `${mate.name} è occupato da più di ${WAIT_MS / 60_000} minuti: riprova più tardi o continua da solo.`;
      }
      await sleep(POLL_MS);
    }
    return await answerFrom(ctx, mate, { run, title, question, files, db, now, sleep });
  } finally {
    waitingOn.delete(ctx.agentId);
  }
}

/** Chi chiede → il collega che sta aspettando (per non aspettarsi a vicenda). */
const waitingOn = new Map<string, string>();

/** Tempo massimo della risposta del collega: le sue richieste di permesso possono durare 30 minuti. */
export const ANSWER_TIMEOUT_MS = 5 * 60_000;

/**
 * Il collega (già prenotato con beginRun) risponde. Chi chiede aspetta al massimo
 * ANSWER_TIMEOUT_MS e si accorge subito se il suo task viene annullato: in quei casi il
 * collega viene fermato e resta occupato finché il suo ciclo non si ferma davvero.
 */
async function answerFrom(
  ctx: ToolContext,
  mate: WorldAgentSnapshot,
  o: { run: AnswerRunner; title: string; question: string; files: string[]; db: SqlRunner; now: () => number; sleep: (ms: number) => Promise<void> },
): Promise<string> {
  // Lo stato di prima (es. in attesa di approvazione) torna com'era dopo la risposta.
  const known: ReadonlyArray<NonNullable<WireEvent["status"]>> = ["idle", "working", "review", "blocked", "done", "awaiting_approval"];
  const status = known.find((k) => k === mate.status) ?? "idle";
  const prior = { status, progress: mate.progress ?? 0 };
  let text = "";
  let settled = false;
  const done = (async () => {
    const summaries = await writerSummaries(o.db, mate.id, o.files);
    await o.run({
      agentId: mate.id,
      agentName: mate.name,
      title: o.title,
      branch: ctx.branch,
      instructions: mate.instructions ?? "",
      extraContext: answerContext(ctx.agentName, o.question, ctx.branch, o.files, summaries),
      answer: { from: ctx.agentName, question: o.question, maxSteps: ANSWER_STEPS, onAnswer: (t) => { text = t; } },
    });
  })().then(
    () => ({ ok: true as const }),
    (err: unknown) => ({ ok: false as const, err }),
  ).finally(() => {
    settled = true;
    endRun(mate.id);
    colleagueEmit({ agentId: mate.id, agentName: mate.name, status: prior.status, progress: prior.progress, level: "INFO", message: `💬 Ha finito con la domanda di ${ctx.agentName}` });
  });

  const stopMate = () => {
    requestCancel(mate.id, ctx.agentName);
    cancelPermission(mate.id);
  };
  const deadline = o.now() + ANSWER_TIMEOUT_MS;
  while (!settled) {
    try {
      throwIfCancelled(ctx.agentId);
    } catch (err) {
      stopMate();
      throw err;
    }
    if (o.now() >= deadline) {
      stopMate();
      return `${mate.name} non ha risposto entro ${ANSWER_TIMEOUT_MS / 60_000} minuti (forse aspetta un permesso): continua da solo.`;
    }
    await Promise.race([done, o.sleep(POLL_MS)]);
  }

  const r = await done;
  if (!r.ok) {
    if (r.err instanceof TaskCancelledError) return `ERRORE: ${mate.name} è stato fermato prima di rispondere.`;
    return `ERRORE: ${mate.name} non ha potuto rispondere: ${r.err instanceof Error ? r.err.message : String(r.err)}`;
  }
  text = text.trim();
  if (!text) return `${mate.name} non ha dato una risposta. Continua da solo.`;
  ctx.emit({ agentId: ctx.agentId, agentName: ctx.agentName, level: "INFO", message: `💬 Risposta di ${mate.name}: ${clip(text, 200)}` });
  return `Risposta di ${mate.name}:${NL}${text}`;
}
