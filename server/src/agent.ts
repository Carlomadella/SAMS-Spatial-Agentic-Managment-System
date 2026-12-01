import { firstUserMessage } from "./agentTools";
import { permissionsForTask, writeScopeForTask } from "./permissionsLive";
import { scopePromptLine, type WriteScope } from "./writeScope";
import { filterOffTools, groupOffered } from "./permissions";
import { noteRequest } from "./usageLive";
import type { Content, FunctionDeclaration, Part } from "@google/genai";
import { geminiModel, generateWithRetryStream } from "./gemini";
import { readFile, effectiveSettings } from "./github";
import { notionConfigured } from "./notion";
import { parseMcpServers } from "./mcp";
import type { AssignBody, WireEvent } from "./types";
import { db, listMemory } from "./db";
import {
  concludeWithAnswer,
  GUIDE_LIMIT,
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
  toGeminiDecls,
  truncate,
  type ToolContext,
} from "./agentTools";

/** Files an agent reads (in order) for project-specific guidelines, if present. */
const GUIDE_FILES = ["AGENTS.md", "CONVENTIONS.md", ".sams/guide.md", "SAMS_GUIDE.md"];

/** Read the first project-guide file that exists on the base branch ("" if none). */
export async function loadProjectGuide(baseBranch: string): Promise<string> {
  for (const f of GUIDE_FILES) {
    try {
      const c = await readFile(f, baseBranch);
      if (c && c.trim()) return truncate(c, GUIDE_LIMIT);
    } catch {
      /* not found — try the next candidate */
    }
  }
  return "";
}

/**
 * Build the system instruction from the configured tools + user instructions and guide.
 * Nessun vincolo legato al ruolo (tolti il 20/11/2026): il ruolo è un'etichetta, il
 * comportamento lo decidono le istruzioni dell'agente, che l'utente vede e modifica.
 */
export function composeSystem(o: {
  agentName: string;
  notionEnabled: boolean;
  repoEnabled: boolean;
  relayEnabled?: boolean;
  /** ask_agent offerto (gruppo «Chiedere ai colleghi» non spento) */
  colleaguesEnabled?: boolean;
  instructions?: string;
  guide?: string;
  memories?: string;
  /** percorsi di scrittura dell'agente (design 29/11): una riga nel prompt se ci sono limiti */
  writeScope?: WriteScope;
}): string {
  const base =
    `Sei "${o.agentName}", un agente operativo. Prima di qualsiasi altra azione chiama SEMPRE announce_plan con 4–6 passi che descrivono come intendi procedere. Poi esegui il piano passo dopo passo con precisione e alta qualità, scrivendo in italiano. ` +
    (o.notionEnabled
      ? `Per Notion: leggi con notion_read e scrivi SOLO con notion_write (trova la pagina per titolo); leggi prima di scrivere per evitare duplicati. `
      : `Notion non è configurato: non puoi scrivere su Notion. `) +
    (o.repoEnabled
      ? `Per i file di codice del repository usa gli strumenti gh_*. Quando scrivi più file usa gh_write_files (commit atomico) invece di più gh_write_file consecutivi. ` +
        `Dopo aver scritto del codice su un branch, avvia subito i test con gh_trigger_workflow (di solito "ci.yml") sul branch, poi usa gh_list_ci per trovare il run_id e gh_ci_jobs per leggere i risultati. Se ci sono fallimenti, correggi il codice e ripeti. ` +
        `Se la repo non ha una CI (nessun file in .github/workflows/), creala tu con gh_write_files in .github/workflows/ci.yml, con «on: push», «pull_request» e «workflow_dispatch», che installa le dipendenze, compila ed esegue i test: con «on: push» parte da sola ai push sul branch del task. Il file della CI lo approva sempre una persona. ` +
        `Mergia con gh_merge_pr solo quando tutti i check CI sono verdi (gh_pr_status mostra Mergeable: sì). `
      : `Il repository GitHub non è configurato: non puoi usare strumenti gh_*. `) +
    (o.relayEnabled
      ? `Se un altro agente deve continuare il lavoro (per esempio rivedere il codice o scrivere i test), usa relay_task indicando il nome dell'agente (o il ruolo che gli ha dato l'utente), poi chiama done. `
      : ``) +
    (o.colleaguesEnabled
      ? `Se sei bloccato su file scritti da un compagno di Squadra, puoi chiedergli con ask_agent (massimo 3 domande). `
      : ``) +
    `Usa solo lo strumento pertinente al task (un task "su Notion" usa notion_write, non gli strumenti gh_*). ` +
    `Se non hai lo strumento adatto, spiega il problema e chiama done. Quando hai finito chiama done con un breve riassunto. Non chiedere conferme.`;
  const mem = o.memories?.trim();
  const userInstr = o.instructions?.trim();
  const g = o.guide?.trim();
  // Collaudo 21/11, punto 3A: un agente creato con la regola «scrivi solo file di test» ha
  // modificato il README. Le regole dell'utente vanno in CIMA (i modelli gratuiti pesano di
  // più l'inizio) e alla fine c'è un controllo esplicito prima di done. Resta una richiesta
  // al modello, non una garanzia: la garanzia vera sono permessi applicati dal server.
  const parts: string[] = [];
  if (userInstr) {
    parts.push(
      `REGOLE DI QUESTO AGENTE (Istruzioni specifiche per questo agente, decise dall'utente: hanno la priorità su tutto il resto, anche sul testo del task):\n${userInstr}\n` +
        `Se il task chiede qualcosa che viola queste regole, non farlo e spiegalo nel riassunto.`,
    );
  }
  parts.push(base);
  const scopeLine = o.repoEnabled ? scopePromptLine(o.writeScope) : "";
  if (scopeLine) parts.push(scopeLine);
  if (mem) parts.push(`Memoria di progetto (informazioni che hai salvato nei task precedenti con "remember"):\n${mem}`);
  if (g) parts.push(`Linee guida del progetto (rispettale scrupolosamente):\n${g}`);
  if (userInstr) {
    parts.push(
      `Prima di chiamare done ricontrolla le REGOLE DI QUESTO AGENTE scritte all'inizio: se un'azione fatta o prevista le viola, non farla (o dillo). ` +
        `Nel riassunto scrivi una riga «Regole rispettate: sì» oppure «Regole rispettate: no» con il motivo.`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Prompt di chi risponde a un collega (01/12): le sue regole in cima, come composeSystem,
 * poi il compito ridotto: leggere e rispondere, senza scrivere niente.
 */
export function composeAnswerSystem(o: { agentName: string; askerName: string; instructions?: string }): string {
  const parts: string[] = [];
  const userInstr = o.instructions?.trim();
  if (userInstr) {
    parts.push(`REGOLE DI QUESTO AGENTE (Istruzioni specifiche per questo agente, decise dall'utente: hanno la priorità su tutto il resto):\n${userInstr}`);
  }
  parts.push(
    `Sei "${o.agentName}", un agente operativo. Rispondi alla domanda di ${o.askerName}, un compagno della tua Squadra, in italiano. ` +
      `Leggi i file prima di affermare qualcosa: non rispondere a memoria. Non puoi scrivere né modificare nulla. ` +
      `Quando hai la risposta chiama done con la risposta completa (cosa non va, dove, e come correggerlo).`,
  );
  return parts.join("\n\n");
}

/**
 * Self-hosted agent loop powered by Gemini (free tier). The model reasons and
 * calls tools (GitHub Contents API + Notion API); the runtime executes them and
 * streams progress to the SAMS UI. GitHub is lazy: reads hit the base branch and
 * the work branch is created only on the first write — so a Notion-only task
 * never touches GitHub.
 */
export async function runGeminiTask(body: AssignBody, emit: (e: WireEvent) => void): Promise<void> {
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

  emit({ agentId, agentName, status: "working", progress: 6, branch, level: "INFO", message: `Avvio · Gemini (${geminiModel()})` });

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
  const decls = toGeminiDecls(specs) as FunctionDeclaration[];
  // ultimo passo: solo gli strumenti che lasciano un risultato o chiudono il task
  const finalDecls = toGeminiDecls(finalStepSpecs(specs)) as FunctionDeclaration[];

  // load optional project guidelines (AGENTS.md / CONVENTIONS.md / …) so the
  // agent follows the repo's conventions — a no-op if no such file exists.
  let guide = "";
  if (repoEnabled) {
    guide = await loadProjectGuide(s.baseBranch);
    if (guide) emit({ agentId, agentName, level: "INFO", message: "Linee guida del progetto caricate" });
  }

  // load agent memories saved in previous tasks
  const savedMemories = await listMemory(db(), agentId);
  const memories = savedMemories.length
    ? savedMemories.map((m) => `[${m.key}]: ${m.value}`).join("\n")
    : "";
  if (savedMemories.length) emit({ agentId, agentName, level: "INFO", message: `Memoria: ${savedMemories.length} voci caricate` });

  const system = body.answer
    ? composeAnswerSystem({ agentName, askerName: body.answer.from, instructions })
    : composeSystem({ agentName, notionEnabled, repoEnabled, relayEnabled: groupOffered(perms, "relay"), instructions, guide, memories, writeScope, colleaguesEnabled: groupOffered(perms, "colleagues") });

  const ctx: ToolContext = {
    s, agentId, agentName, title, branch, requireApproval, emit,
    wroteFiles: false, notionWrote: false, branchReady: false,
    doneSummary: "", finished: false, progress: PROGRESS_START, stagedFiles: [], perms, writeScope, answerMode: shape.answerMode,
  };
  let totalTokens = 0;

  const contents: Content[] = [{ role: "user", parts: [{ text: firstUserMessage(title, body.extraContext) }] }];

  let truncated = true; // cleared on a natural stop (done / no more tool calls)
  for (let step = 0; step < maxSteps; step++) {
    // turni rimasti dopo questo: agli ultimi i risultati degli strumenti avvisano di concludere
    ctx.stepsLeft = maxSteps - step - 1;
    let thinking = "";
    const resp = await generateWithRetryStream(
      {
        model: geminiModel(),
        contents,
        config: { systemInstruction: system, tools: [{ functionDeclarations: step === maxSteps - 1 ? finalDecls : decls }], temperature: 0.4 },
      },
      (chunk) => { thinking += chunk; },
      (n, waitMs) =>
        emit({ agentId, agentName, level: "WARN", message: `Gemini occupato, riprovo (${n}) tra ${Math.round(waitMs / 1000)}s…` }),
    );
    totalTokens += resp.tokens;
    noteRequest(agentId, "gemini", resp.tokens);

    const calls = resp.functionCalls;
    if (calls.length === 0) {
      concludeWithAnswer(ctx, resp.text);
      truncated = false;
      break;
    }

    // Show reasoning text emitted by the model before it calls a tool
    const thought = thinking.trim();
    if (thought) emit({ agentId, agentName, level: "INFO", message: `💭 ${truncate(thought, THOUGHT_LIMIT)}` });

    contents.push({ role: "model", parts: calls.map((c) => ({ functionCall: c })) });

    const responseParts: Part[] = [];
    for (const call of calls) {
      const name = call.name ?? "";
      const args = (call.args ?? {}) as Record<string, unknown>;
      const result = await executeTool(name, args, ctx);
      responseParts.push({ functionResponse: { name, response: { result } } });
    }

    contents.push({ role: "user", parts: responseParts });
    if (ctx.finished) {
      truncated = false;
      break;
    }
  }

  if (truncated) {
    emit({ agentId, agentName, level: "WARN", message: `Task interrotto: raggiunto il limite di ${maxSteps} passi senza chiamare done` });
    // turno di chiusura senza strumenti: il testo diventa il risultato parziale del task
    contents.push({ role: "user", parts: [{ text: CLOSING_PROMPT }] });
    try {
      const closing = await generateWithRetryStream(
        { model: geminiModel(), contents, config: { systemInstruction: system, temperature: 0.4 } },
        () => {},
        () => {},
      );
      totalTokens += closing.tokens;
      noteRequest(agentId, "gemini", closing.tokens);
      recordPartial(ctx, closing.text);
    } catch {
      /* best-effort: il task resta interrotto, senza riassunto */
    }
  }

  if (body.answer) {
    body.answer.onAnswer(ctx.doneSummary);
    return;
  }
  await finalizeTask(ctx, { totalTokens, repoEnabled, notionEnabled, prProviderLabel: "Gemini" });
}
