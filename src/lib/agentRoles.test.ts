import { describe, expect, it } from "vitest";
import { canonicalRole, cleanRole, roleSuggestions } from "./agentRoles";
import { AGENT_TEMPLATES } from "./agentTemplates";

// Collaudo sim-prenota-sale: gli agenti iniziali del mondo salvato avevano ruoli
// vecchi (Backend, QA, Reviewer, Workflows, DevOps) che server e inspector non
// riconoscevano.
describe("canonicalRole", () => {
  it("traduce i ruoli vecchi nel ruolo equivalente", () => {
    expect(canonicalRole("Backend")).toBe("Generalist");
    expect(canonicalRole("DevOps")).toBe("Generalist");
    expect(canonicalRole("Workflows")).toBe("Generalist");
    expect(canonicalRole("QA")).toBe("Tester");
    expect(canonicalRole("Reviewer")).toBe("Revisore");
  });
  it("lascia invariati i ruoli già validi e quelli sconosciuti", () => {
    expect(canonicalRole("Architetto")).toBe("Architetto");
    expect(canonicalRole(" tester ")).toBe("Tester");
    expect(canonicalRole("Astronauta")).toBe("Astronauta");
  });
});

describe("ruolo come etichetta libera (collaudo 21/11, 6.4 B)", () => {
  it("i suggerimenti contengono i 5 ruoli e i nomi dei preimpostati, senza doppioni", () => {
    const list = roleSuggestions(AGENT_TEMPLATES);
    for (const r of ["Generalist", "Tester", "Revisore", "Documentatore", "Architetto", "Ricercatore", "Custode della CI"]) {
      expect(list).toContain(r);
    }
    const lower = list.map((r) => r.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });
  it("cleanRole toglie gli spazi ai lati", () => {
    expect(cleanRole("  Ricercatore ")).toBe("Ricercatore");
  });
  it("cleanRole: vuoto diventa Generalist", () => {
    expect(cleanRole("   ")).toBe("Generalist");
  });
  it("cleanRole taglia a 40 caratteri", () => {
    expect(cleanRole("x".repeat(60))).toHaveLength(40);
  });
});
