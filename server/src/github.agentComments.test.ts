import { describe, expect, it } from "vitest";
import { agentOfComment, otherAgentsCommentsPrompt, signAgentComment } from "./github";

// Doc «Agenti che si parlano» 01/12: gli agenti leggono sempre i commenti degli altri agenti;
// su GitHub scrivono tutti con lo stesso account, quindi SAMS firma i loro commenti.
describe("firma dei commenti degli agenti", () => {
  it("aggiunge la firma in fondo, una volta sola", () => {
    const signed = signAgentComment("Revisione fatta.", "Sim-Revisore");
    expect(signed).toBe("Revisione fatta.\n\n— Sim-Revisore (agente SAMS)");
    expect(signAgentComment(signed, "Sim-Revisore")).toBe(signed);
  });

  it("dalla firma si ricava l'agente", () => {
    expect(agentOfComment("ok\n\n— Sim-Dev (agente SAMS)")).toBe("Sim-Dev");
    expect(agentOfComment("ok\n\n— Sim-Dev (agente SAMS)\n")).toBe("Sim-Dev");
    expect(agentOfComment("commento di una persona")).toBeNull();
  });
});

describe("commenti degli altri agenti nel primo messaggio", () => {
  const c = (body: string, created_at: string, author_association = "COLLABORATOR") => ({
    user: { login: "MadKid8" }, author_association, created_at, body,
  });
  const by = (name: string, text: string) => signAgentComment(text, name);

  it("solo altri agenti fidati, più recenti prima, con intestazione", () => {
    const out = otherAgentsCommentsPrompt(3, [
      c(by("Sim-Revisore", "vecchio"), "2026-11-20T10:00:00Z"),
      c(by("Sim-Collaudatore", "mio"), "2026-11-21T10:00:00Z"),
      c("di una persona", "2026-11-22T10:00:00Z"),
      c(by("Sim-Dev", "esterno finto"), "2026-11-23T10:00:00Z", "NONE"),
      c(by("Sim-Dev", "recente"), "2026-11-24T10:00:00Z"),
    ], "Sim-Collaudatore");
    expect(out.startsWith("Commenti degli altri agenti sulla PR #3")).toBe(true);
    expect(out.indexOf("recente")).toBeLessThan(out.indexOf("vecchio"));
    expect(out).not.toContain("mio");
    expect(out).not.toContain("di una persona");
    expect(out).not.toContain("esterno finto");
  });

  it("al massimo 10 commenti e 6000 caratteri; niente se non ce ne sono", () => {
    const many = Array.from({ length: 15 }, (_, i) => c(by("Sim-Dev", `n${i} ` + "x".repeat(1500)), `2026-11-${String(10 + i).padStart(2, "0")}T00:00:00Z`));
    const out = otherAgentsCommentsPrompt(3, many, "Sim-Collaudatore");
    expect(out.length).toBeLessThanOrEqual(6000);
    expect((out.match(/— Sim-Dev/g) ?? []).length).toBeLessThanOrEqual(10);
    expect(out).toContain("n14");
    expect(otherAgentsCommentsPrompt(3, [], "x")).toBe("");
  });
});
