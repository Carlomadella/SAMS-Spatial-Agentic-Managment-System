import { describe, expect, it } from "vitest";
import { buildPublicSnapshot, readonlyAuthorized, type PublicSnapshotInput } from "./publicView";

describe("readonlyAuthorized", () => {
  it("is open when no token is configured", () => {
    expect(readonlyAuthorized("", undefined)).toBe(true);
    expect(readonlyAuthorized("", "whatever")).toBe(true);
  });

  it("requires an exact match when configured", () => {
    expect(readonlyAuthorized("s3cret", "s3cret")).toBe(true);
    expect(readonlyAuthorized("s3cret", "wrong")).toBe(false);
    expect(readonlyAuthorized("s3cret", undefined)).toBe(false);
    expect(readonlyAuthorized("s3cret", "s3cre")).toBe(false); // different length
  });
});

const input = (): PublicSnapshotInput => ({
  now: 1000,
  status: { provider: "gemini", ready: true, repo: "acme/app", baseBranch: "main", model: "flash" },
  metrics: {
    tasksStarted: 4,
    tasksCompleted: 3,
    errors: 1,
    uptimeSec: 120,
    lifetime: { total: 40, completed: 33, tokens: 5000 },
  },
  board: [
    { user: "ada", stage: "tree", growth: 80, waterings: 12 },
    { user: "linus", stage: "sprout", growth: 20, waterings: 30 },
  ],
});

describe("buildPublicSnapshot", () => {
  it("flattens status, metrics and garden into a read-only view", () => {
    const s = buildPublicSnapshot({ ...input(), exposeRepo: true });
    expect(s.generatedAt).toBe(1000);
    expect(s.runtime).toEqual({ provider: "gemini", ready: true, repo: "acme/app", baseBranch: "main", model: "flash" });
    expect(s.metrics.tasksCompleted).toBe(3);
    expect(s.metrics.lifetimeTokens).toBe(5000);
    expect(s.garden.contributors).toBe(2);
    expect(s.garden.totalWaterings).toBe(42);
  });

  it("ranks the top gardens by waterings", () => {
    const s = buildPublicSnapshot(input());
    expect(s.garden.top.map((g) => g.user)).toEqual(["linus", "ada"]);
  });

  it("defaults lifetime to zeros when absent", () => {
    const i = input();
    delete i.metrics.lifetime;
    const s = buildPublicSnapshot(i);
    expect(s.metrics.lifetimeTasks).toBe(0);
    expect(s.metrics.lifetimeTokens).toBe(0);
  });

  it("includes the world summary, defaulting to zeros when absent", () => {
    expect(buildPublicSnapshot(input()).world).toEqual({ agents: 0, working: 0, idle: 0 });
    const s = buildPublicSnapshot({ ...input(), world: { agents: 5, working: 2, idle: 3 } });
    expect(s.world).toEqual({ agents: 5, working: 2, idle: 3 });
  });

  it("includes live viewers, defaulting to 0 and clamping to a non-negative int", () => {
    expect(buildPublicSnapshot(input()).viewers).toBe(0);
    expect(buildPublicSnapshot({ ...input(), viewers: 3 }).viewers).toBe(3);
    expect(buildPublicSnapshot({ ...input(), viewers: -2 }).viewers).toBe(0);
    expect(buildPublicSnapshot({ ...input(), viewers: 2.9 }).viewers).toBe(2);
  });
});

describe("buildPublicSnapshot: repo solo dietro il token (revisione 28/11)", () => {
  it("senza exposeRepo nasconde repo e branch base", () => {
    const s = buildPublicSnapshot(input());
    expect(s.runtime.repo).toBe("");
    expect(s.runtime.baseBranch).toBe("");
    expect(s.runtime.provider).toBe("gemini");
  });

  it("con exposeRepo li mostra", () => {
    const s = buildPublicSnapshot({ ...input(), exposeRepo: true });
    expect(s.runtime.repo).toBe("acme/app");
    expect(s.runtime.baseBranch).toBe("main");
  });
});
