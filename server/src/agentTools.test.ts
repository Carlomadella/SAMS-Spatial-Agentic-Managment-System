import { describe, expect, it } from "vitest";
import type { Settings } from "./config";
import { answerShape, answerStepSpecs, buildToolSpecs, makeBranch, MAX_STEPS, recordPartial, slugify, str, toGeminiDecls, toGroqTools, truncate } from "./agentTools";
import { defaultPermissions, filterOffTools, PERM_GROUPS } from "./permissions";

const baseSettings = { baseBranch: "main" } as Settings;

describe("string helpers", () => {
  it("slugify lowercases, strips punctuation and caps length", () => {
    expect(slugify("Hello, World!")).toBe("hello-world");
    expect(slugify("   ")).toBe("task"); // empty → fallback
    expect(slugify("a".repeat(60)).length).toBeLessThanOrEqual(40);
  });

  it("makeBranch produces a sams/<agent>/<slug>-<ts> branch", () => {
    const b = makeBranch("Red Agent", "Fix the bug");
    expect(b).toMatch(/^sams\/red-agent\/fix-the-bug-[a-z0-9]+$/);
  });

  it("truncate adds an ellipsis only when over the limit", () => {
    expect(truncate("hello", 10)).toBe("hello");
    expect(truncate("hello world", 5)).toBe("hell…");
  });

  it("str coerces non-strings safely", () => {
    expect(str("x")).toBe("x");
    expect(str(undefined)).toBe("");
    expect(str(null)).toBe("");
    expect(str(42)).toBe("42");
    expect(str({ a: 1 })).toBe('{"a":1}');
  });
});

describe("testi degli strumenti (28/11)", () => {
  const specs = buildToolSpecs(baseSettings, { repoEnabled: false, notionEnabled: false });
  const desc = (n: string) => specs.find((t) => t.name === n)?.description ?? "";

  it("relay_task non propone ruoli fissi: si indica il nome dell'agente", () => {
    expect(desc("relay_task")).not.toMatch(/Tester|Revisore|Documentatore|Architetto/);
    expect(desc("relay_task")).toMatch(/nome/);
  });

  it("web_fetch descrive gli indirizzi che il server accetta davvero (http e https)", () => {
    expect(desc("web_fetch")).toMatch(/http:\/\/ o https:\/\//);
  });
});

describe("buildToolSpecs gating", () => {
  it("includes gh_* tools only when repo is enabled", () => {
    const names = buildToolSpecs(baseSettings, { repoEnabled: true, notionEnabled: false }).map((t) => t.name);
    expect(names).toContain("gh_read_file");
    expect(names).toContain("gh_write_file");
    expect(names).toContain("gh_write_files");
    expect(names).toContain("gh_pr_status");
    expect(names).toContain("gh_ci_jobs");
    expect(names).toContain("gh_read_issue");
    expect(names).toContain("gh_comment_issue");
    expect(names).not.toContain("notion_write");
  });

  it("includes notion_* tools only when notion is enabled", () => {
    const names = buildToolSpecs(baseSettings, { repoEnabled: false, notionEnabled: true }).map((t) => t.name);
    expect(names).toContain("notion_write");
    expect(names).toContain("notion_create_page");
    expect(names).toContain("notion_add_row");
    expect(names).toContain("notion_update_row");
    expect(names).not.toContain("gh_read_file");
  });

  it("always includes the universal tools (memory/plan/web/relay/colleghi/done)", () => {
    const names = buildToolSpecs(baseSettings, { repoEnabled: false, notionEnabled: false }).map((t) => t.name);
    expect(names).toEqual(["remember", "recall", "announce_plan", "web_fetch", "relay_task", "ask_agent", "done"]);
  });

  it("includes mcp_call only when MCP servers are configured, listing them", () => {
    const off = buildToolSpecs(baseSettings, { repoEnabled: false, notionEnabled: false }).map((t) => t.name);
    expect(off).not.toContain("mcp_call");

    const s = { baseBranch: "main", mcpServers: JSON.stringify([{ name: "drive", url: "https://x" }]) } as Settings;
    const specs = buildToolSpecs(s, { repoEnabled: false, notionEnabled: false, mcpEnabled: true });
    const mcp = specs.find((t) => t.name === "mcp_call");
    expect(mcp).toBeDefined();
    expect(mcp?.description).toContain("drive");
  });

  it("interpolates the base branch into gh tool descriptions", () => {
    const specs = buildToolSpecs({ baseBranch: "develop" } as Settings, { repoEnabled: true, notionEnabled: false });
    const read = specs.find((t) => t.name === "gh_read_file");
    expect(read?.description).toContain("develop");
  });
});

describe("provider adapters keep the spec set in sync", () => {
  const specs = buildToolSpecs(baseSettings, { repoEnabled: true, notionEnabled: true });

  it("toGeminiDecls maps schema → parametersJsonSchema for every spec", () => {
    const decls = toGeminiDecls(specs);
    expect(decls).toHaveLength(specs.length);
    expect(decls.every((d) => "parametersJsonSchema" in d)).toBe(true);
    expect(decls.map((d) => d.name)).toEqual(specs.map((s) => s.name));
  });

  it("toGroqTools wraps each spec in a function envelope", () => {
    const tools = toGroqTools(specs);
    expect(tools).toHaveLength(specs.length);
    expect(tools.every((t) => t.type === "function" && "parameters" in t.function)).toBe(true);
    expect(tools.map((t) => t.function.name)).toEqual(specs.map((s) => s.name));
  });
});

// Simulazione 24/11: nel turno di chiusura il modello ha scritto `done` come testo XML.
describe("recordPartial", () => {
  it("testo normale → risultato parziale", () => {
    const ctx = { doneSummary: "" };
    recordPartial(ctx, "  ho letto metà dei file  ");
    expect(ctx.doneSummary).toBe("Risultato parziale (passi esauriti): ho letto metà dei file");
  });

  it("un done scritto nel testo → si usa il suo riassunto, senza XML", () => {
    const ctx = { doneSummary: "" };
    recordPartial(ctx, "<tool_call>\n<function=done>\n<parameter=summary>\n## Revisione\nDue errori.\n</parameter>\n</function>\n</tool_call>");
    expect(ctx.doneSummary).toBe("Risultato parziale (passi esauriti): ## Revisione\nDue errori.");
  });
});

// «Domanda a un collega» (01/12): lo strumento e il modo risposta del collega.
describe("ask_agent e modo risposta", () => {
  const all = () => buildToolSpecs({ baseBranch: "main", notionPageId: "x" } as Settings, { repoEnabled: true, notionEnabled: true, mcpEnabled: true });

  it("ask_agent è tra gli strumenti e sparisce se «Chiedere ai colleghi» è spento", () => {
    expect(all().map((t) => t.name)).toContain("ask_agent");
    const off = { ...defaultPermissions(), colleagues: "off" as const };
    expect(filterOffTools(all(), off).map((t) => t.name)).not.toContain("ask_agent");
  });

  it("in modo risposta restano solo gli strumenti di lettura e done", () => {
    const names = answerStepSpecs(all()).map((t) => t.name).sort();
    const read = PERM_GROUPS.find((g) => g.id === "read")!.tools;
    expect(names).toEqual([...read, "done"].sort());
  });

  it("answerShape: con body.answer pochi passi e solo lettura, senza tutto come prima", () => {
    const onAnswer = () => {};
    const ans = answerShape({ agentId: "d", title: "t", answer: { from: "a", question: "q", maxSteps: 4, onAnswer } }, all());
    expect(ans.maxSteps).toBe(4);
    expect(ans.answerMode).toBe(true);
    expect(ans.specs.map((t) => t.name)).not.toContain("gh_write_files");
    const normal = answerShape({ agentId: "d", title: "t" }, all());
    expect(normal).toEqual({ specs: all(), maxSteps: MAX_STEPS, answerMode: false });
  });
});
