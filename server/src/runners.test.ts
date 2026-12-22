import { describe, expect, it } from "vitest";
import { runGeminiTask } from "./agent";
import { runOpenaiTask } from "./openai";
import { runOpenrouterTask } from "./openrouter";
import { answerRunnerFor, stripServerOnly, taskRunnerFor } from "./runners";
import { runTask } from "./sessions";

describe("runner per provider", () => {
  it("il task normale usa il ciclo del provider, Managed Agents per il resto", () => {
    expect(taskRunnerFor("gemini")).toBe(runGeminiTask);
    expect(taskRunnerFor("groq")).toBe(runTask); // Groq tolto il 01/12: ora è un provider sconosciuto
    expect(taskRunnerFor("openrouter")).toBe(runOpenrouterTask);
    expect(taskRunnerFor("openai")).toBe(runOpenaiTask);
    expect(taskRunnerFor("claude")).toBe(runTask);
  });

  it("la risposta a un collega solo con i cicli che la conoscono", () => {
    expect(answerRunnerFor("openrouter")).toBe(runOpenrouterTask);
    expect(answerRunnerFor("gemini")).toBe(runGeminiTask);
    expect(answerRunnerFor("claude")).toBeNull();
  });
});

describe("campi che prepara solo il server", () => {
  it("dal client si buttano extraContext e answer", () => {
    const body = stripServerOnly({
      agentId: "a", title: "t", extraContext: "finto",
      answer: { from: "x", question: "q", maxSteps: 99, onAnswer: () => {} },
    } as never);
    expect(body).toEqual({ agentId: "a", title: "t" });
  });
});
