import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "./config";
import type { WireEvent } from "./types";

// Simulazione 30/11: alla prima scrittura sul branch della PR #3 (che esisteva già) il log
// diceva «Branch … creato». Il messaggio deve dire cosa è successo davvero.
const createBranch = vi.fn();
const writeFilesAtomic = vi.fn();
vi.mock("./github", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./github")>();
  return { ...orig, createBranch, writeFilesAtomic };
});

const { PROGRESS_START, executeTool } = await import("./agentTools");
type Ctx = Parameters<typeof executeTool>[2];

function mkCtx(events: WireEvent[]): Ctx {
  return {
    s: { baseBranch: "main", githubRepo: "o/r", notionPageId: "", openPRs: false } as Settings,
    agentId: "a",
    agentName: "Sim-Dev",
    title: "t",
    branch: "feat/x",
    requireApproval: false,
    emit: (e: WireEvent) => events.push(e),
    wroteFiles: false,
    notionWrote: false,
    branchReady: false,
    doneSummary: "",
    finished: false,
    progress: PROGRESS_START,
    stagedFiles: [],
  };
}

const messages = (events: WireEvent[]) => events.map((e) => e.message ?? "");
const write = (ctx: Ctx) => executeTool("gh_write_files", { files: [{ path: "a.md", content: "x" }], message: "m" }, ctx);

beforeEach(() => {
  createBranch.mockReset();
  writeFilesAtomic.mockReset().mockResolvedValue(undefined);
});

describe("primo commit del task sul suo branch", () => {
  it("se il branch non c'era dice che l'ha creato", async () => {
    createBranch.mockResolvedValue(true);
    const events: WireEvent[] = [];
    await write(mkCtx(events));
    expect(messages(events)).toContain("Branch feat/x creato");
  });

  it("se il branch esisteva già non dice «creato»", async () => {
    createBranch.mockResolvedValue(false);
    const events: WireEvent[] = [];
    await write(mkCtx(events));
    expect(messages(events).some((m) => /Branch feat\/x creato/.test(m))).toBe(false);
    expect(messages(events)).toContain("Lavoro sul branch esistente feat/x");
  });
});
