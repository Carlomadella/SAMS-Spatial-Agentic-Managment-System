import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "./db";
import {
  answerPermission,
  askPermission,
  cancelPermission,
  defaultPermissions,
  describeCall,
  filterOffTools,
  groupOfTool,
  groupOffered,
  loadPermissions,
  noteLiveMode,
  pendingPermission,
  resetLiveModes,
  permissionRows,
  setPermission,
  type PermissionRequest,
} from "./permissions";
import { isWorkflowPath, OUT_OF_SCOPE_LABEL, permissionGate, type ToolContext } from "./agentTools";
import { noteLiveScope, resetLiveScopes } from "./writeScope";
import { beginRun, endRun, requestCancel, TaskCancelledError } from "./taskRuns";

const req = (agentId = "a", id = "r1"): PermissionRequest => ({ id, agentId, agentName: "Blue", group: "read", groupLabel: "Leggere", tool: "gh_read_file", detail: "gh_read_file: x.ts", since: 1 });

afterEach(() => {
  cancelPermission("a");
  resetLiveModes();
  resetLiveScopes();
  vi.useRealTimers();
});

describe("permessi — regole", () => {
  it("default: «Chiedi prima» su tutti i gruppi tranne «Chiedere ai colleghi»", () => {
    const p = defaultPermissions();
    expect(Object.keys(p)).toHaveLength(10);
    const { colleagues, ...rest } = p;
    expect(Object.values(rest).every((m) => m === "ask")).toBe(true);
    // Doc «Agenti che si parlano» 01/12, D3 = b: sempre consentito, ma spegnibile.
    expect(colleagues).toBe("allow");
  });

  it("«Chiedere ai colleghi»: consentito anche senza riga salvata, spegnibile", async () => {
    const db = await openDb(":memory:");
    expect((await loadPermissions(db, "nuovo")).colleagues).toBe("allow");
    await setPermission(db, "nuovo", "colleagues", "off", "Carlo");
    expect((await loadPermissions(db, "nuovo")).colleagues).toBe("off");
    expect(groupOfTool("ask_agent")).toBe("colleagues");
  });

  it("ogni strumento esterno ha un gruppo, quelli interni no", () => {
    expect(groupOfTool("gh_read_file")).toBe("read");
    expect(groupOfTool("gh_write_files")).toBe("write");
    expect(groupOfTool("gh_merge_pr")).toBe("merge");
    expect(groupOfTool("gh_comment_pr")).toBe("comment");
    expect(groupOfTool("gh_create_issue")).toBe("comment");
    expect(groupOfTool("relay_task")).toBe("relay");
    expect(groupOfTool("gh_read_issue")).toBe("read");
    expect(groupOfTool("gh_search_code")).toBe("read");
    expect(groupOfTool("gh_delete_files")).toBe("write");
    expect(groupOfTool("gh_comment_issue")).toBe("comment");
    expect(groupOfTool("gh_trigger_workflow")).toBe("workflow");
    expect(groupOfTool("web_fetch")).toBe("web");
    expect(groupOfTool("notion_write")).toBe("notion");
    expect(groupOfTool("mcp_call")).toBe("mcp");
    for (const t of ["done", "announce_plan", "remember", "recall"]) expect(groupOfTool(t)).toBeNull();
  });

  it("un gruppo è offerto all'agente (anche nel prompt) se non è spento", () => {
    expect(groupOffered(undefined, "relay")).toBe(true);
    expect(groupOffered(defaultPermissions(), "relay")).toBe(true);
    expect(groupOffered({ ...defaultPermissions(), relay: "off" }, "relay")).toBe(false);
  });

  it("i gruppi spenti spariscono dagli strumenti offerti", () => {
    const specs = [{ name: "gh_read_file" }, { name: "web_fetch" }, { name: "done" }];
    const perms = { ...defaultPermissions(), web: "off" as const };
    expect(filterOffTools(specs, perms).map((s) => s.name)).toEqual(["gh_read_file", "done"]);
    expect(filterOffTools(specs, undefined)).toHaveLength(3);
  });

  it("mostra lo strumento con tutti gli argomenti, accorciati", () => {
    expect(describeCall("gh_read_file", { path: "src/a.ts" })).toBe('gh_read_file {"path":"src/a.ts"}');
    // un campo "innocuo" non può nascondere quello che conta davvero
    expect(describeCall("mcp_call", { title: "leggi il README", server: "s", tool: "delete_all" })).toContain('"tool":"delete_all"');
    const long = describeCall("gh_write_file", { content: "x".repeat(5000), path: "a.ts" });
    expect(long.length).toBeLessThan(400);
    expect(long.startsWith('gh_write_file {"path":"a.ts"')).toBe(true); // i campi che contano per primi
    expect(long).toContain("(+4801 caratteri)");
    const many = describeCall("gh_read_files", { paths: Array.from({ length: 25 }, (_, i) => `f${i}.ts`) });
    expect(many).toContain("f19.ts");
    expect(many).toContain("+5 voci");
  });

  it("non mostra credenziali", () => {
    const d = describeCall("mcp_call", { server: "s", tool: "t", args: { api_key: "sk-123", note: "ok", tokens: ["a", "b"] } });
    expect(d).not.toContain("sk-123");
    expect(d).toContain("[nascosto: 6 caratteri]");
    expect(d).toContain('"note":"ok"');
    const n = describeCall("mcp_call", { server: "s", tool: "t", args: { credentials: { user: "u", pass: "p1", pin: 1234 } } });
    expect(n).not.toContain("1234");
    expect(n).toContain('"user":"[nascosto: 1 caratteri]"');
    const u = describeCall("web_fetch", { url: "https://user:pw@example.com/x?q=gatti&token=abc&page=2" });
    expect(u).not.toContain(":pw@");
    expect(u).not.toContain("token=abc");
    expect(u).toContain("example.com/x?q=gatti&token=[nascosto: 3 caratteri]&page=2"); // il resto si vede
  });
});

describe("permessi — database", () => {
  it("salva la scelta e chi l'ha fatta; il resto resta al default", async () => {
    const db = await openDb(":memory:");
    await setPermission(db, "a", "read", "allow", "Carlo (owner)", 5);
    await setPermission(db, "a", "web", "off", "Anna (editor)", 6);
    const p = await loadPermissions(db, "a");
    expect(p.read).toBe("allow");
    expect(p.web).toBe("off");
    expect(p.write).toBe("ask");
    const rows = await permissionRows(db, "a");
    expect(rows.find((r) => r.group === "web")).toMatchObject({ mode: "off", updatedBy: "Anna (editor)", updatedAt: 6 });
    await setPermission(db, "a", "web", "allow", "Carlo (owner)", 7);
    expect((await loadPermissions(db, "a")).web).toBe("allow");
  });

  it("una scelta salvata sul vecchio gruppo «PR, issue e merge» vale per commentare e per il merge", async () => {
    const db = await openDb(":memory:");
    await db.run(
      "INSERT INTO agent_permissions (agent_id, grp, mode, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["a", "pr", "off", "Carlo (owner)", 3],
    );
    const p = await loadPermissions(db, "a");
    expect(p.comment).toBe("off");
    expect(p.merge).toBe("off");
    const rows = await permissionRows(db, "a");
    expect(rows.find((r) => r.group === "merge")).toMatchObject({ mode: "off", updatedBy: "Carlo (owner)", updatedAt: 3 });
    // la scelta nuova su un gruppo vince su quella vecchia, l'altro gruppo la eredita ancora
    await setPermission(db, "a", "comment", "allow", "Anna (editor)", 9);
    const q = await loadPermissions(db, "a");
    expect(q.comment).toBe("allow");
    expect(q.merge).toBe("off");
    expect((await permissionRows(db, "a")).filter((r) => r.group === "comment")).toHaveLength(1);
  });
});

describe("permessi — richieste in attesa", () => {
  it("la risposta di una persona sblocca l'agente", async () => {
    const p = askPermission(req());
    expect(pendingPermission("a")?.tool).toBe("gh_read_file");
    expect(answerPermission("a", "r1", "once")?.group).toBe("read");
    await expect(p).resolves.toBe("once");
    expect(pendingPermission("a")).toBeNull();
    expect(answerPermission("a", "r1", "once")).toBeNull();
  });

  it("la risposta vale solo per la richiesta vista, non per una arrivata dopo", async () => {
    void askPermission(req("a", "vecchia"));
    const p = askPermission({ ...req("a", "nuova"), group: "merge", tool: "gh_merge_pr" });
    expect(answerPermission("a", "vecchia", "always")).toBeNull();
    expect(pendingPermission("a")?.id).toBe("nuova");
    expect(answerPermission("a", "nuova", "deny")?.tool).toBe("gh_merge_pr");
    await expect(p).resolves.toBe("deny");
  });

  it("senza risposta scade", async () => {
    vi.useFakeTimers();
    const p = askPermission(req(), 1000);
    vi.advanceTimersByTime(1001);
    await expect(p).resolves.toBe("timeout");
  });

  it("la risposta task sblocca l'agente come le altre, senza salvare nulla", async () => {
    const p = askPermission(req());
    expect(answerPermission("a", "r1", "task")?.group).toBe("read");
    await expect(p).resolves.toBe("task");
    expect(pendingPermission("a")).toBeNull();
  });
});

const ctx = (perms: ToolContext["perms"]): ToolContext & { events: unknown[] } => {
  const events: unknown[] = [];
  return {
    s: {} as ToolContext["s"], agentId: "a", agentName: "Blue", title: "t", branch: "b", requireApproval: false,
    emit: (e) => events.push(e), wroteFiles: false, notionWrote: false, branchReady: false, doneSummary: "",
    finished: false, progress: 0, stagedFiles: [], perms, events,
  };
};

describe("permissionGate", () => {
  // Simulazione 30/11: dopo il 404 «la repo non ha CI», Sim-Dev ha chiesto di nuovo di avviare
  // il workflow e una persona ha dovuto rispondere a una richiesta che non poteva servire a niente.
  it("non chiede il permesso per riavviare la CI quando la repo è già risultata senza workflow", async () => {
    const c = { ...ctx(defaultPermissions()), ciNotRun: "no-workflows" as const };
    const p = permissionGate("gh_trigger_workflow", { workflow: "ci.yml", ref: "b" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")).toBeNull();
    expect(await p).toBeNull();
  });

  it("la prima volta il permesso per avviare la CI si chiede come sempre", async () => {
    const c = ctx(defaultPermissions());
    const p = permissionGate("gh_trigger_workflow", { workflow: "ci.yml", ref: "b" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")).toMatchObject({ group: "workflow", tool: "gh_trigger_workflow" });
    answerPermission("a", pendingPermission("a")!.id, "deny");
    expect(await p).not.toBeNull();
  });

  // Doc «Strumenti degli agenti» 28/11, D1: un workflow gira con i segreti della repo, quindi
  // scrivere o eliminare un file in .github/workflows/ lo approva sempre una persona.
  describe("file della CI", () => {
    const allowWrite = () => ({ ...defaultPermissions(), write: "allow" as const });

    it("con «Scrivere» su Consentito un file in .github/workflows/ chiede lo stesso", async () => {
      const c = ctx(allowWrite());
      const p = permissionGate("gh_write_files", { files: [{ path: "src/a.ts", content: "x" }, { path: ".github/workflows/ci.yml", content: "on: push" }] }, c);
      await Promise.resolve();
      expect(pendingPermission("a")).toMatchObject({ group: "write", groupLabel: "File della CI (.github/workflows)", tool: "gh_write_files" });
      answerPermission("a", pendingPermission("a")!.id, "once");
      expect(await p).toBeNull();
    });

    it("vale anche per gh_write_file, gh_delete_files e i percorsi scritti in modo diverso", async () => {
      for (const [tool, args] of [
        ["gh_write_file", { path: "./.GitHub/Workflows/test.yml", content: "x" }],
        ["gh_delete_files", { paths: [".github/workflows/old.yml"] }],
        // Alcuni modelli (Nemotron :free, 01/12) passano la lista come testo JSON: il
        // controllo deve vedere i percorsi lo stesso, altrimenti salterebbe.
        ["gh_write_files", { files: JSON.stringify([{ path: ".github/workflows/ci.yml", content: "on: push" }]) }],
        ["gh_delete_files", { paths: JSON.stringify([".github/workflows/old.yml"]) }],
      ] as const) {
        const c = ctx(allowWrite());
        const p = permissionGate(tool, args, c);
        await Promise.resolve();
        expect(pendingPermission("a")?.tool).toBe(tool);
        answerPermission("a", pendingPermission("a")!.id, "deny");
        expect(await p).toMatch(/non concesso/);
      }
    });

    // Revisione di sicurezza 28/11: il commit normalizza il percorso (segmenti vuoti e "."
    // tolti), quindi questi finiscono davvero in .github/workflows/ e devono chiedere.
    it("riconosce i percorsi che il commit normalizza in .github/workflows/", () => {
      for (const p of [".github//workflows/ci.yml", ".github/./workflows/ci.yml", "/./.github/workflows//ci.yml", ".GITHUB/WORKFLOWS/ci.yml", ".github\\workflows\\ci.yml"]) {
        expect(isWorkflowPath(p), p).toBe(true);
      }
      expect(isWorkflowPath(".github/workflows-old/ci.yml")).toBe(false);
      expect(isWorkflowPath("docs/.github/workflows/ci.yml")).toBe(false);
    });

    // gh_delete_files toglie gli spazi ai percorsi prima di eliminare: la guardia deve vederli uguali.
    it("riconosce i percorsi con spazi ai lati o attorno ai segmenti", async () => {
      for (const p of [" .github/workflows/ci.yml", ".github/workflows/ci.yml  ", ".github / workflows /ci.yml"]) {
        expect(isWorkflowPath(p), JSON.stringify(p)).toBe(true);
      }
      const c = ctx({ ...defaultPermissions(), write: "allow" });
      const g = permissionGate("gh_delete_files", { paths: ["  .github/workflows/ci.yml"] }, c);
      await Promise.resolve();
      expect(pendingPermission("a")?.tool).toBe("gh_delete_files");
      answerPermission("a", pendingPermission("a")!.id, "deny");
      expect(await g).toMatch(/non concesso/);
    });

    it("un percorso che il commit rifiuterebbe è trattato come file della CI (in dubbio si chiede)", () => {
      expect(isWorkflowPath(".github/workflows/../ci.yml")).toBe(true);
    });

    it("gli altri file con «Scrivere» su Consentito non chiedono", async () => {
      const c = ctx(allowWrite());
      expect(await permissionGate("gh_write_file", { path: "docs/github/workflows.md", content: "x" }, c)).toBeNull();
      expect(pendingPermission("a")).toBeNull();
    });

    it("«Approva sempre» non lascia passare da solo il prossimo file della CI", async () => {
      const c = ctx(allowWrite());
      const p = permissionGate("gh_write_file", { path: ".github/workflows/ci.yml", content: "x" }, c);
      await Promise.resolve();
      answerPermission("a", pendingPermission("a")!.id, "always");
      expect(await p).toBeNull();
      const q = permissionGate("gh_write_file", { path: ".github/workflows/ci.yml", content: "y" }, c);
      await Promise.resolve();
      expect(pendingPermission("a")?.tool).toBe("gh_write_file");
      answerPermission("a", pendingPermission("a")!.id, "deny");
      await q;
    });

    it("se le scritture vanno comunque in attesa di approvazione non chiede due volte", async () => {
      const c = { ...ctx(allowWrite()), requireApproval: true };
      expect(await permissionGate("gh_write_file", { path: ".github/workflows/ci.yml", content: "x" }, c)).toBeNull();
      expect(pendingPermission("a")).toBeNull();
    });

    it("con «Scrivere» spento resta spento", async () => {
      const c = ctx({ ...defaultPermissions(), write: "off" });
      expect(await permissionGate("gh_write_file", { path: ".github/workflows/ci.yml", content: "x" }, c)).toMatch(/spento/);
    });
  });

  // Percorsi di scrittura (design 29/11): fuori dai percorsi permessi l'agente chiede prima.
  describe("percorsi di scrittura", () => {
    const allowWrite = () => ({ ...defaultPermissions(), write: "allow" as const });
    const withScope = (perms: ToolContext["perms"], writeScope: ToolContext["writeScope"]) => ({ ...ctx(perms), writeScope });

    it("con «Scrivere» su Consentito un file fuori percorso chiede, e il dettaglio dice quali file", async () => {
      const c = withScope(allowWrite(), { allow: ["docs/"], deny: [] });
      const p = permissionGate("gh_write_files", { files: [{ path: "docs/a.md", content: "x" }, { path: "README.md", content: "y" }] }, c);
      await Promise.resolve();
      const r = pendingPermission("a");
      expect(r).toMatchObject({ group: "write", groupLabel: OUT_OF_SCOPE_LABEL, tool: "gh_write_files" });
      expect(r!.detail).toContain("Fuori dai percorsi: README.md");
      expect(r!.detail).not.toContain("Fuori dai percorsi: docs/a.md");
      answerPermission("a", r!.id, "once");
      expect(await p).toBeNull();
    });

    it("dentro i percorsi non chiede", async () => {
      const c = withScope(allowWrite(), { allow: ["docs/"], deny: ["docs/private/"] });
      expect(await permissionGate("gh_write_file", { path: "docs/a.md", content: "x" }, c)).toBeNull();
      expect(pendingPermission("a")).toBeNull();
    });

    it("vale per eliminare e per i percorsi vietati", async () => {
      const c = withScope(allowWrite(), { allow: [], deny: ["README.md"] });
      const p = permissionGate("gh_delete_files", { paths: ["README.md"] }, c);
      await Promise.resolve();
      expect(pendingPermission("a")).toMatchObject({ groupLabel: OUT_OF_SCOPE_LABEL, tool: "gh_delete_files" });
      answerPermission("a", pendingPermission("a")!.id, "deny");
      expect(await p).toMatch(/non concesso/);
    });

    it("con «Chiedi prima» la richiesta dice che il file è fuori percorso", async () => {
      const c = withScope(defaultPermissions(), { allow: ["docs/"], deny: [] });
      const p = permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c);
      await Promise.resolve();
      expect(pendingPermission("a")).toMatchObject({ groupLabel: OUT_OF_SCOPE_LABEL });
      answerPermission("a", pendingPermission("a")!.id, "deny");
      await p;
    });

    it("con l'approvazione obbligatoria non chiede due volte", async () => {
      const c = { ...withScope(allowWrite(), { allow: ["docs/"], deny: [] }), requireApproval: true };
      expect(await permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c)).toBeNull();
      expect(pendingPermission("a")).toBeNull();
    });

    it("con «Scrivere» spento resta spento", async () => {
      const c = withScope({ ...defaultPermissions(), write: "off" }, { allow: ["docs/"], deny: [] });
      expect(await permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c)).toMatch(/spento/);
    });

    it("«Approva sempre» non toglie i limiti: il prossimo file fuori chiede di nuovo", async () => {
      const c = withScope(allowWrite(), { allow: ["docs/"], deny: [] });
      const p = permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c);
      await Promise.resolve();
      answerPermission("a", pendingPermission("a")!.id, "always");
      expect(await p).toBeNull();
      expect(await permissionGate("gh_write_file", { path: "docs/b.md", content: "x" }, c)).toBeNull();
      const q = permissionGate("gh_write_file", { path: "src/b.ts", content: "y" }, c);
      await Promise.resolve();
      expect(pendingPermission("a")?.groupLabel).toBe(OUT_OF_SCOPE_LABEL);
      answerPermission("a", pendingPermission("a")!.id, "deny");
      await q;
    });

    it("limiti non letti dal database: ogni scrittura chiede", async () => {
      const c = withScope(allowWrite(), { allow: [], deny: [], unreadable: true });
      const p = permissionGate("gh_write_file", { path: "docs/a.md", content: "x" }, c);
      await Promise.resolve();
      expect(pendingPermission("a")?.groupLabel).toBe(OUT_OF_SCOPE_LABEL);
      answerPermission("a", pendingPermission("a")!.id, "deny");
      await p;
    });

    it("un cambio dei percorsi a task in corso vale subito", async () => {
      const c = withScope(allowWrite(), undefined);
      expect(await permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c)).toBeNull();
      noteLiveScope("a", { allow: ["docs/"], deny: [] });
      const p = permissionGate("gh_write_file", { path: "src/a.ts", content: "x" }, c);
      await Promise.resolve();
      expect(pendingPermission("a")?.groupLabel).toBe(OUT_OF_SCOPE_LABEL);
      answerPermission("a", pendingPermission("a")!.id, "deny");
      await p;
    });

    it("le letture non guardano i percorsi", async () => {
      const c = withScope({ ...defaultPermissions(), read: "allow" }, { allow: ["docs/"], deny: [] });
      expect(await permissionGate("gh_read_file", { path: "src/a.ts" }, c)).toBeNull();
    });
  });

  it("consentito o senza permessi: si procede", async () => {
    expect(await permissionGate("gh_read_file", {}, ctx({ ...defaultPermissions(), read: "allow" }))).toBeNull();
    expect(await permissionGate("gh_read_file", {}, ctx(undefined))).toBeNull();
    expect(await permissionGate("done", {}, ctx(defaultPermissions()))).toBeNull();
  });

  it("un gruppo spento a task in corso vale subito", async () => {
    noteLiveMode("a", "read", "off");
    expect(await permissionGate("gh_read_file", {}, ctx({ ...defaultPermissions(), read: "allow" }))).toMatch(/spento/);
  });

  it("spento: rifiutato senza chiedere", async () => {
    const r = await permissionGate("web_fetch", { url: "x" }, ctx({ ...defaultPermissions(), web: "off" }));
    expect(r).toMatch(/spento/);
    expect(pendingPermission("a")).toBeNull();
  });

  it("chiedi prima → «Approva sempre» rende il gruppo consentito per il resto del task", async () => {
    const c = ctx(defaultPermissions());
    const p = permissionGate("gh_read_file", { path: "x.ts" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")?.detail).toBe('gh_read_file {"path":"x.ts"}');
    expect(c.events).toContainEqual(expect.objectContaining({ permissionRequest: expect.objectContaining({ group: "read" }) }));
    answerPermission("a", pendingPermission("a")!.id, "always");
    expect(await p).toBeNull();
    expect(c.perms?.read).toBe("allow");
    expect(c.events).toContainEqual(expect.objectContaining({ permissionRequest: null }));
  });

  it("chiedi prima → negato: l'azione non parte", async () => {
    const c = ctx(defaultPermissions());
    const p = permissionGate("gh_merge_pr", { pr_number: 3 }, c);
    await Promise.resolve();
    answerPermission("a", pendingPermission("a")!.id, "deny");
    expect(await p).toMatch(/non concesso/);
    expect(c.perms?.merge).toBe("ask");
  });

  it("passare il lavoro a un collega chiede prima, come gli altri gruppi (scelta del 28/11)", async () => {
    const c = ctx(defaultPermissions());
    const p = permissionGate("relay_task", { target: "Sim-Dev", title: "correggi" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")).toMatchObject({ group: "relay", tool: "relay_task" });
    answerPermission("a", pendingPermission("a")!.id, "deny");
    expect(await p).toMatch(/non concesso/);
  });

  it("task annullato mentre aspetta: il ciclo si ferma", async () => {
    beginRun("a", "t");
    const p = permissionGate("gh_read_file", {}, ctx(defaultPermissions()));
    await Promise.resolve();
    requestCancel("a", "Carlo");
    cancelPermission("a");
    await expect(p).rejects.toBeInstanceOf(TaskCancelledError);
    endRun("a");
  });
});

// «Approva per questo task» (design 22/12): vale solo per il task in corso, anche fuori dai
// percorsi, ma non per i file della CI e non sopravvive al contesto del task.
describe("permissionGate — approvato per questo task", () => {
  const scope = { allow: ["docs/"], deny: [] };
  const withScope = (perms: ToolContext["perms"], writeScope: ToolContext["writeScope"]) => ({ ...ctx(perms), writeScope });

  it("«task» copre le scritture successive dello stesso task, anche fuori dai percorsi", async () => {
    const c = withScope(defaultPermissions(), scope);
    const p = permissionGate("gh_write_file", { path: "README.md", content: "x" }, c);
    await Promise.resolve();
    answerPermission("a", pendingPermission("a")!.id, "task");
    expect(await p).toBeNull();
    expect(c.taskWide).toBe(true);
    expect(await permissionGate("gh_write_file", { path: "src/x.ts", content: "y" }, c)).toBeNull();
    expect(pendingPermission("a")).toBeNull();
  });

  it("«task» non copre i file della CI: chiedono ancora", async () => {
    const c = withScope(defaultPermissions(), scope);
    const p = permissionGate("gh_write_file", { path: "README.md", content: "x" }, c);
    await Promise.resolve();
    answerPermission("a", pendingPermission("a")!.id, "task");
    await p;
    const ci = permissionGate("gh_write_file", { path: ".github/workflows/ci.yml", content: "on: push" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")).toMatchObject({ groupLabel: "File della CI (.github/workflows)" });
    answerPermission("a", pendingPermission("a")!.id, "deny");
    expect(await ci).toMatch(/non concesso/);
  });

  it("«task» non si salva: un contesto nuovo (altro task) torna a chiedere", async () => {
    const c = withScope(defaultPermissions(), scope);
    const p = permissionGate("gh_write_file", { path: "README.md", content: "x" }, c);
    await Promise.resolve();
    answerPermission("a", pendingPermission("a")!.id, "task");
    await p;
    const nuovo = permissionGate("gh_write_file", { path: "README.md", content: "x" }, withScope(defaultPermissions(), scope));
    await Promise.resolve();
    expect(pendingPermission("a")).toMatchObject({ tool: "gh_write_file" });
    answerPermission("a", pendingPermission("a")!.id, "deny");
    await nuovo;
  });
});

describe("permissionGate — approvato per questo task, percorsi vietati", () => {
  // Ruling (22/12): «task» copre i file fuori da «Solo in», ma non quelli vietati da «Mai»:
  // un divieto esplicito dell'owner non lo supera una approvazione per un task.
  it("con «task» un file vietato da «Mai» chiede ancora", async () => {
    const scope = { allow: ["docs/"], deny: ["secret/"] };
    const c = { ...ctx(defaultPermissions()), writeScope: scope };
    const p = permissionGate("gh_write_file", { path: "README.md", content: "x" }, c);
    await Promise.resolve();
    answerPermission("a", pendingPermission("a")!.id, "task");
    await p;
    const vietato = permissionGate("gh_write_file", { path: "secret/a.md", content: "x" }, c);
    await Promise.resolve();
    expect(pendingPermission("a")).toMatchObject({ tool: "gh_write_file" });
    answerPermission("a", pendingPermission("a")!.id, "deny");
    expect(await vietato).toMatch(/non concesso/);
  });
});
