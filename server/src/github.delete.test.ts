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

// Doc 28/11, D1: chi ha collegato GitHub prima del 28/11 ha solo lo scope "repo". GitHub
// rifiuta un commit che tocca .github/workflows/ con un messaggio in inglese: va tradotto
// in cosa fare.
describe("commit di un workflow senza lo scope workflow", () => {
  it("spiega come dare il permesso", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/git/ref/heads/")) return json(200, { object: { sha: "h" } });
      if (u.includes("/git/commits/h")) return json(200, { tree: { sha: "t" } });
      if (u.endsWith("/git/trees")) return json(201, { sha: "t2" });
      if (u.endsWith("/git/commits")) return json(201, { sha: "c2" });
      return json(422, { message: "refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope" });
    }));
    await expect(writeFilesAtomic([{ path: ".github/workflows/ci.yml", content: "on: push" }], "b", "ci")).rejects.toThrow(
      /permesso «workflow».*Il tuo GitHub.*Scollega.*Collega GitHub/,
    );
  });
});

// Simulazione 30/11: con il collegamento senza lo scope workflow GitHub non ha risposto col
// messaggio «without workflow scope» ma con un 404 alla creazione dell'albero. Anche quel
// 404 va spiegato, ma solo se il commit tocca .github/workflows/.
describe("404 nel commit di un workflow", () => {
  const stub404OnTree = () =>
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/git/ref/heads/")) return json(200, { object: { sha: "h" } });
      if (u.includes("/git/commits/h")) return json(200, { tree: { sha: "t" } });
      if (u.endsWith("/git/trees")) return json(404, { message: "Not Found" });
      return json(200, {});
    }));

  it("spiega come dare il permesso workflow", async () => {
    stub404OnTree();
    await expect(writeFilesAtomic([{ path: ".github/workflows/ci.yml", content: "on: push" }], "b", "ci")).rejects.toThrow(
      /permesso «workflow».*Il tuo GitHub.*Scollega.*Collega GitHub/,
    );
  });

  it("per un commit senza file della CI resta il 404 di GitHub", async () => {
    stub404OnTree();
    await expect(writeFilesAtomic([{ path: "src/a.ts", content: "x" }], "b", "m")).rejects.toThrow(/404/);
    await expect(writeFilesAtomic([{ path: "src/a.ts", content: "x" }], "b", "m")).rejects.not.toThrow(/workflow/);
  });
});
