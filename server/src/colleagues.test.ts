import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "./db";
import { createTask, insertEvent } from "./tasks";
import type { WorldAgentSnapshot } from "./worldState";
import { ANSWER_STEPS, ANSWER_TIMEOUT_MS, askColleague, filesOfWriteMessage, findWriter, MAX_QUESTIONS, resolveColleague, setAnswerRunner, squadKey, squadMates, WAIT_MS, writerSummaries } from "./colleagues";
import type { ToolContext } from "./agentTools";
import { beginRun, currentRun, endRun, requestCancel, resetRuns, TaskCancelledError } from "./taskRuns";
import type { AssignBody, WireEvent } from "./types";
import { recordRequest, setAgentCap } from "./usage";

const agent = (id: string, name: string, squad: string, over: Partial<WorldAgentSnapshot> = {}): WorldAgentSnapshot => ({
  id, name, color: "#fff", role: "", status: "idle", task: null, progress: 0, squad, ...over,
});

const team = [
  agent("coll", "Sim-Collaudatore", "Simulazione"),
  agent("dev", "Sim-Dev", " simulazione "),
  agent("rev", "Sim-Revisore", "Simulazione"),
  agent("red", "red-agent", ""),
  agent("blue", "blue-agent", "Altra"),
  agent("old", "Sim-Dev", "Simulazione", { deleted: true }),
];

/** Un task di `agentId` che ha scritto `files` all'istante `ts`, con un riassunto finale. */
async function wrote(db: Awaited<ReturnType<typeof openDb>>, agentId: string, files: string[], ts: number, summary = "") {
  const t = await createTask(db, { agentId, agentName: agentId, title: "t", branch: "b", createdBy: "x" }, ts);
  const message = files.length === 1 ? `write ${files[0]}` : `write atomico: ${files.join(", ")}`;
  await insertEvent(db, t.id, { seq: 1, attempt: 1, ts, kind: "log", level: "SUCCESS", message });
  if (summary) await insertEvent(db, t.id, { seq: 2, attempt: 1, ts: ts + 1, kind: "result", level: "SUCCESS", message: "t", data: { summary } });
}

describe("colleghi — Squadra", () => {
  it("squadKey ignora maiuscole e spazi ai bordi", () => {
    expect(squadKey(" Simulazione ")).toBe("simulazione");
    expect(squadKey(undefined)).toBe("");
  });

  it("compagni: stessa Squadra non vuota, vivi, escluso chi chiede", () => {
    expect(squadMates(team, "coll").map((a) => a.id)).toEqual(["dev", "rev"]);
    expect(squadMates(team, "red")).toEqual([]); // senza Squadra non ha compagni
    expect(squadMates(team, "blue")).toEqual([]);
  });
});

describe("colleghi — storico", () => {
  it("legge i file dalle righe di scrittura del log", () => {
    expect(filesOfWriteMessage("write server/src/a.ts")).toEqual(["server/src/a.ts"]);
    expect(filesOfWriteMessage("write atomico: a.ts, b/c.ts")).toEqual(["a.ts", "b/c.ts"]);
    expect(filesOfWriteMessage("read a.ts")).toEqual([]);
  });

  it("trova chi ha scritto per ultimo uno dei file", async () => {
    const db = await openDb(":memory:");
    await wrote(db, "rev", ["server/src/a.ts"], 10);
    await wrote(db, "dev", ["x.ts", "server/src/a.ts"], 20);
    expect(await findWriter(db, ["dev", "rev"], ["server/src/a.ts"])).toBe("dev");
    expect(await findWriter(db, ["rev"], ["server/src/a.ts"])).toBe("rev");
    expect(await findWriter(db, ["dev", "rev"], ["nessuno.ts"])).toBeNull();
  });

  it("riassunti dei task che hanno scritto quei file: al massimo 3, i più recenti prima", async () => {
    const db = await openDb(":memory:");
    for (let i = 1; i <= 4; i++) await wrote(db, "dev", ["a.ts"], i * 10, `riassunto ${i}`);
    await wrote(db, "dev", ["altro.ts"], 100, "non c'entra");
    expect(await writerSummaries(db, "dev", ["a.ts"])).toEqual(["riassunto 4", "riassunto 3", "riassunto 2"]);
  });
});

describe("colleghi — chi risponde", () => {
  it("per nome, senza badare a maiuscole e spazi, ignorando i cancellati", async () => {
    const db = await openDb(":memory:");
    const r = await resolveColleague({ agents: team, askerId: "coll", target: " sim-dev ", files: [], db });
    expect(r).toEqual({ ok: true, agent: team[1] });
  });

  it("fuori Squadra: errore con l'elenco dei compagni", async () => {
    const db = await openDb(":memory:");
    const r = await resolveColleague({ agents: team, askerId: "coll", target: "red-agent", files: [], db });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Sim-Dev.*Sim-Revisore/);
  });

  it("senza nome: chi ha scritto i file; nessuno → chiede di indicarlo", async () => {
    const db = await openDb(":memory:");
    await wrote(db, "rev", ["a.ts"], 10);
    expect(await resolveColleague({ agents: team, askerId: "coll", target: "", files: ["a.ts"], db })).toEqual({ ok: true, agent: team[2] });
    const none = await resolveColleague({ agents: team, askerId: "coll", target: "", files: ["z.ts"], db });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.error).toMatch(/target/);
  });

  it("senza compagni di Squadra: errore chiaro", async () => {
    const db = await openDb(":memory:");
    const r = await resolveColleague({ agents: team, askerId: "red", target: "Sim-Dev", files: [], db });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/compagni di Squadra/);
  });
});

describe("colleghi — la domanda (askColleague)", () => {
  type Runner = Parameters<typeof setAnswerRunner>[0];
  const asker = (over: Partial<ToolContext> = {}) => {
    const events: WireEvent[] = [];
    const ctx = {
      s: {} as ToolContext["s"], agentId: "coll", agentName: "Sim-Collaudatore", title: "T", branch: "sams/pr3",
      requireApproval: false, emit: (e: WireEvent) => events.push(e), wroteFiles: false, notionWrote: false,
      branchReady: true, doneSummary: "", finished: false, progress: 10, stagedFiles: [], ...over,
    } as ToolContext;
    return { ctx, events };
  };
  const answering = (text: string, seen: AssignBody[] = []): Runner => async (body) => {
    seen.push(body);
    body.answer?.onAnswer(text);
  };
  const deps = async (over: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) => ({
    db: await openDb(":memory:"), agents: team, sleep: over.sleep ?? (async () => {}), now: over.now ?? (() => 0),
  });

  afterEach(() => {
    resetRuns();
    setAnswerRunner(null);
  });

  it("il collega risponde sul branch di chi chiede, con le sue istruzioni, in 4 passi", async () => {
    const seen: AssignBody[] = [];
    setAnswerRunner(answering("perché l'id arriva come stringa", seen));
    const agents = team.map((a) => (a.id === "dev" ? { ...a, instructions: "Scrivi solo TypeScript" } : a));
    beginRun("coll", "T");
    const { ctx, events } = asker();
    const out = await askColleague(ctx, { question: "perché req.params.id è una stringa?", target: "Sim-Dev" }, { ...(await deps()), agents });
    expect(out).toMatch(/^Risposta di Sim-Dev:\nperché l'id arriva come stringa/);
    expect(seen[0]).toMatchObject({ agentId: "dev", branch: "sams/pr3", instructions: "Scrivi solo TypeScript" });
    expect(seen[0].answer?.maxSteps).toBe(ANSWER_STEPS);
    expect(ANSWER_STEPS).toBe(4);
    expect(currentRun("dev")).toBeNull(); // libero dopo la risposta
    expect(ctx.questionsAsked).toBe(1);
    expect(events.some((e) => /❓ Chiede a Sim-Dev/.test(String(e.message)))).toBe(true);
  });

  it("dopo 3 risposte la quarta domanda non parte", async () => {
    const seen: AssignBody[] = [];
    setAnswerRunner(answering("x", seen));
    const { ctx } = asker({ questionsAsked: MAX_QUESTIONS });
    expect(MAX_QUESTIONS).toBe(3);
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps())).toMatch(/già fatto 3 domande/);
    expect(seen).toHaveLength(0);
  });

  it("collega occupato oltre 5 minuti: «occupato», conta e non lo disturba", async () => {
    const seen: AssignBody[] = [];
    setAnswerRunner(answering("x", seen));
    beginRun("dev", "il suo task");
    let t = 0;
    const { ctx } = asker();
    const out = await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ now: () => t, sleep: async (ms) => { t += ms; } }));
    expect(out).toMatch(/Sim-Dev è occupato/);
    expect(t).toBeGreaterThanOrEqual(WAIT_MS);
    // Revisione 01/12: anche un'attesa a vuoto conta, o il modello ripete 5 minuti a ogni passo.
    expect(ctx.questionsAsked).toBe(1);
    expect(seen).toHaveLength(0);
  });

  it("collega occupato che si libera: aspetta e poi risponde", async () => {
    setAnswerRunner(answering("eccomi"));
    beginRun("dev", "il suo task");
    let giri = 0;
    const { ctx } = asker();
    const out = await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ sleep: async () => { if (++giri === 2) endRun("dev"); } }));
    expect(out).toMatch(/eccomi/);
    expect(giri).toBeGreaterThanOrEqual(2); // poi sleep serve anche a seguire la risposta
  });

  it("chi chiede viene annullato mentre aspetta: si ferma tutto", async () => {
    setAnswerRunner(answering("x"));
    beginRun("dev", "il suo task");
    beginRun("coll", "T");
    const { ctx } = asker();
    const p = askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ sleep: async () => { requestCancel("coll", "Carlo"); } }));
    await expect(p).rejects.toBeInstanceOf(TaskCancelledError);
  });

  it("il collega non riesce a rispondere (quota): errore leggibile e collega libero", async () => {
    setAnswerRunner(async () => { throw new Error("429 quota finita"); });
    const { ctx } = asker();
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps())).toMatch(/^ERRORE: Sim-Dev non ha potuto rispondere: 429/);
    expect(currentRun("dev")).toBeNull();
  });

  it("provider senza modo risposta: non disponibile", async () => {
    const { ctx } = asker();
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps())).toMatch(/non disponibile con questo provider/);
    const seen: AssignBody[] = [];
    setAnswerRunner(answering("x", seen), undefined, () => false); // provider cambiato in ⚙
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps())).toMatch(/non disponibile con questo provider/);
    expect(seen).toHaveLength(0);
  });

  it("tetto giornaliero del collega raggiunto: niente risposta", async () => {
    const seen: AssignBody[] = [];
    setAnswerRunner(answering("x", seen));
    const d = await deps({ now: () => Date.now() });
    await setAgentCap(d.db, "dev", 1, "Carlo");
    await recordRequest(d.db, "dev", "openrouter", 10);
    const { ctx } = asker();
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, d)).toMatch(/tetto giornaliero/);
    expect(seen).toHaveLength(0);
  });

  it("domanda vuota: errore", async () => {
    setAnswerRunner(answering("x"));
    const { ctx } = asker();
    expect(await askColleague(ctx, { question: "  ", target: "Sim-Dev" }, await deps())).toMatch(/^ERRORE/);
  });

  // --- revisione del 01/12 ---

  it("il collega annullato mentre risponde non annulla chi chiede", async () => {
    setAnswerRunner(async () => { throw new TaskCancelledError("Carlo"); });
    beginRun("coll", "T");
    const { ctx } = asker();
    expect(await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps())).toMatch(/^ERRORE: Sim-Dev è stato fermato/);
    expect(currentRun("dev")).toBeNull();
  });

  it("risposta oltre il tempo massimo: chi chiede riparte, il collega viene fermato", async () => {
    let release = () => {};
    setAnswerRunner((body) => new Promise<void>((resolve) => { release = () => { body.answer?.onAnswer("tardi"); resolve(); }; }));
    let t = 0;
    const { ctx } = asker();
    const out = await askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ now: () => t, sleep: async (ms) => { t += ms; } }));
    expect(out).toMatch(/Sim-Dev non ha risposto entro/);
    expect(t).toBeGreaterThanOrEqual(ANSWER_TIMEOUT_MS);
    expect(currentRun("dev")).not.toBeNull(); // occupato finché il suo ciclo non si ferma davvero
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(currentRun("dev")).toBeNull();
  });

  it("chi chiede annullato mentre il collega risponde: si ferma subito, collega fermato", async () => {
    setAnswerRunner(() => new Promise<void>(() => {})); // non finisce mai da solo
    beginRun("coll", "T");
    const { ctx } = asker();
    const p = askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ sleep: async () => { requestCancel("coll", "Carlo"); } }));
    await expect(p).rejects.toBeInstanceOf(TaskCancelledError);
  });

  it("dopo la risposta il collega torna allo stato di prima, non sempre «inattivo»", async () => {
    const shown: WireEvent[] = [];
    setAnswerRunner(answering("ok"), (e) => shown.push(e));
    const agents = team.map((a) => (a.id === "dev" ? { ...a, status: "awaiting_approval", progress: 70 } : a));
    const { ctx } = asker();
    await askColleague(ctx, { question: "q", target: "Sim-Dev" }, { ...(await deps()), agents });
    const last = shown.filter((e) => e.agentId === "dev").at(-1)!;
    expect(last).toMatchObject({ status: "awaiting_approval", progress: 70 });
  });

  it("due agenti che si chiedono a vicenda: il secondo non aspetta 5 minuti", async () => {
    setAnswerRunner(answering("x"));
    beginRun("coll", "T");
    beginRun("dev", "il suo task");
    let giri = 0;
    const { ctx } = asker();
    // Sim-Collaudatore aspetta Sim-Dev; intanto Sim-Dev chiede a Sim-Collaudatore.
    const first = askColleague(ctx, { question: "q", target: "Sim-Dev" }, await deps({ sleep: async () => { giri++; await new Promise((r) => setTimeout(r, 0)); } }));
    await new Promise((r) => setTimeout(r, 0));
    const dev = asker({ agentId: "dev", agentName: "Sim-Dev" }).ctx;
    expect(await askColleague(dev, { question: "q2", target: "Sim-Collaudatore" }, await deps())).toMatch(/ti sta già facendo una domanda/);
    endRun("dev");
    await first;
    expect(giri).toBeGreaterThan(0);
  });
});
