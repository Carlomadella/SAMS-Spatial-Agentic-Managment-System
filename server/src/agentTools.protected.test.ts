import { describe, expect, it } from "vitest";
import type { Settings } from "./config";
import { onMainBranch, protectedBranches } from "./agentTools";

// Revisione 28/11: un agente sceglie da sé il branch di un relay (relay_task). Le scritture
// dirette valgono solo fuori dai branch protetti: base del task, base del server e branch
// degli ambienti (Dev/Staging/Prod), come già per i workflow.
const s = (over: Partial<Settings> = {}) =>
  ({ baseBranch: "develop", devBranch: "dev", stagingBranch: "staging", prodBranch: "prod", ...over }) as Settings;

describe("protectedBranches", () => {
  it("unisce base del task, base del server e branch degli ambienti, senza vuoti né doppioni", () => {
    expect(protectedBranches(s(), "main").sort()).toEqual(["dev", "develop", "main", "prod", "staging"]);
    expect(protectedBranches(s({ devBranch: "", stagingBranch: "", prodBranch: "" }), "develop")).toEqual(["develop"]);
  });
});

describe("onMainBranch", () => {
  it("vale per il branch base del task e per nessun branch", () => {
    expect(onMainBranch({ branch: "develop", s: s() })).toBe(true);
    expect(onMainBranch({ branch: "", s: s() })).toBe(true);
  });

  it("vale anche per i branch degli ambienti e per la base del server", () => {
    expect(onMainBranch({ branch: "staging", s: s() })).toBe(true);
    expect(onMainBranch({ branch: "prod", s: s() })).toBe(true);
    expect(onMainBranch({ branch: "main", s: s() })).toBe(true); // base del server di default
  });

  it("non vale per un branch di lavoro", () => {
    expect(onMainBranch({ branch: "sams/ada-fix-login", s: s() })).toBe(false);
  });
});
