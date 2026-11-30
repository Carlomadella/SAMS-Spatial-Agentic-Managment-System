import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./useStore";
import { SEED_AGENTS } from "../data/seed";
import { liveAgentPositions } from "../lib/worldsim";

// Reset to a clean, deterministic baseline before each test (without wiping the
// action functions, which a full replace would do).
beforeEach(() => {
  localStorage.clear();
  useStore.setState({
    agents: SEED_AGENTS.map((a) => ({
      ...a,
      status: "idle",
      task: null,
      taskQueue: [],
      target: null,
      pendingFiles: undefined,
      energy: 100,
      mood: "happy" as const,
    })),
    events: [],
    tasks: [],
    tokensUsed: 0,
    pendingRelays: [],
    toasts: [],
    selectedAgentId: null,
    cameraFollow: true,
  });
});

describe("segui della telecamera", () => {
  it("selezionare un agente riaggancia il segui", () => {
    useStore.getState().selectAgent("a1");
    expect(useStore.getState().cameraFollow).toBe(true);
  });
  it("setCameraFollow lo sgancia e una nuova selezione lo riaggancia", () => {
    useStore.getState().selectAgent("a1");
    useStore.getState().setCameraFollow(false);
    expect(useStore.getState().cameraFollow).toBe(false);
    useStore.getState().selectAgent("a2");
    expect(useStore.getState().cameraFollow).toBe(true);
  });
  it("un agente appena creato viene seguito", () => {
    useStore.getState().setCameraFollow(false);
    useStore.getState().addAgent("blue");
    expect(useStore.getState().cameraFollow).toBe(true);
  });
  it("deselezionare lascia il segui spento", () => {
    useStore.getState().selectAgent("a1");
    useStore.getState().selectAgent(null);
    expect(useStore.getState().cameraFollow).toBe(false);
  });
});

const firstId = () => useStore.getState().agents[0].id;
const agent = (id: string) => useStore.getState().agents.find((a) => a.id === id);

describe("assignTask", () => {
  it("sets the task, marks the agent working and records it", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "Fix login", "feature/login");
    const a = agent(id)!;
    expect(a.status).toBe("working");
    expect(a.task).toMatchObject({ title: "Fix login", branch: "feature/login", progress: 0 });
    const rec = useStore.getState().tasks.at(-1)!;
    expect(rec).toMatchObject({ agentId: id, title: "Fix login", status: "working" });
  });

  it("defaults an empty branch to main", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "Task", "");
    expect(agent(id)!.task!.branch).toBe("main");
  });
});

describe("preset ruolo/modello per-agente", () => {
  it("saveAgentPreset cattura ruolo/modello/istruzioni correnti dell'agente", () => {
    useStore.setState({ agentPresets: [] });
    const id = firstId();
    useStore.getState().setRole(id, "Tester");
    useStore.getState().setInstructions(id, "solo test");
    useStore.getState().saveAgentPreset(id, "Il mio tester");
    const presets = useStore.getState().agentPresets;
    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({ name: "Il mio tester", role: "Tester", instructions: "solo test" });
  });

  it("applyTemplate su un preset riporta la configurazione su un altro agente", () => {
    useStore.setState({ agentPresets: [] });
    const [a, b] = useStore.getState().agents;
    useStore.getState().setRole(a.id, "Revisore");
    useStore.getState().setInstructions(a.id, "leggi le PR");
    useStore.getState().saveAgentPreset(a.id, "Rev");
    const preset = useStore.getState().agentPresets[0];
    useStore.getState().applyTemplate(b.id, preset);
    expect(agent(b.id)).toMatchObject({ role: "Revisore", instructions: "leggi le PR" });
  });

  it("removeAgentPreset elimina il preset per id", () => {
    useStore.setState({ agentPresets: [] });
    const id = firstId();
    useStore.getState().saveAgentPreset(id, "Uno");
    useStore.getState().saveAgentPreset(id, "Due");
    const first = useStore.getState().agentPresets[0];
    useStore.getState().removeAgentPreset(first.id);
    expect(useStore.getState().agentPresets.some((p) => p.id === first.id)).toBe(false);
  });
});

describe("protocolli di collaborazione (playbook)", () => {
  beforeEach(() => useStore.setState({ playbooks: [], playbookRuns: [] }));

  it("addPlaybook ripulisce e scarta gli stadi non validi", () => {
    useStore.getState().addPlaybook({
      name: "  Rilascio  ",
      goal: "auth",
      branch: "",
      stages: [
        { role: "dev", title: "Implementa {goal}" },
        { role: "", title: "buco" },
      ],
    });
    const pbs = useStore.getState().playbooks;
    expect(pbs).toHaveLength(1);
    expect(pbs[0]).toMatchObject({ name: "Rilascio", stages: [{ role: "dev", title: "Implementa {goal}" }] });
    expect(pbs[0].id).toBeTruthy();
  });

  it("addPlaybook ignora un protocollo senza stadi validi", () => {
    useStore.getState().addPlaybook({ name: "Vuoto", goal: "", branch: "", stages: [] });
    expect(useStore.getState().playbooks).toHaveLength(0);
  });

  it("startPlaybook crea una run al primo stadio e la restituisce", () => {
    useStore.getState().addPlaybook({ name: "P", goal: "x", branch: "", stages: [{ role: "dev", title: "a" }, { role: "qa", title: "b" }] });
    const pbId = useStore.getState().playbooks[0].id;
    const run = useStore.getState().startPlaybook(pbId);
    expect(run).not.toBeNull();
    expect(run!.stageIndex).toBe(0);
    expect(useStore.getState().playbookRuns).toHaveLength(1);
  });

  it("startPlaybook su un id inesistente non crea nulla", () => {
    expect(useStore.getState().startPlaybook("ghost")).toBeNull();
    expect(useStore.getState().playbookRuns).toHaveLength(0);
  });

  it("advancePlaybookRun avanza gli stadi e conclude dopo l'ultimo", () => {
    useStore.getState().addPlaybook({ name: "P", goal: "x", branch: "", stages: [{ role: "dev", title: "a" }, { role: "qa", title: "b" }] });
    const run = useStore.getState().startPlaybook(useStore.getState().playbooks[0].id)!;
    useStore.getState().advancePlaybookRun(run.id);
    expect(useStore.getState().playbookRuns[0].stageIndex).toBe(1);
    useStore.getState().advancePlaybookRun(run.id);
    expect(useStore.getState().playbookRuns[0].done).toBe(true);
  });

  it("removePlaybookRun scarta la run", () => {
    useStore.getState().addPlaybook({ name: "P", goal: "x", branch: "", stages: [{ role: "dev", title: "a" }] });
    const run = useStore.getState().startPlaybook(useStore.getState().playbooks[0].id)!;
    useStore.getState().removePlaybookRun(run.id);
    expect(useStore.getState().playbookRuns).toHaveLength(0);
  });
});

describe("world autorevole (adoptWorld / noteWorldVersion / evento world)", () => {
  beforeEach(() => useStore.setState({ serverWorldVersion: 0 }));

  it("adoptWorld adotta status e task del server sull'agente per id", () => {
    const id = firstId();
    useStore.getState().adoptWorld([{ id, status: "working", task: "Fix CI", progress: 30 }]);
    expect(agent(id)!.status).toBe("working");
    expect(agent(id)!.task).toEqual({ title: "Fix CI", branch: "", progress: 30 });
  });

  it("noteWorldVersion è monotòna (non indietreggia)", () => {
    useStore.getState().noteWorldVersion(5);
    expect(useStore.getState().serverWorldVersion).toBe(5);
    useStore.getState().noteWorldVersion(3);
    expect(useStore.getState().serverWorldVersion).toBe(5);
    useStore.getState().noteWorldVersion(8);
    expect(useStore.getState().serverWorldVersion).toBe(8);
  });

  it("l'evento SSE 'world' adotta lo snapshot e aggiorna la versione base", () => {
    const id = firstId();
    useStore.getState().applyRemote({
      agentId: "world",
      world: { agents: [{ id, status: "review", task: "R", progress: 100 }], version: 7, updatedAt: 1 },
    });
    expect(agent(id)!.status).toBe("review");
    expect(useStore.getState().serverWorldVersion).toBe(7);
    // Non deve aver creato eventi di log (non è un evento agente).
    expect(useStore.getState().events).toHaveLength(0);
  });

  it("adoptWorld crea un agente presente solo nello scheletro remoto (mondo condiviso)", () => {
    const before = useStore.getState().agents.length;
    const keep = firstId();
    useStore.getState().adoptWorld([
      { id: keep, status: "idle", task: null, progress: 0 },
      { id: "remote-nova", status: "working", task: "Deploy", progress: 20, name: "Nova", color: "orange", role: "Ops" },
    ]);
    expect(useStore.getState().agents).toHaveLength(before + 1);
    const nova = agent("remote-nova");
    expect(nova).toBeTruthy();
    expect(nova).toMatchObject({ name: "Nova", color: "orange", role: "Ops", status: "working" });
    expect(nova!.task).toEqual({ title: "Deploy", branch: "", progress: 20 });
  });

  it("adoptWorld rimuove un agente locale quando lo scheletro lo marca cancellato (tombstone)", () => {
    // Materializza un agente remoto, poi lo si vede tornare come tombstone.
    useStore.getState().adoptWorld([{ id: "remote-gone", status: "idle", task: null, progress: 0, name: "Gone" }]);
    expect(agent("remote-gone")).toBeTruthy();
    const before = useStore.getState().agents.length;
    useStore.getState().adoptWorld([{ id: "remote-gone", status: "idle", task: null, progress: 0, deleted: true }]);
    expect(agent("remote-gone")).toBeUndefined();
    expect(useStore.getState().agents).toHaveLength(before - 1);
  });
});

describe("applyWorldSim — adozione bisogni (opzione B3)", () => {
  beforeEach(() =>
    useStore.setState((s) => ({
      worldDriver: null,
      remoteSim: {},
      selfViewerId: "me",
      // baseline deterministico dei bisogni (i seed hanno hunger vari)
      agents: s.agents.map((a) => ({ ...a, energy: 100, hunger: 0 })),
    })),
  );

  it("il follower adotta energy/hunger dal driver e ricalcola l'umore", () => {
    const id = firstId();
    useStore.setState({ worldDriver: { holderId: "other", name: "Driver" } }); // un'altra vista guida
    useStore.getState().applyWorldSim([{ id, x: 0, z: 0, tx: null, tz: null, energy: 20, hunger: 90 }]);
    const a = agent(id)!;
    expect(a.energy).toBe(20);
    expect(a.hunger).toBe(90);
    expect(a.mood).toBe("hungry"); // hunger>=80 → moodFor dà "hungry"
  });

  it("il simulatore (guido io) NON adotta i bisogni: simula per sé", () => {
    const id = firstId();
    useStore.setState({ worldDriver: { holderId: "me", name: "Io" } }); // guido io
    useStore.getState().applyWorldSim([{ id, x: 0, z: 0, tx: null, tz: null, energy: 5, hunger: 99 }]);
    const a = agent(id)!;
    expect(a.energy).toBe(100); // invariato (baseline)
    expect(a.hunger).toBe(0);
  });

  it("conserva il valore locale se il driver omette un bisogno", () => {
    const id = firstId();
    useStore.setState({ worldDriver: { holderId: "other", name: "Driver" } });
    useStore.getState().applyWorldSim([{ id, x: 0, z: 0, tx: null, tz: null, hunger: 50 }]);
    const a = agent(id)!;
    expect(a.energy).toBe(100); // omesso → conservato
    expect(a.hunger).toBe(50);
  });
});

describe("seedLivePositions — smooth handover (opzione B3)", () => {
  beforeEach(() => liveAgentPositions.clear());

  it("semina la posizione dello store dall'ultima posizione live seguita", () => {
    const id = firstId();
    liveAgentPositions.set(id, [3.5, -2]);
    useStore.getState().seedLivePositions();
    expect(agent(id)!.position).toEqual([3.5, -2]);
  });

  it("lascia invariati gli agenti senza posizione live", () => {
    const id = firstId();
    const before = agent(id)!.position;
    useStore.getState().seedLivePositions();
    expect(agent(id)!.position).toBe(before); // stesso riferimento: nessun cambio
  });
});

describe("updateProgress", () => {
  it("clamps to 0..100 and rounds", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().updateProgress(id, 42.6);
    expect(agent(id)!.task!.progress).toBe(43);
    useStore.getState().updateProgress(id, 999);
    expect(agent(id)!.task!.progress).toBe(100);
  });

  it("marks the agent done when it reaches 100", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().updateProgress(id, 100);
    expect(agent(id)!.status).toBe("done");
  });

  it("does nothing when the agent has no task", () => {
    const id = firstId();
    useStore.getState().updateProgress(id, 50);
    expect(agent(id)!.task).toBeNull();
  });
});

describe("task queue", () => {
  it("enqueues, shifts and removes by index", () => {
    const id = firstId();
    useStore.getState().enqueueTask(id, { title: "one", branch: "b1" });
    useStore.getState().enqueueTask(id, { title: "two", branch: "b2" });
    expect(agent(id)!.taskQueue).toHaveLength(2);

    useStore.getState().shiftQueue(id);
    expect(agent(id)!.taskQueue.map((t) => t.title)).toEqual(["two"]);

    useStore.getState().enqueueTask(id, { title: "three", branch: "b3" });
    useStore.getState().removeFromQueue(id, 0);
    expect(agent(id)!.taskQueue.map((t) => t.title)).toEqual(["three"]);
  });
});

describe("relay queue", () => {
  it("pushes and shifts pending relays FIFO", () => {
    const r = { target: "Tester", title: "t", branch: "b", context: "c", fromName: "x", fromId: "id" };
    useStore.getState().pushRelay(r);
    useStore.getState().pushRelay({ ...r, title: "t2" });
    expect(useStore.getState().pendingRelays).toHaveLength(2);
    useStore.getState().shiftRelay();
    expect(useStore.getState().pendingRelays.map((x) => x.title)).toEqual(["t2"]);
  });
});

describe("applyRemote", () => {
  // Collaudo 21/11, punto 1: il risultato completo va nell'Inspector, non nel Log eventi.
  it("stores the full task result per agent without adding a log line", () => {
    const id = firstId();
    const before = useStore.getState().events.length;
    useStore.getState().applyRemote({ agentId: id, result: { title: "T", summary: "Proposta intera" } });
    expect(useStore.getState().results[id]).toMatchObject({ title: "T", summary: "Proposta intera" });
    expect(useStore.getState().events.length).toBe(before);
  });

  it("updates status and progress on the matching agent", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().applyRemote({ agentId: id, status: "review", progress: 80 });
    const a = agent(id)!;
    expect(a.status).toBe("review");
    expect(a.task!.progress).toBe(80);
  });

  // Collaudo 21/11, punto 2A: l'errore tradotto dal server porta con sé il testo tecnico.
  it("keeps the technical detail of a translated error in the log event", () => {
    const id = firstId();
    useStore.getState().applyRemote({ agentId: id, status: "blocked", level: "ERROR", message: "Quote finite", detail: "OpenRouter 429: {…}" });
    const ev = useStore.getState().events.at(-1)!;
    expect(ev).toMatchObject({ message: "Quote finite", detail: "OpenRouter 429: {…}" });
  });

  it("synthesizes a task from progress when the agent has none", () => {
    const id = firstId();
    useStore.getState().applyRemote({ agentId: id, progress: 25, message: "Booting" });
    expect(agent(id)!.task).toMatchObject({ progress: 25, title: "Booting" });
  });

  // Collaudo 2026-11-19: il task assegnato senza branch mostrava "Branch main" anche
  // quando il runtime lavorava su sams/<agente>/<slug>. Il runtime annuncia il branch
  // vero all'avvio e il pannello lo adotta (anche nella cronologia del task).
  it("adopts the real branch announced by the runtime", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "");
    useStore.getState().applyRemote({ agentId: id, status: "working", progress: 6, branch: "sams/dev/t-abc" });
    expect(agent(id)!.task!.branch).toBe("sams/dev/t-abc");
    const rec = useStore.getState().tasks.find((t) => t.agentId === id);
    expect(rec?.branch).toBe("sams/dev/t-abc");
  });

  it("applies a plan onto the (synthesized) task", () => {
    const id = firstId();
    useStore.getState().applyRemote({ agentId: id, progress: 10, plan: ["a", "b", "c"] });
    expect(agent(id)!.task!.plan).toEqual(["a", "b", "c"]);
  });

  it("keeps pendingFiles on awaiting_approval and clears them on a later status", () => {
    const id = firstId();
    const files = [{ path: "x.ts", content: "1", message: "m" }];
    useStore.getState().applyRemote({ agentId: id, status: "awaiting_approval", pendingFiles: files });
    expect(agent(id)!.pendingFiles).toEqual(files);
    useStore.getState().applyRemote({ agentId: id, status: "review" });
    expect(agent(id)!.pendingFiles).toBeUndefined();
  });

  it("appends an event when a message is present and accumulates tokens", () => {
    const id = firstId();
    useStore.getState().applyRemote({ agentId: id, message: "hello", tokens: 100 });
    useStore.getState().applyRemote({ agentId: id, message: "again", tokens: 50 });
    expect(useStore.getState().events.map((e) => e.message)).toEqual(["hello", "again"]);
    expect(useStore.getState().tokensUsed).toBe(150);
  });

  it("extracts a URL from the message into the latest task record", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().applyRemote({ agentId: id, status: "review", message: "PR https://github.com/o/r/pull/9" });
    expect(useStore.getState().tasks.at(-1)!.url).toBe("https://github.com/o/r/pull/9");
  });

  it("queues a relay when relayTo is present", () => {
    const id = firstId();
    useStore.getState().applyRemote({
      agentId: id,
      relayTo: { target: "Revisore", title: "review it", branch: "b", context: "" },
    });
    expect(useStore.getState().pendingRelays.at(-1)).toMatchObject({ target: "Revisore", fromId: id });
  });

  it("ignores events for unknown agents but still logs the message", () => {
    useStore.getState().applyRemote({ agentId: "ghost", message: "orphan" });
    expect(useStore.getState().events.at(-1)!.message).toBe("orphan");
  });
});

describe("energy & mood", () => {
  it("new agent starts with full energy and happy mood", () => {
    const id = useStore.getState().addAgent("blue");
    const a = useStore.getState().agents.find((x) => x.id === id)!;
    expect(a.energy).toBe(100);
    expect(a.mood).toBe("happy");
  });

  it("updateProgress drains energy proportionally", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    // baseline energy is 100 (reset in beforeEach via SEED_AGENTS defaults)
    useStore.getState().updateProgress(id, 35); // drain floor(35/7) = 5
    expect(useStore.getState().agents.find((x) => x.id === id)!.energy).toBe(95);
  });

  it("clearTask restores some energy", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().updateProgress(id, 70); // drain 10
    const before = useStore.getState().agents.find((x) => x.id === id)!.energy;
    useStore.getState().clearTask(id, "cancelled");
    const after = useStore.getState().agents.find((x) => x.id === id)!.energy;
    expect(after).toBeGreaterThan(before);
    expect(after).toBeLessThanOrEqual(100);
  });

  it("blocked status sets frustrated mood", () => {
    const id = firstId();
    useStore.getState().setStatus(id, "blocked");
    expect(useStore.getState().agents.find((x) => x.id === id)!.mood).toBe("frustrated");
  });

  it("review/done status sets proud mood", () => {
    const id = firstId();
    useStore.getState().setStatus(id, "review");
    expect(useStore.getState().agents.find((x) => x.id === id)!.mood).toBe("proud");
    useStore.getState().setStatus(id, "done");
    expect(useStore.getState().agents.find((x) => x.id === id)!.mood).toBe("proud");
  });

  // Collaudo 2026-11-19: "Inattivo" scriveva "Ora inattivo · nessun task" ma il task
  // restava sull'agente (bisognava usare "Annulla task"). Inattivo = nessun task.
  it("idle status removes the current task (the queue stays)", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().enqueueTask(id, { title: "Q", branch: "" });
    useStore.getState().setStatus(id, "blocked");
    useStore.getState().setStatus(id, "idle");
    const a = useStore.getState().agents.find((x) => x.id === id)!;
    expect(a.status).toBe("idle");
    expect(a.task).toBeNull();
    expect(a.taskQueue.map((q) => q.title)).toEqual(["Q"]);
  });

  it("other statuses keep the task", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().setStatus(id, "blocked");
    expect(useStore.getState().agents.find((x) => x.id === id)!.task?.title).toBe("T");
  });

  it("idle status with high energy sets happy mood", () => {
    const id = firstId();
    // energy starts at 100 in test baseline
    useStore.getState().setStatus(id, "idle");
    expect(useStore.getState().agents.find((x) => x.id === id)!.mood).toBe("happy");
  });
});

describe("hunger", () => {
  const setHunger = (id: string, h: number) =>
    useStore.setState((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, hunger: h } : a)) }));

  it("growHunger raises every agent's hunger, capped at 100", () => {
    const id = firstId();
    setHunger(id, 99);
    useStore.getState().growHunger(5);
    expect(agent(id)!.hunger).toBe(100);
  });

  it("feedAgent lowers hunger, floored at 0", () => {
    const id = firstId();
    setHunger(id, 20);
    useStore.getState().feedAgent(id, 50);
    expect(agent(id)!.hunger).toBe(0);
  });

  it("assigning a task feeds the agent by 45", () => {
    const id = firstId();
    setHunger(id, 70);
    useStore.getState().assignTask(id, "Fix the bug", "feature/x");
    expect(agent(id)!.hunger).toBe(25);
  });

  it("a starving agent turns hungry even at full energy", () => {
    const id = firstId();
    setHunger(id, 85);
    useStore.getState().setStatus(id, "idle"); // energy 100 would normally be happy
    expect(agent(id)!.mood).toBe("hungry");
  });
});

describe("xp / level", () => {
  it("completing a task grants XP", () => {
    const id = firstId();
    useStore.setState((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, xp: 0 } : a)) }));
    useStore.getState().assignTask(id, "Build a thing", "feature/x");
    const before = agent(id)!.xp;
    useStore.getState().updateProgress(id, 100);
    expect(agent(id)!.xp).toBe(before + 30);
  });

  it("partial progress does not grant XP", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "Build", "b");
    const before = agent(id)!.xp;
    useStore.getState().updateProgress(id, 60);
    expect(agent(id)!.xp).toBe(before);
  });

  it("addAgent starts at 0 XP (level 1)", () => {
    const id = useStore.getState().addAgent("blue");
    expect(agent(id)!.xp).toBe(0);
  });
});

describe("agent lifecycle", () => {
  it("addAgent appends a uniquely-named agent and selects it", () => {
    const before = useStore.getState().agents.length;
    const id = useStore.getState().addAgent("blue");
    expect(useStore.getState().agents).toHaveLength(before + 1);
    expect(useStore.getState().selectedAgentId).toBe(id);
    const names = useStore.getState().agents.map((a) => a.name);
    expect(new Set(names).size).toBe(names.length); // all unique
  });

  it("removeAgent deselects when the removed agent was selected", () => {
    const id = useStore.getState().addAgent("red");
    useStore.getState().selectAgent(id);
    useStore.getState().removeAgent(id);
    expect(useStore.getState().selectedAgentId).toBeNull();
    expect(agent(id)).toBeUndefined();
  });

  // Simulazioni 21/11 e 30/11: a ogni task finito (anche bene) il Log eventi scriveva
  // «Task annullato · ora inattivo», come se qualcuno l'avesse annullato.
  it("un task finito non scrive «Task annullato» nel log", () => {
    vi.useFakeTimers();
    try {
      const id = firstId();
      useStore.getState().assignTask(id, "T", "b");
      useStore.getState().applyRemote({ agentId: id, status: "done", progress: 100 });
      useStore.getState().setStatus(id, "done");
      vi.advanceTimersByTime(2000);
      expect(agent(id)!.task).toBeNull();
      expect(useStore.getState().events.some((e) => /annullato/i.test(e.message))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un task finito senza modifiche (idle dal runtime) non scrive «Task annullato»", () => {
    vi.useFakeTimers();
    try {
      const id = firstId();
      useStore.getState().assignTask(id, "T", "b");
      useStore.getState().applyRemote({ agentId: id, status: "idle" });
      vi.advanceTimersByTime(2000);
      expect(useStore.getState().events.some((e) => /annullato/i.test(e.message))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("annullare un task lo scrive nel log", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().clearTask(id, "cancelled");
    expect(useStore.getState().events.at(-1)?.message).toBe("Task annullato · ora inattivo");
  });

  it("clearTask resets the task and returns the agent to idle", () => {
    const id = firstId();
    useStore.getState().assignTask(id, "T", "b");
    useStore.getState().clearTask(id, "cancelled");
    const a = agent(id)!;
    expect(a.task).toBeNull();
    expect(a.status).toBe("idle");
  });
});

describe("drag mobili (personalizzazione ufficio)", () => {
  beforeEach(() => {
    useStore.setState({ roomEditMode: false, furniturePlacements: {} });
  });

  it("setRoomEditMode attiva/disattiva la modalità riordino", () => {
    useStore.getState().setRoomEditMode(true);
    expect(useStore.getState().roomEditMode).toBe(true);
    useStore.getState().setRoomEditMode(false);
    expect(useStore.getState().roomEditMode).toBe(false);
  });

  it("setFurniturePlacement salva l'offset per mobile senza toccare gli altri", () => {
    useStore.getState().setFurniturePlacement("bed-0", { dx: 2, dz: -1 });
    useStore.getState().setFurniturePlacement("sofa", { dx: 0.5, dz: 0 });
    expect(useStore.getState().furniturePlacements["bed-0"]).toEqual({ dx: 2, dz: -1 });
    useStore.getState().setFurniturePlacement("bed-0", { dx: 3, dz: 3 });
    expect(useStore.getState().furniturePlacements["bed-0"]).toEqual({ dx: 3, dz: 3 });
    expect(useStore.getState().furniturePlacements["sofa"]).toEqual({ dx: 0.5, dz: 0 });
  });

  it("resetFurniture(id) rimuove un solo mobile; resetFurniture() svuota tutto", () => {
    useStore.getState().setFurniturePlacement("bed-0", { dx: 2, dz: -1 });
    useStore.getState().setFurniturePlacement("sofa", { dx: 0.5, dz: 0 });
    useStore.getState().resetFurniture("bed-0");
    expect(useStore.getState().furniturePlacements["bed-0"]).toBeUndefined();
    expect(useStore.getState().furniturePlacements["sofa"]).toBeDefined();
    useStore.getState().resetFurniture();
    expect(useStore.getState().furniturePlacements).toEqual({});
  });
});

// Collaudo 2026-11-10: all'avvio il log mostrava eventi inventati ("Test superati: 24/24",
// "Pull Request #128", "Distribuito in staging") che Diario e Replay raccontavano come lavoro vero.
describe("niente eventi finti", () => {
  it("il log parte vuoto", () => {
    expect(useStore.getInitialState().events).toEqual([]);
  });

  it("reimpostare l'area svuota il log invece di rimettere la cronologia inventata", () => {
    useStore.getState().log({ agentId: null, agentName: "sistema", color: null, level: "INFO", message: "prima" });
    useStore.getState().resetWorld();
    expect(useStore.getState().events).toEqual([]);
  });
});

// Collaudo sim-prenota-sale (19/11): le chiacchiere finte tra agenti liberi ("Ti aiuto,
// dividiamo il lavoro") finivano nel Log eventi e lo sporcavano. Ora sono solo fumetti.
describe("say (chiacchiere solo come fumetto)", () => {
  it("mostra la frase sopra l'agente senza scriverla nel Log eventi", () => {
    const id = firstId();
    const before = useStore.getState().events.length;
    useStore.getState().say(id, "→ red-agent: Ti aiuto");
    expect(useStore.getState().events.length).toBe(before);
    expect(useStore.getState().speech[id]).toMatchObject({ text: "→ red-agent: Ti aiuto" });
  });

  it("una nuova frase sostituisce la precedente", () => {
    const id = firstId();
    useStore.getState().say(id, "uno");
    const first = useStore.getState().speech[id]!.id;
    useStore.getState().say(id, "due");
    expect(useStore.getState().speech[id]).toMatchObject({ text: "due" });
    expect(useStore.getState().speech[id]!.id).not.toBe(first);
  });
});


// Stanze iconiche (23/11): la pagina ricorda che azione sta facendo ogni agente.
describe("applyRemote — fase dell'agente", () => {
  it("un evento activity aggiorna la fase senza scrivere nel Log", () => {
    const id = useStore.getState().agents[0].id;
    useStore.getState().applyRemote({ agentId: id, activity: "write" });
    expect(useStore.getState().agentActivity[id].kind).toBe("write");
    expect(useStore.getState().events).toHaveLength(0);
  });

  it("un evento activity per un agente che non c'è non crea niente", () => {
    const before = useStore.getState().agents.length;
    useStore.getState().applyRemote({ agentId: "inesistente", activity: "read" });
    expect(useStore.getState().agentActivity.inesistente).toBeUndefined();
    expect(useStore.getState().agents).toHaveLength(before);
    expect(useStore.getState().events).toHaveLength(0);
  });

  it("l'esito della CI accende la lampada del Laboratorio", () => {
    const id = useStore.getState().agents[0].id;
    useStore.getState().applyRemote({ agentId: id, ci: "failure" });
    expect(useStore.getState().labResult?.result).toBe("failure");
  });

  it("ricorda il nome breve dell'ultimo file scritto", () => {
    const id = useStore.getState().agents[0].id;
    useStore.getState().applyRemote({ agentId: id, message: "write src/app.ts" });
    expect(useStore.getState().lastWrite[id]).toBe("app.ts");
    useStore.getState().applyRemote({ agentId: id, message: "write atomico: a/uno.ts, b/due.ts" });
    expect(useStore.getState().lastWrite[id]).toBe("due.ts");
    useStore.getState().applyRemote({ agentId: id, message: "staged 3 file (atomic)" });
    expect(useStore.getState().lastWrite[id]).toBe("due.ts");
  });
});
