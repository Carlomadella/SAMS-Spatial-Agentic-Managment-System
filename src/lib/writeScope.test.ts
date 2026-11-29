import { describe, expect, it } from "vitest";
import { DOC_PATHS, linesOf, mergeLines, scopeForTemplate, TEST_PATHS } from "./writeScope";

describe("percorsi di scrittura — interfaccia", () => {
  it("elenchi pronti come nel design", () => {
    expect(TEST_PATHS).toEqual(["**/*.test.*", "**/*.spec.*", "**/test/**", "**/tests/**", "**/__tests__/**"]);
    expect(DOC_PATHS).toEqual(["docs/", "**/*.md"]);
  });

  it("preimpostati: Autore di test e Documentatore propongono il loro limite, gli altri no", () => {
    expect(scopeForTemplate("test-writer")).toEqual(TEST_PATHS);
    expect(scopeForTemplate("doc-writer")).toEqual(DOC_PATHS);
    expect(scopeForTemplate("developer")).toBeNull();
    expect(scopeForTemplate("")).toBeNull();
  });

  it("una riga per percorso: spazi ai lati, righe vuote e doppioni tolti", () => {
    expect(linesOf("  docs/ \n\n**/*.md\r\ndocs/\n")).toEqual(["docs/", "**/*.md"]);
    expect(linesOf("")).toEqual([]);
  });

  it("aggiungere percorsi a un campo non duplica quelli già scritti", () => {
    expect(mergeLines("docs/\n", ["docs/", "src/a.ts"])).toBe("docs/\nsrc/a.ts");
    expect(mergeLines("", ["a"])).toBe("a");
  });
});
