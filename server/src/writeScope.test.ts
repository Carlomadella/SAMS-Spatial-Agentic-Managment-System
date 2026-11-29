import { describe, expect, it } from "vitest";
import { matchesPattern, outsideScope, scopeHasLimits, validateScope } from "./writeScope";

describe("percorsi di scrittura — confronto", () => {
  it("cartella/ copre tutto quello che c'è dentro, a ogni livello", () => {
    expect(matchesPattern("docs/a.md", "docs/")).toBe(true);
    expect(matchesPattern("docs/x/y.md", "docs/")).toBe(true);
    expect(matchesPattern("docs-old/a.md", "docs/")).toBe(false);
    expect(matchesPattern("docs", "docs/")).toBe(false);
    expect(matchesPattern("src/docs/a.md", "docs/")).toBe(false);
  });

  it("** = qualunque numero di cartelle, anche zero", () => {
    expect(matchesPattern("README.md", "**/*.md")).toBe(true);
    expect(matchesPattern("docs/a.md", "**/*.md")).toBe(true);
    expect(matchesPattern("docs/a.mdx", "**/*.md")).toBe(false);
    expect(matchesPattern("src/__tests__/a.ts", "**/__tests__/**")).toBe(true);
    expect(matchesPattern("__tests__/a.ts", "**/__tests__/**")).toBe(true);
    expect(matchesPattern("src/a.test.ts", "**/*.test.*")).toBe(true);
    expect(matchesPattern("src/atest.ts", "**/*.test.*")).toBe(false);
  });

  it("* = qualunque nome dentro un solo livello", () => {
    expect(matchesPattern("src/a.ts", "src/*.ts")).toBe(true);
    expect(matchesPattern("src/x/a.ts", "src/*.ts")).toBe(false);
  });

  it("percorso esatto, maiuscole distinte", () => {
    expect(matchesPattern("README.md", "README.md")).toBe(true);
    expect(matchesPattern("readme.md", "README.md")).toBe(false);
    expect(matchesPattern("docs/README.md", "README.md")).toBe(false);
  });

  it("i caratteri speciali delle espressioni regolari valgono alla lettera", () => {
    expect(matchesPattern("a+b(1).md", "a+b(1).md")).toBe(true);
    expect(matchesPattern("axb.md", "a.b.md")).toBe(false);
  });

  it("file e righe si normalizzano come il commit", () => {
    expect(matchesPattern("./docs//a.md", "docs/")).toBe(true);
    expect(matchesPattern("  docs/a.md ", "docs/")).toBe(true);
    expect(matchesPattern("docs/a.md", "/docs/")).toBe(true);
    // senza "/" finale è il percorso esatto "docs", non la cartella
    expect(matchesPattern("docs/a.md", "./docs")).toBe(false);
    expect(matchesPattern("docs", "./docs")).toBe(true);
  });

  // Il commit non tratta "\" come "/" né toglie gli spazi dentro il percorso: un file così
  // finisce altrove (es. "docs\a.md" nella radice). Nel dubbio non corrisponde a niente.
  it("un file con \\ o spazi attorno a una cartella non corrisponde a nessuna riga", () => {
    expect(matchesPattern("docs\\a.md", "docs/")).toBe(false);
    expect(matchesPattern("docs /a.md", "docs/")).toBe(false);
    expect(outsideScope(["docs\\a.md"], { allow: [], deny: ["docs/"] })).toEqual(["docs\\a.md"]);
  });
});

describe("percorsi di scrittura — regola", () => {
  const scope = (allow: string[], deny: string[] = []) => ({ allow, deny });

  it("senza limiti nessun file è fuori", () => {
    expect(outsideScope(["a.ts", "README.md"], undefined)).toEqual([]);
    expect(outsideScope(["a.ts"], scope([]))).toEqual([]);
  });

  it("«Solo in» non vuoto: fuori chi non corrisponde a nessuna riga", () => {
    expect(outsideScope(["docs/a.md", "src/a.ts"], scope(["docs/"]))).toEqual(["src/a.ts"]);
  });

  it("«Mai» vince su «Solo in»", () => {
    expect(outsideScope(["docs/a.md", "docs/secret.md"], scope(["docs/"], ["docs/secret.md"]))).toEqual(["docs/secret.md"]);
    expect(outsideScope(["README.md", "src/a.ts"], scope([], ["README.md"]))).toEqual(["README.md"]);
  });

  it("un file con .. o non normalizzabile è fuori (in dubbio si chiede)", () => {
    expect(outsideScope(["docs/../src/a.ts"], scope(["docs/"]))).toEqual(["docs/../src/a.ts"]);
    expect(outsideScope(["docs/../README.md"], scope([], ["README.md"]))).toEqual(["docs/../README.md"]);
    expect(outsideScope([""], scope([], ["README.md"]))).toEqual([""]);
  });

  it("una riga di «Mai» non leggibile vieta tutto, una di «Solo in» non permette nulla", () => {
    expect(outsideScope(["a.ts"], scope([], ["../x"]))).toEqual(["a.ts"]);
    expect(outsideScope(["a.ts"], scope(["../x"]))).toEqual(["a.ts"]);
  });

  it("limiti non letti dal database: ogni file è fuori", () => {
    expect(outsideScope(["a.ts", "b.ts"], { allow: [], deny: [], unreadable: true })).toEqual(["a.ts", "b.ts"]);
  });

  it("scopeHasLimits", () => {
    expect(scopeHasLimits(undefined)).toBe(false);
    expect(scopeHasLimits(scope([]))).toBe(false);
    expect(scopeHasLimits(scope(["docs/"]))).toBe(true);
    expect(scopeHasLimits(scope([], ["x"]))).toBe(true);
    expect(scopeHasLimits({ allow: [], deny: [], unreadable: true })).toBe(true);
  });
});

describe("percorsi di scrittura — validazione", () => {
  it("toglie righe vuote, spazi ai lati e doppioni", () => {
    expect(validateScope({ allow: ["  docs/ ", "", "docs/", "**/*.md"], deny: [] })).toEqual({ ok: true, scope: { allow: ["docs/", "**/*.md"], deny: [] } });
  });

  it("elenchi assenti = vuoti", () => {
    expect(validateScope({})).toEqual({ ok: true, scope: { allow: [], deny: [] } });
  });

  it("rifiuta più di 50 righe", () => {
    const r = validateScope({ allow: Array.from({ length: 51 }, (_, i) => `f${i}.ts`) });
    expect(r.ok).toBe(false);
  });

  it("rifiuta una riga oltre 200 caratteri", () => {
    expect(validateScope({ deny: ["a".repeat(201)] }).ok).toBe(false);
    expect(validateScope({ deny: ["a".repeat(200)] }).ok).toBe(true);
  });

  it("rifiuta .. e righe che non indicano niente", () => {
    for (const bad of ["../x", "docs/../x", "/", ".", "./", "//"]) expect(validateScope({ allow: [bad] }).ok, bad).toBe(false);
  });

  it("rifiuta elenchi che non sono liste di testi", () => {
    expect(validateScope({ allow: "docs/" }).ok).toBe(false);
    expect(validateScope({ deny: [3] }).ok).toBe(false);
  });
});
