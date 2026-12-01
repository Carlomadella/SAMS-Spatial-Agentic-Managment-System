// Quale ciclo fa girare un task, per provider. Sta qui e non in server.ts perché lo usano
// sia i task normali sia le risposte ai colleghi (ask_agent, 01/12), e così si può testare.
import { runGeminiTask } from "./agent";
import { runGroqTask } from "./groq";
import { runOpenaiTask } from "./openai";
import { runOpenrouterTask } from "./openrouter";
import { runTask } from "./sessions";
import type { AssignBody, WireEvent } from "./types";

export type TaskRunner = (body: AssignBody, emit: (e: WireEvent) => void) => Promise<void>;

/** Il ciclo del task normale (Managed Agents per i provider senza ciclo proprio). */
export function taskRunnerFor(provider: string): TaskRunner {
  return answerRunnerFor(provider) ?? runTask;
}

/** Il ciclo che sa rispondere a un collega (body.answer); null = provider senza. */
export function answerRunnerFor(provider: string): TaskRunner | null {
  return provider === "gemini" ? runGeminiTask
    : provider === "groq" ? runGroqTask
    : provider === "openrouter" ? runOpenrouterTask
    : provider === "openai" ? runOpenaiTask
    : null;
}

/** Il body di /api/assign senza i campi che prepara solo il server. */
export function stripServerOnly(body: AssignBody): AssignBody {
  const { extraContext: _extra, answer: _answer, ...rest } = body;
  return rest;
}
