import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./config", () => ({
  getSettings: () => ({ githubRepo: "o/r", githubToken: "t", baseBranch: "main" }),
}));

const { writeFilesAtomic } = await import("./github");

afterEach(() => vi.unstubAllGlobals());

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Doc «Strumenti degli agenti» 28/11, D2.2: un agente non poteva cancellare né rinominare
// un file. Nel commit atomico un file da eliminare è una voce dell'albero con sha null.
describe("writeFilesAtomic con file da eliminare", () => {
  it("scrive i file nuovi e toglie quelli da eliminare nello stesso commit", async () => {
    const f = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes("/git/ref/heads/")) return json(200, { object: { sha: "head1" } });
      if (url.includes("/git/commits/head1")) return json(200, { tree: { sha: "tree1" } });
      if (url.endsWith("/git/trees")) return json(201, { sha: "tree2" });
      if (url.endsWith("/git/commits")) return json(201, { sha: "commit2" });
      return json(200, {});
    });
    vi.stubGlobal("fetch", f);
    await writeFilesAtomic(
      [{ path: "src/nuovo.ts", content: "x" }, { path: "src/vecchio.ts", content: "", delete: true }],
      "b",
      "rinomina vecchio → nuovo",
    );
    const treeCall = f.mock.calls.find(([u]) => String(u).endsWith("/git/trees"))!;
    const tree = JSON.parse(String(treeCall[1]!.body)).tree;
    expect(tree).toEqual([
      { path: "src/nuovo.ts", mode: "100644", type: "blob", content: "x" },
      { path: "src/vecchio.ts", mode: "100644", type: "blob", sha: null },
    ]);
  });
});
