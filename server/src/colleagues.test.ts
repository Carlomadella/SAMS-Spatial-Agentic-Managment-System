import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { createTask, insertEvent } from "./tasks";
import type { WorldAgentSnapshot } from "./worldState";
import { filesOfWriteMessage, findWriter, resolveColleague, squadKey, squadMates, writerSummaries } from "./colleagues";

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
