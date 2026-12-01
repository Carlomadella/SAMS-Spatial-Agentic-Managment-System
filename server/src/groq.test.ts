import { afterEach, describe, expect, it } from "vitest";
import { getSettings } from "./config";
import { groqModel } from "./groq";
import { buildEndpoints } from "./llmFallback";

// Groq ha ritirato llama-3.3-70b-versatile e llama-3.1-8b-instant dai piani gratuito e
// developer il 16/08/2026 (console.groq.com/docs/deprecations); sostituti consigliati:
// openai/gpt-oss-120b (o qwen) e openai/gpt-oss-20b. SAMS accettava solo nomi «llama…».
const settings = getSettings();
const before = settings.model;
afterEach(() => {
  settings.model = before;
});

describe("groqModel", () => {
  it("il default è openai/gpt-oss-120b, il sostituto indicato da Groq", () => {
    settings.model = "gemini-2.5-flash";
    expect(groqModel()).toBe("openai/gpt-oss-120b");
  });

  it("accetta i modelli attuali di Groq", () => {
    for (const m of ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b", "llama-3.3-70b-versatile"]) {
      settings.model = m;
      expect(groqModel()).toBe(m);
    }
  });

  it("non prende un modello di un altro provider", () => {
    for (const m of ["nvidia/nemotron-3-ultra-550b-a55b:free", "gpt-4o-mini", "openai/gpt-oss-120b:free", "claude-sonnet-4-6"]) {
      settings.model = m;
      expect(groqModel()).toBe("openai/gpt-oss-120b");
    }
  });
});

describe("Groq come riserva", () => {
  it("usa un modello che Groq offre ancora gratis", () => {
    const eps = buildEndpoints({ ...settings, groqApiKey: "gsk_x" }, "openrouter", "m", ["openrouter", "groq"]);
    expect(eps.find((e) => e.id === "groq")?.model).toBe("openai/gpt-oss-120b");
  });
});
