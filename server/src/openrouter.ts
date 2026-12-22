import { firstUserMessage } from "./agentTools";
import { permissionsForTask, writeScopeForTask } from "./permissionsLive";
import { filterOffTools, groupOffered } from "./permissions";
import { noteRequest } from "./usageLive";
import { parseTextToolCalls, stripTextToolCalls } from "./textToolCalls";
import { getSettings } from "./config";
import { effectiveSettings } from "./github";
import { composeAnswerSystem, composeSystem, loadProjectGuide } from "./agent";
import { notionConfigured } from "./notion";
import { parseMcpServers } from "./mcp";
import { llmTimeoutMs, retryMessage, type RetryReason } from "./llmTimeout";
import { buildEndpoints, chatWithFallback, fallbackMessage, type FallbackWhy } from "./llmFallback";
import { isQuotaExhausted, noteEngineExhausted, noteEngineSuccess } from "./engineState";
import type { AssignBody, WireEvent } from "./types";
import {
  concludeWithAnswer,
  answerShape,
  finalStepSpecs,
  CLOSING_PROMPT,
  recordPartial,
  PROGRESS_START,
  THOUGHT_LIMIT,
  buildToolSpecs,
  executeTool,
  finalizeTask,
  makeBranch,
  toGroqTools,
  truncate,
  type ToolContext,
} from "./agentTools";

// OpenRouter espone un endpoint OpenAI-compatible identico a quello di OpenAI, così
// riusiamo lo stesso formato di messaggi/tool. Con un modello ":free" specifico si
// resta sul piano gratuito con un comportamento prevedibile (a differenza del
// router random `openrouter/free`, che cambia modello a ogni richiesta e rende
// fragile il tool calling in un loop multi-step).
// L'URL dell'endpoint (e quelli dei provider di riserva) sta in llmFallback.ts.
// I modelli free ruotano nel catalogo di OpenRouter: se questo sparisce, basta
// cambiarlo dalle Impostazioni (o via SAMS_MODEL). Va bene qualunque id ":free"
// che supporti i tool.
const DEFAULT_OPENROUTER_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
const MAX_RETRIES = 5;
const MAX_BACKOFF_MS = 30000;

// Header opzionali consigliati da OpenRouter per attribuzione/ranking (non richiesti).
const OR_REFERER = "https://github.com/Carlomadella/SAMS-Spatial-Agentic-Managment-System";
// Solo ASCII: i valori degli header HTTP devono essere ByteString. Con un "—" qui
// fetch rifiutava ogni richiesta prima di spedirla (TypeError), e OpenRouter non
// ha mai funzionato dal 2026-07-06 al 2026-11-10.
const OR_TITLE = "SAMS - Spatial Agentic Management System";

/** Header di ogni chiamata a OpenRouter (esportati per il test: devono passare `new Headers`). */
export function openrouterHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": OR_REFERER,
    "X-Title": OR_TITLE,
  };
}

export function openrouterModel(): string {
  const s = getSettings();
  const m = s.model?.trim();
  // Gli id OpenRouter hanno forma "vendor/modello[:free]" — riconoscibili dallo "/".
  return m && m.includes("/") ? m : DEFAULT_OPENROUTER_MODEL;
}

type OpenRouterTool = ReturnType<typeof toGroqTools>[number];

interface OpenRouterMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

interface OpenRouterResponse {
  choices: Array<{
    message: {
      role: string;
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: string;
  }>;
  usage?: { total_tokens?: number };
}

const TRANSIENT_NET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

/**
 * Vale la pena riprovare? Solo i guasti **transitori** della rete: timeout, connessione
 * interrotta, `fetch failed`. Un errore HTTP definitivo (4xx), una risposta illeggibile o un
 * errore di programmazione escono subito col messaggio vero (collaudo 2026-11-10: venivano
 * ritentati 4 volte come "OpenRouter occupato", ~30 s persi). 429/5xx si ritentano a parte,
 * guardando lo status della risposta.
 */
export function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  const code = (err as { cause?: { code?: unknown } }).cause?.code;
  if (typeof code === "string" && TRANSIENT_NET_CODES.has(code)) return true;
  return err instanceof TypeError && /fetch failed|network/i.test(err.message);
}

/**
 * Una chiamata al modello: OpenRouter per primo, poi — se esaurisce la quota, rifiuta la
 * chiave o resta giù dopo i tentativi — i provider di riserva con una chiave configurata
 * (`SAMS_PROVIDER_FALLBACK`). Esportata per i test.
 */
export async function openrouterChat(
  messages: OpenRouterMessage[],
  tools: OpenRouterTool[],
  systemPrompt: string,
  onRetry?: (attempt: number, waitMs: number, reason: RetryReason) => void,
  onFallback?: (from: string, to: string, why: FallbackWhy) => void,
): Promise<{ text: string; toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>; tokens: number; provider: string; providerId: string }> {
  const s = getSettings();
  const allMessages: OpenRouterMessage[] = [{ role: "system", content: systemPrompt }, ...messages];
  const endpoints = buildEndpoints(s, "openrouter", openrouterModel());
  const label = (id: string) => endpoints.find((e) => e.id === id)?.label ?? id;

  const primary = endpoints[0]?.label ?? "OpenRouter";
  let outcome: Awaited<ReturnType<typeof chatWithFallback>>;
  try {
    outcome = await chatWithFallback(endpoints, {
    body: {
      messages: allMessages,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? "auto" : undefined,
      temperature: 0.4,
    },
    timeoutMs: llmTimeoutMs(),
    maxRetries: MAX_RETRIES,
    maxBackoffMs: MAX_BACKOFF_MS,
    onRetry: (_p, attempt, waitMs, why) => onRetry?.(attempt, waitMs, why),
    onFallback: (from, to, why) => onFallback?.(label(from), label(to), why),
    });
  } catch (err) {
    // Barra in basso (collaudo 21/11, punto 2B): quote finite anche sulle riserve.
    if (isQuotaExhausted(err)) noteEngineExhausted(primary);
    throw err;
  }
  const { data, endpoint } = outcome;
  noteEngineSuccess(primary, endpoint.label);
  const msg = (data as OpenRouterResponse).choices[0]?.message;
  let toolCalls = (msg?.tool_calls ?? []).map((tc) => {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(tc.function.arguments) as Record<string, unknown>; } catch { /* keep empty */ }
    return { id: tc.id, name: tc.function.name, args };
  });
  let text = msg?.content ?? "";
  // Chiamate scritte nel testo (simulazione 24/11): se il turno prevede strumenti e il
  // modello non ha usato quelle strutturate, si eseguono quelle del testo.
  if (toolCalls.length === 0 && tools.length > 0) {
    const fromText = parseTextToolCalls(text);
    if (fromText.length > 0) {
      toolCalls = fromText.map((c, i) => ({ id: `text-call-${i}`, ...c }));
      text = stripTextToolCalls(text);
    }
  }
  return {
    text,
    toolCalls,
    tokens: data.usage?.total_tokens ?? 0,
    provider: `${endpoint.label} · ${endpoint.model}`,
    providerId: endpoint.id,
  };
}

/** Self-hosted agent loop using OpenRouter (free ":free" models, OpenAI-compatible API). */
export async function runOpenrouterTask(body: AssignBody, emit: (e: WireEvent) => void): Promise<void> {
  const s = effectiveSettings();
  const agentId = body.agentId;
  const agentName = body.agentName || body.agentId;
  const title = body.title;

  const repoEnabled = s.githubToken.length > 0 && s.githubRepo.includes("/");
  const notionEnabled = notionConfigured();
  const mcpEnabled = parseMcpServers(s.mcpServers).length > 0;
  const branch = body.branch?.trim() || makeBranch(agentName, title);
  const instructions = body.instructions?.trim() || "";
  const requireApproval = s.requireApproval;

  emit({ agentId, agentName, status: "working", progress: 6, branch, level: "INFO", message: `Avvio · OpenRouter (${openrouterModel()})` });

  if (!repoEnabled && !notionEnabled && !mcpEnabled) {
    emit({ agentId, agentName, status: "blocked", level: "ERROR", message: "Nessuno strumento configurato: aggiungi un token GitHub e/o Notion in ⚙." });
    return;
  }

  // Permessi (idea 2): i gruppi spenti non vengono nemmeno offerti all'agente.
  const perms = await permissionsForTask(agentId);
  const writeScope = await writeScopeForTask(agentId);
  // Risposta a un collega (01/12): solo lettura e pochi passi, niente PR alla fine.
  const shape = answerShape(body, filterOffTools(buildToolSpecs(s, { repoEnabled, notionEnabled, mcpEnabled }), perms));
  const specs = shape.specs;
  const maxSteps = shape.maxSteps;
  const tools = toGroqTools(specs);
  // ultimo passo: solo gli strumenti che lasciano un risultato o chiudono il task
  const finalTools = toGroqTools(finalStepSpecs(specs));

  let guide = "";
  if (repoEnabled) {
    guide = await loadProjectGuide(s.baseBranch);
    if (guide) emit({ agentId, agentName, level: "INFO", message: "Linee guida del progetto caricate" });
  }
  const system = body.answer
    ? composeAnswerSystem({ agentName, askerName: body.answer.from, instructions })
    : composeSystem({ agentName, notionEnabled, repoEnabled, relayEnabled: groupOffered(perms, "relay"), instructions, guide, writeScope, colleaguesEnabled: groupOffered(perms, "colleagues") });

  const ctx: ToolContext = {
    s, agentId, agentName, title, branch, requireApproval, emit,
    wroteFiles: false, notionWrote: false, branchReady: false,
    doneSummary: "", finished: false, progress: PROGRESS_START, stagedFiles: [], perms, writeScope, answerMode: shape.answerMode,
  };
  let totalTokens = 0;

  const messages: OpenRouterMessage[] = [{ role: "user", content: firstUserMessage(title, body.extraContext) }];

  let truncated = true; // cleared on a natural stop (done / no more tool calls)
  for (let step = 0; step < maxSteps; step++) {
    // turni rimasti dopo questo: agli ultimi i risultati degli strumenti avvisano di concludere
    ctx.stepsLeft = maxSteps - step - 1;
    const resp = await openrouterChat(
      messages,
      step === maxSteps - 1 ? finalTools : tools,
      system,
      (n, waitMs, why) =>
        emit({ agentId, agentName, level: "WARN", message: retryMessage("OpenRouter", why, n, waitMs, llmTimeoutMs()) }),
      (from, to, why) => emit({ agentId, agentName, level: "WARN", message: fallbackMessage(from, to, why) }),
    );
    totalTokens += resp.tokens;
    noteRequest(agentId, resp.providerId, resp.tokens);

    if (resp.toolCalls.length === 0) {
      concludeWithAnswer(ctx, resp.text);
      truncated = false;
      break;
    }

    // Show reasoning text only when the model is about to call a tool — emitting
    // on every turn would double-log the final answer (also emitted as summary).
    if (resp.text?.trim()) {
      emit({ agentId, agentName, level: "INFO", message: `💭 ${truncate(resp.text.trim(), THOUGHT_LIMIT)}` });
    }

    messages.push({
      role: "assistant",
      content: resp.text || null,
      tool_calls: resp.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function" as const,
        function: { name: tc.name, arguments: JSON.stringify(tc.args) },
      })),
    });

    for (const call of resp.toolCalls) {
      const result = await executeTool(call.name, call.args, ctx);
      messages.push({ role: "tool", content: result, tool_call_id: call.id });
    }
    if (ctx.finished) {
      truncated = false;
      break;
    }
  }

  if (truncated) {
    emit({ agentId, agentName, level: "WARN", message: `Task interrotto: raggiunto il limite di ${maxSteps} passi senza chiamare done` });
    // turno di chiusura senza strumenti: il testo diventa il risultato parziale del task
    messages.push({ role: "user", content: CLOSING_PROMPT });
    try {
      const closing = await openrouterChat(messages, [], system);
      totalTokens += closing.tokens;
      noteRequest(agentId, closing.providerId, closing.tokens);
      recordPartial(ctx, closing.text);
    } catch {
      /* best-effort: il task resta interrotto, senza riassunto */
    }
  }

  if (body.answer) {
    body.answer.onAnswer(ctx.doneSummary);
    return;
  }
  await finalizeTask(ctx, { totalTokens, repoEnabled, notionEnabled, prProviderLabel: `OpenRouter · ${openrouterModel()}` });
}
