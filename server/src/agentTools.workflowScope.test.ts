import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "./config";
import type { WireEvent } from "./types";
import { HttpError } from "./http";

// Simulazione 30/11: dopo il rifiuto di GitHub per lo scope workflow mancante, Sim-Collaudatore
// ha chiesto subito di riprovare con gh_write_file (stesso errore garantito) e una persona ha
// dovuto rispondere a una richiesta inutile.
const writeFile = vi.fn();
const writeFilesAtomic = vi.fn();
const createBranch = vi.fn();
vi.mock("./github", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./github")>();
  return { ...orig, writeFile, writeFilesAtomic, createBranch };
});

const { PROGRESS_START, executeTool } = await import("./agentTools");
const { WORKFLOW_SCOPE_HINT } = await import("./github");
const { defaultPermissions, pendingPermission } = await import("./permissions");
type Ctx = Parameters<typeof executeTool>[2];

function mkCtx(events: WireEvent[]): Ctx {
  return {
    s: { baseBranch: "main", githubRepo: "o/r", notionPageId: "", openPRs: false } as Settings,
    agentId: "coll",
    agentName: "Sim-Collaudatore",
    title: "t",
    branch: "feat/x",
    requireApproval: false,
    emit: (e: WireEvent) => events.push(e),
    wroteFiles: false,
    notionWrote: false,
    branchReady: true,
    doneSummary: "",
    finished: false,
    progress: PROGRESS_START,
    stagedFiles: [],
  };
}

beforeEach(() => {
  writeFile.mockReset();
  writeFilesAtomic.mockReset();
  createBranch.mockReset().mockResolvedValue(false);
});

describe("scope workflow mancante", () => {
  it("dopo il rifiuto dice all'agente di non riprovare", async () => {
    writeFilesAtomic.mockRejectedValue(new HttpError(404, WORKFLOW_SCOPE_HINT));
    const r = await executeTool("gh_write_files", { files: [{ path: ".github/workflows/ci.yml", content: "on: push" }] }, mkCtx([]));
    expect(r).toMatch(/permesso «workflow»/);
    expect(r).toMatch(/Non riprovare/);
  });

  it("un secondo tentativo su .github/workflows non chiede il permesso e non chiama GitHub", async () => {
    writeFilesAtomic.mockRejectedValue(new HttpError(404, WORKFLOW_SCOPE_HINT));
    const ctx = { ...mkCtx([]), perms: defaultPermissions() };
    ctx.perms = { ...ctx.perms, write: "allow" }; // il primo passa senza chiedere: il file CI chiederebbe, lo approviamo noi
    const first = executeTool("gh_write_files", { files: [{ path: ".github/workflows/ci.yml", content: "on: push" }] }, ctx);
    await Promise.resolve();
    const { answerPermission } = await import("./permissions");
    const p = pendingPermission("coll");
    if (p) answerPermission("coll", p.id, "once");
    await first;
    const second = await executeTool("gh_write_file", { path: ".github/workflows/ci.yml", content: "on: push" }, ctx);
    expect(pendingPermission("coll")).toBeNull();
    expect(writeFile).not.toHaveBeenCalled();
    expect(second).toMatch(/GIÀ VERIFICATO/);
  });
});
