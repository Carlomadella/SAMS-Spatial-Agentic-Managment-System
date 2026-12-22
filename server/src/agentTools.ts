/**
 * Provider-neutral agent tooling shared by the Gemini (agent.ts), OpenRouter
 * (openrouter.ts) and OpenAI (openai.ts) loops. Both providers expose the same tool set and execute calls
 * identically; only the model-call primitive and the transcript shape differ.
 * This module owns the single source of truth for: tool specs, the per-provider
 * spec adapters, the tool dispatcher (executeTool) and the post-loop finalize.
 */
import { parseTextToolCalls } from "./textToolCalls";
import { activityForTool, ciOutcome } from "./activity";
import { getSettings, type Settings } from "./config";
import { callMcpTool, describeMcpServers, parseMcpServers } from "./mcp";
import {
  commentOnPullRequest,
  createBranch,
  createIssue,
  createPullRequest,
  currentRepo,
  githubContext,
  getWorkflowJobs,
  listCIRuns,
  pullRequestHead,
  triggerWorkflow,
  listFiles,
  listFilesRecursive,
  isWorkflowPath,
  WORKFLOW_SCOPE_HINT,
  downloadTarball,
  listIssuesForAgent,
  commentOnIssue,
  signAgentComment,
  readIssueForAgent,
  listPullRequests,
  pullRequestStatus,
  readFile,
  readPullRequest,
  writeFile,
  writeFilesAtomic,
} from "./github";
import {
  addDatabaseRow,
  appendTaskLog,
  appendToPageByTitle,
  createPage as notionCreatePage,
  readPageByTitle,
  replacePageByTitle,
  updateDatabaseRow,
} from "./notion";
import { setPending } from "./pendingBuffer";
import { currentRunUser } from "./runOwner";
import { HttpError } from "./http";
import { blockedUrlReason, guardedFetch } from "./netGuard";
import { db, listMemory, logTask, setMemory } from "./db";
import { emptyGarden, water } from "./garden/model";
import { getStore } from "./garden/store";
import type { AssignBody, PendingFile, WireEvent } from "./types";
import { askColleague } from "./colleagues";
import { TaskCancelledError, throwIfCancelled } from "./taskRuns";
import { noteToolStep } from "./checkpointLive";
import { askPermission, currentMode, describeCall, groupLabel, groupOfTool, newRequestId, type Permissions } from "./permissions";
import { currentScope, outsideScope, type WriteScope } from "./writeScope";
import { checkFile } from "./fileChecks";
import { filesFromTarball, searchFiles, TARBALL_MAX_BYTES, type RepoFile } from "./repoSearch";
import { decideWorkflow } from "./workflowGuard";

// --- tunable limits (named, so both loops stay in sync) ---------------------
/**
 * Turni del ciclo dell'agente per un task. Simulazione del 21/11: con 14 fissi due
 * esecuzioni di Sim-Dev (sei correzioni, ognuna leggi + scrivi) si sono fermate a metà
 * con «modifiche parziali». Ora 24 di base, regolabile con `SAMS_MAX_STEPS` (4..60).
 */
export const DEFAULT_MAX_STEPS = 24;
export function maxStepsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SAMS_MAX_STEPS);
  return Number.isInteger(n) && n >= 4 && n <= 60 ? n : DEFAULT_MAX_STEPS;
}
export const MAX_STEPS = maxStepsFromEnv();
export const PROGRESS_START = 10;
export const PROGRESS_CAP = 92;
export const PROGRESS_STEP = 7;
export const FILE_READ_LIMIT = 8000;
/** gh_read_files: quanti file per chiamata e quanto testo in tutto (circa 4 file pieni). */
export const READ_FILES_MAX = 10;
export const READ_FILES_BUDGET = FILE_READ_LIMIT * 4;
export const GUIDE_LIMIT = 2000;
export const WEB_FETCH_LIMIT = 6000;
export const WEB_FETCH_TIMEOUT_MS = 8000;
export const WEB_FETCH_MAX_BYTES = 2_000_000;
export const THOUGHT_LIMIT = 200;
/** Il risultato completo mandato alla UI: lo stesso tetto del riassunto nello storico. */
export const RESULT_LIMIT = 4000;
export const COMMIT_MSG_LIMIT = 60;

// --- small string helpers ---------------------------------------------------
export function slugify(s: string): string {
  return (
    s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 40) ||
    "task"
  );
}
export function makeBranch(agentName: string, title: string): string {
  return `sams/${agentName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}/${slugify(title)}-${Date.now().toString(36)}`;
}
export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
/** Primo messaggio del task: il titolo e, se c'è, il contesto preparato dal server. */
export function firstUserMessage(title: string, extraContext?: string): string {
  const extra = extraContext?.trim();
  return extra ? `Task: ${title}\n\n${extra}` : `Task: ${title}`;
}

export function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
}

/**
 * Un argomento-lista dello strumento. Alcuni modelli (Nemotron :free, simulazione 01/12)
 * passano la lista come testo JSON: la si accetta, così scrittura e controllo dei permessi
 * vedono gli stessi elementi. Qualunque altra cosa = lista vuota.
 */
export function listArg(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// --- provider-neutral tool specs -------------------------------------------
export interface ToolSpec {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

/** Build the tool list for the configured capabilities (repo, Notion, MCP). */
export function buildToolSpecs(
  s: Settings,
  caps: { repoEnabled: boolean; notionEnabled: boolean; mcpEnabled?: boolean },
): ToolSpec[] {
  const specs: ToolSpec[] = [];
  if (caps.repoEnabled) {
    specs.push(
      {
        name: "gh_list_files",
        description: `Elenca i file in una cartella del repository (prima dal branch del task, poi da '${s.baseBranch}'). Con recursive=true elenca in un passo solo TUTTI i file delle sottocartelle: usalo per avere la struttura di un progetto invece di un elenco per cartella.`,
        schema: {
          type: "object",
          properties: {
            path: { type: "string", description: "cartella, vuoto = root" },
            recursive: { type: "boolean", description: "true = tutti i file delle sottocartelle, col percorso completo" },
          },
        },
      },
      {
        name: "gh_search_code",
        description: `Cerca un testo in TUTTI i file del repository (branch del task, o '${s.baseBranch}' se il branch non c'è ancora), senza distinguere maiuscole: restituisce percorso, numero di riga e riga di ogni risultato. Usalo per trovare dove è definita o usata una funzione invece di leggere i file uno per uno.`,
        schema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Testo da cercare (almeno 2 caratteri), es. getRoomById" },
            path: { type: "string", description: "Facoltativo: cerca solo sotto questa cartella, es. server/src/" },
          },
          required: ["query"],
        },
      },
      {
        name: "gh_read_file",
        description: `Leggi un file del repository (prima dal branch del task, poi da '${s.baseBranch}'). I file lunghi arrivano a pezzi di ${FILE_READ_LIMIT} caratteri: la nota in fondo dice con quale offset leggere il resto.`,
        schema: {
          type: "object",
          properties: {
            path: { type: "string" },
            offset: { type: "integer", description: "carattere da cui iniziare (per i file lunghi); 0 = dall'inizio" },
          },
          required: ["path"],
        },
      },
      {
        name: "gh_read_files",
        description: `Leggi PIÙ file del repository in un passo solo (massimo ${READ_FILES_MAX} per volta): preferiscilo a tante chiamate gh_read_file quando devi esaminare diversi file (es. una revisione). Ogni file arriva col suo titolo; i file lunghi sono troncati come in gh_read_file.`,
        schema: {
          type: "object",
          properties: { paths: { type: "array", items: { type: "string" }, description: "percorsi dei file da leggere" } },
          required: ["paths"],
        },
      },
      {
        name: "gh_write_file",
        description: "Crea o aggiorna UN file nel repository (commit su un branch dedicato). Per più file usa gh_write_files.",
        schema: {
          type: "object",
          properties: { path: { type: "string" }, content: { type: "string" }, message: { type: "string" } },
          required: ["path", "content"],
        },
      },
      {
        name: "gh_write_files",
        description: "Commit ATOMICO di più file in un'unica operazione (nessun commit parziale, nessun conflitto di sha). Preferire sempre questo a più chiamate gh_write_file consecutive.",
        schema: {
          type: "object",
          properties: {
            files: {
              type: "array",
              items: {
                type: "object",
                properties: { path: { type: "string" }, content: { type: "string" } },
                required: ["path", "content"],
              },
              description: "Lista di file da scrivere (path + contenuto testuale completo)",
            },
            message: { type: "string", description: "Messaggio di commit (conciso, descrive le modifiche)" },
          },
          required: ["files", "message"],
        },
      },
      {
        name: "gh_delete_files",
        description: "Elimina uno o più file dal repository in un unico commit (per rinominare: scrivi il file nuovo con gh_write_files ed elimina il vecchio). Controlla prima che nessun altro file li usi.",
        schema: {
          type: "object",
          properties: {
            paths: { type: "array", items: { type: "string" }, description: "Percorsi dei file da eliminare" },
            message: { type: "string", description: "Messaggio di commit" },
          },
          required: ["paths"],
        },
      },
      {
        name: "gh_create_issue",
        description: "Apre una issue su GitHub (per segnalare bug, richiedere feature o documentare un problema trovato).",
        schema: {
          type: "object",
          properties: {
            title: { type: "string" },
            body: { type: "string" },
            labels: { type: "array", items: { type: "string" } },
          },
          required: ["title", "body"],
        },
      },
      {
        name: "gh_list_issues",
        description: "Elenca le issue aperte del repository (numero, titolo, etichette, autore, inizio del testo). Facoltativo: filtra per etichetta.",
        schema: {
          type: "object",
          properties: { label: { type: "string", description: "Etichetta da filtrare (facoltativa)" } },
        },
      },
      {
        name: "gh_read_issue",
        description: "Leggi una issue con tutta la discussione: titolo, stato, etichette, testo e commenti dei membri del repository.",
        schema: {
          type: "object",
          properties: { issue_number: { type: "number", description: "Numero della issue" } },
          required: ["issue_number"],
        },
      },
      {
        name: "gh_comment_issue",
        description: "Rispondi a una issue con un commento (per esempio: cosa hai trovato, su quale branch hai corretto, cosa resta da fare).",
        schema: {
          type: "object",
          properties: {
            issue_number: { type: "number", description: "Numero della issue" },
            body: { type: "string", description: "Testo del commento (markdown supportato)" },
          },
          required: ["issue_number", "body"],
        },
      },
      {
        name: "gh_list_prs",
        description: "Elenca le pull request aperte nel repository (numero, titolo, autore, branch).",
        schema: { type: "object", properties: {} },
      },
      {
        name: "gh_read_pr",
        description: "Leggi una pull request: titolo, descrizione, file modificati con le righe cambiate (diff, fino a circa 12000 caratteri; i file rimasti fuori sono elencati) e i commenti dei membri del repository.",
        schema: {
          type: "object",
          properties: { pr_number: { type: "number", description: "Numero della PR" } },
          required: ["pr_number"],
        },
      },
      {
        name: "gh_comment_pr",
        description: "Pubblica un commento su una pull request (revisione, feedback, osservazioni).",
        schema: {
          type: "object",
          properties: {
            pr_number: { type: "number", description: "Numero della PR" },
            body: { type: "string", description: "Testo del commento (markdown supportato)" },
          },
          required: ["pr_number", "body"],
        },
      },
      {
        name: "gh_pr_status",
        description: "Controlla se una PR è mergeable e lo stato dei check CI (per decidere se procedere).",
        schema: {
          type: "object",
          properties: { pr_number: { type: "number", description: "Numero della PR" } },
          required: ["pr_number"],
        },
      },
      {
        name: "gh_merge_pr",
        description: "Chiede il merge di una pull request. Gli agenti non mergiano mai da soli: il merge resta in attesa e lo conferma una persona (a fine task aspetti nella sala d'attesa). Controlla prima gh_pr_status.",
        schema: {
          type: "object",
          properties: {
            pr_number: { type: "number", description: "Numero della PR" },
            method: { type: "string", description: "merge | squash | rebase (default squash)" },
          },
          required: ["pr_number"],
        },
      },
      {
        name: "gh_list_ci",
        description: "Elenca gli ultimi run della CI (GitHub Actions) per un branch. Usa gh_ci_jobs per vedere i dettagli dei fallimenti.",
        schema: {
          type: "object",
          properties: { branch: { type: "string", description: "Branch da controllare (opzionale)" } },
        },
      },
      {
        name: "gh_ci_jobs",
        description: "Dettaglio job e step di un run CI (run_id da gh_list_ci). Mostra quali step sono falliti — utile per diagnosticare errori e correggere il codice.",
        schema: {
          type: "object",
          properties: { run_id: { type: "number", description: "ID del workflow run (dalla colonna id di gh_list_ci)" } },
          required: ["run_id"],
        },
      },
      {
        name: "gh_trigger_workflow",
        description: "Avvia manualmente un workflow CI (GitHub Actions workflow_dispatch) per eseguire i test o la build, SOLO sul branch del tuo task (mai sul branch principale). Con l'approvazione obbligatoria il workflow parte dopo la conferma di una persona. Dopo l'avvio usa gh_list_ci per trovare il run_id e gh_ci_jobs per controllare i risultati.",
        schema: {
          type: "object",
          properties: {
            workflow: { type: "string", description: "Nome del file workflow (es. ci.yml) o ID numerico" },
            ref: { type: "string", description: "Il branch del task (altri branch vengono rifiutati)" },
            inputs: { type: "object", description: "Input opzionali per il workflow (se previsti)" },
          },
          required: ["workflow", "ref"],
        },
      },
    );
  }
  if (caps.notionEnabled) {
    specs.push(
      {
        name: "notion_read",
        description:
          "Leggi il contenuto testuale di una pagina Notion (trovata per titolo). Usalo PRIMA di scrivere per evitare duplicati o per aggiornare contenuti esistenti.",
        schema: { type: "object", properties: { page_title: { type: "string" } }, required: ["page_title"] },
      },
      {
        name: "notion_write",
        description: "Aggiungi contenuto (markdown, anche blocchi ```lang) a una pagina Notion trovata per titolo.",
        schema: {
          type: "object",
          properties: { page_title: { type: "string" }, content: { type: "string" } },
          required: ["page_title", "content"],
        },
      },
      {
        name: "notion_create_page",
        description: "Crea una nuova pagina figlio Notion sotto la pagina trovata per titolo (parent_title).",
        schema: {
          type: "object",
          properties: {
            parent_title: { type: "string", description: "Titolo della pagina genitore (workspace o pagina esistente)" },
            title: { type: "string", description: "Titolo della nuova pagina" },
            content: { type: "string", description: "Contenuto markdown della nuova pagina" },
          },
          required: ["parent_title", "title", "content"],
        },
      },
      {
        name: "notion_replace_page",
        description:
          "Sostituisce TUTTO il contenuto di una pagina Notion (cancella i blocchi esistenti e riscrive con il nuovo contenuto). Usa con cautela.",
        schema: {
          type: "object",
          properties: {
            page_title: { type: "string" },
            content: { type: "string", description: "Nuovo contenuto markdown completo" },
          },
          required: ["page_title", "content"],
        },
      },
      {
        name: "notion_add_row",
        description:
          "Aggiungi una riga a un database Notion (trovato per titolo). 'fields' mappa i nomi delle proprietà ai valori (stringhe); il tipo è dedotto dallo schema del database (title/rich_text/number/select/multi_select/url/checkbox/date). Le proprietà non presenti nello schema vengono ignorate.",
        schema: {
          type: "object",
          properties: {
            database_title: { type: "string", description: "Titolo del database Notion" },
            fields: {
              type: "object",
              description: "Mappa nome-proprietà → valore (es. {\"Nome\": \"X\", \"Stato\": \"Fatto\"})",
            },
          },
          required: ["database_title", "fields"],
        },
      },
      {
        name: "notion_update_row",
        description:
          "Aggiorna una riga esistente in un database Notion (trovato per titolo). La riga è individuata confrontando 'match' con la proprietà titolo (match esatto, poi contains case-insensitive). 'fields' mappa i nomi delle proprietà ai nuovi valori; il tipo è dedotto dallo schema. Le proprietà non presenti nello schema vengono ignorate.",
        schema: {
          type: "object",
          properties: {
            database_title: { type: "string", description: "Titolo del database Notion" },
            match: { type: "string", description: "Valore del titolo della riga da aggiornare" },
            fields: {
              type: "object",
              description: "Mappa nome-proprietà → nuovo valore (es. {\"Stato\": \"Fatto\"})",
            },
          },
          required: ["database_title", "match", "fields"],
        },
      },
    );
  }
  specs.push(
    {
      name: "remember",
      description: "Salva un'informazione persistente nella tua memoria di progetto (sopravvive tra i task). Usa chiavi brevi (es: 'architettura', 'convenzioni', 'branch-corrente').",
      schema: {
        type: "object",
        properties: {
          key: { type: "string", description: "Chiave breve identificativa (max 100 caratteri)" },
          value: { type: "string", description: "Informazione da memorizzare (max 2000 caratteri)" },
        },
        required: ["key", "value"],
      },
    },
    {
      name: "recall",
      description: "Leggi le tue memorie di progetto persistenti (salvate con 'remember' nei task precedenti).",
      schema: { type: "object", properties: {} },
    },
    {
      name: "announce_plan",
      description:
        "Chiama SUBITO all'inizio, prima di qualsiasi altra azione, per dichiarare i passi del tuo piano (4–6 voci). Aiuta l'utente a seguire il progresso.",
      schema: {
        type: "object",
        properties: {
          steps: { type: "array", items: { type: "string" }, description: "Lista di passi del piano (4–6 voci brevi)" },
        },
        required: ["steps"],
      },
    },
    {
      name: "web_fetch",
      description:
        "Scarica il contenuto testuale di una URL pubblica (deve iniziare con http:// o https://: documentazione, API, pagine web) utile per il task. Ritorna fino a 6000 caratteri di testo leggibile.",
      schema: {
        type: "object",
        properties: { url: { type: "string", description: "URL da scaricare (deve iniziare con http:// o https://)" } },
        required: ["url"],
      },
    },
    {
      name: "relay_task",
      description:
        "Passa la continuazione del task a un altro agente SAMS, indicato per nome (o con il ruolo che gli ha dato l'utente). A parità di scelta va a un compagno della stessa Squadra. Chiama done subito dopo.",
      schema: {
        type: "object",
        properties: {
          target: { type: "string", description: "Nome dell'agente destinatario (o il ruolo che gli ha dato l'utente)" },
          title: { type: "string", description: "Titolo del task da assegnare" },
          branch: { type: "string", description: "Branch su cui lavorare (vuoto = eredita quello corrente)" },
          context: { type: "string", description: "Contesto o istruzioni aggiuntive per il destinatario" },
        },
        required: ["target", "title"],
      },
    },
    {
      name: "ask_agent",
      description:
        "Fai una domanda a un compagno della tua Squadra (per esempio a chi ha scritto i file su cui sei bloccato) e ricevi la sua risposta. Massimo 3 domande per task.",
      schema: {
        type: "object",
        properties: {
          question: { type: "string", description: "La domanda, con il contesto che serve per rispondere (errore, riga, cosa hai già provato)" },
          target: { type: "string", description: "Nome del compagno (vuoto = SAMS sceglie chi ha scritto per ultimo i file indicati)" },
          files: { type: "array", items: { type: "string" }, description: "Percorsi dei file su cui verte la domanda" },
        },
        required: ["question"],
      },
    },
    {
      name: "done",
      description: "Chiama quando il task è completato (o se non puoi completarlo).",
      schema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"] },
    },
  );

  if (caps.mcpEnabled) {
    const servers = parseMcpServers(s.mcpServers);
    specs.push({
      name: "mcp_call",
      description:
        `Invoca un tool su un server MCP esterno (es. leggere pagine web con Scrapling, report su Drive, eventi su Calendar). Per Scrapling: tool "make_request" con args { url, extraction_type: "markdown" } per pagine statiche, "browser_fetch_once" con gli stessi args per pagine che usano JavaScript. Server disponibili: ${describeMcpServers(servers)}.`,
      schema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Nome del server MCP (vedi elenco nella descrizione)" },
          tool: { type: "string", description: "Nome del tool da invocare sul server" },
          args: { type: "object", description: "Argomenti del tool (oggetto chiave/valore)" },
        },
        required: ["server", "tool"],
      },
    });
  }
  return specs;
}

/** Adapter: provider-neutral specs → Gemini FunctionDeclaration[]. */
export function toGeminiDecls(specs: ToolSpec[]) {
  return specs.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.schema }));
}

/** Adapter: provider-neutral specs → tool[] in formato OpenAI (OpenRouter, OpenAI). */
export function toGroqTools(specs: ToolSpec[]) {
  return specs.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.schema },
  }));
}

// --- shared dispatcher ------------------------------------------------------
/** Mutable per-task state + immutable context, shared across tool calls. */
export interface ToolContext {
  s: Settings;
  agentId: string;
  agentName: string;
  title: string;
  branch: string;
  requireApproval: boolean;
  emit: (e: WireEvent) => void;
  // mutable accumulators
  wroteFiles: boolean;
  notionWrote: boolean;
  branchReady: boolean;
  doneSummary: string;
  finished: boolean;
  progress: number;
  stagedFiles: PendingFile[];
  /** pezzi di file già letti in questo task ("path@offset"): una rilettura identica
   *  lo segnala invece di far girare a vuoto il modello. */
  reads?: Set<string>;
  /** turni del modello rimasti dopo quello in corso (lo imposta il ciclo del provider):
   *  agli ultimi passi i risultati degli strumenti portano l'avviso di concludere. */
  stepsLeft?: number;
  /** problemi che SAMS ha trovato da sé nei file letti o scritti in questo task (path → frase);
   *  un file corretto e riletto/riscritto esce dalla lista */
  fileProblems?: Map<string, string>;
  /** la nota dei problemi trovati da SAMS è già nel riassunto (solo il server la imposta) */
  checksNoted?: boolean;
  /** la nota dei file letti è già stata aggiunta al riassunto (solo il server la imposta) */
  readsNoted?: boolean;
  /** la CI non è partita in questo task (repo senza workflow, nome sbagliato, niente
   *  workflow_dispatch). Simulazione 21/11: il modello riprovava con altri nomi e chiudeva
   *  senza dire che i test non erano girati → SAMS blocca i tentativi e lo scrive lui. */
  ciNotRun?: "no-workflows" | "failed";
  /** GitHub ha rifiutato un file della CI per lo scope workflow mancante: in questo task
   *  nessuna scrittura in .github/workflows/ può riuscire (simulazione 30/11). */
  workflowScopeMissing?: boolean;
  /** almeno un workflow è stato avviato davvero in questo task */
  ciStarted?: boolean;
  /** merge chiesto con gh_merge_pr: SAMS non lo esegue, lo mette in attesa di una persona */
  mergeRequest?: { prNumber: number; method: "merge" | "squash" | "rebase"; headSha: string; headRef: string; baseRef: string; title: string };
  /** domande a un collega con risposta in questo task (ask_agent, massimo 3) */
  questionsAsked?: number;
  /** il task è la risposta a una domanda di un collega: si può solo leggere */
  answerMode?: boolean;
  /** permessi per gruppo di strumenti (idea 2); assenti = nessun controllo (test, vecchi percorsi) */
  perms?: Permissions;
  /** Approvato «per questo task»: vale solo per questo contesto (quindi solo per questo task). */
  taskWide?: boolean;
  /** percorsi di scrittura dell'agente letti all'avvio (design 29/11); assenti = nessun limite */
  writeScope?: WriteScope;
  /** archivio del branch già scaricato per gh_search_code; si butta a ogni scrittura */
  searchCache?: { ref: string; files: RepoFile[] };
  /** workflow chiesto con l'approvazione obbligatoria: parte solo quando una persona approva */
  workflowRequest?: { workflow: string; ref: string; inputs?: Record<string, string> };
}

/**
 * I branch su cui un agente non scrive mai da solo: la base del task (repo dell'utente o
 * ambiente), la base del server e i branch degli ambienti Dev/Staging/Prod. Revisione 28/11:
 * il branch di un relay lo sceglie l'agente, e prima un relay su "staging" o sulla base del
 * server (con un ambiente diverso attivo) scriveva lì senza passare da una persona.
 */
export function protectedBranches(
  s: Pick<Settings, "baseBranch" | "devBranch" | "stagingBranch" | "prodBranch">,
  serverBase: string,
): string[] {
  return [...new Set([s.baseBranch, serverBase, s.devBranch, s.stagingBranch, s.prodBranch].filter(Boolean))];
}

/**
 * Un agente non tocca MAI il branch principale (scelta dell'utente del 21/11): se il task
 * lavora proprio lì, o su un altro branch protetto, le scritture restano in attesa e le
 * porta su una persona.
 */
export function onMainBranch(ctx: Pick<ToolContext, "branch" | "s">): boolean {
  return !ctx.branch || protectedBranches(ctx.s, getSettings().baseBranch).includes(ctx.branch);
}

/** Le scritture vanno messe in attesa invece che committate. */
function mustStage(ctx: ToolContext): boolean {
  return ctx.requireApproval || onMainBranch(ctx);
}

/** Riga che SAMS aggiunge al riassunto quando la CI non è mai partita nel task. */
export const CI_NOT_RUN_NOTE = "Nota di SAMS: i test non sono stati eseguiti (la CI non è partita).";
export const CI_NONE_NOTE = "Nota di SAMS: i test non sono stati eseguiti (la repo non ha una CI).";

/** Il riassunto del task con l'avviso sulla CI, se serve (una volta sola). */
export function summaryWithCiNote(ctx: Pick<ToolContext, "doneSummary" | "ciNotRun" | "ciStarted">): string {
  if (!ctx.ciNotRun || ctx.ciStarted) return ctx.doneSummary;
  const note = ctx.ciNotRun === "no-workflows" ? CI_NONE_NOTE : CI_NOT_RUN_NOTE;
  if (ctx.doneSummary.includes(note)) return ctx.doneSummary;
  return ctx.doneSummary.trim() ? `${ctx.doneSummary.trim()}\n\n${note}` : note;
}

/**
 * Controlla un file appena letto o scritto (fileChecks.ts) e aggiorna la lista dei
 * problemi del task. Restituisce l'avviso da mettere davanti al risultato dello
 * strumento, così l'agente lo vede subito; "" se il file è a posto.
 */
export function noteFileCheck(ctx: Pick<ToolContext, "fileProblems">, path: string, text: string): string {
  const problem = checkFile(path, text);
  ctx.fileProblems ??= new Map();
  if (!problem) {
    ctx.fileProblems.delete(path);
    return "";
  }
  ctx.fileProblems.set(path, problem);
  return `ATTENZIONE (controllo automatico di SAMS): ${path} ${problem}. Tienine conto nel lavoro e nel riassunto.`;
}

const CHECKS_NOTE_PREFIX = "Nota di SAMS: problemi trovati dal controllo automatico";

/** Il riassunto con i problemi che SAMS ha trovato da sé, se ce ne sono (una volta sola). */
export function checksNote(ctx: Pick<ToolContext, "fileProblems">): string {
  if (!ctx.fileProblems?.size) return "";
  return `${CHECKS_NOTE_PREFIX}: ${[...ctx.fileProblems].map(([p, problem]) => `${p} ${problem}`).join("; ")}`;
}

/**
 * Il riassunto con i problemi che SAMS ha trovato da sé (una volta sola, decisa da un
 * flag del server). Un riassunto vuoto resta vuoto: l'esito del task dipende da quello.
 */
export function summaryWithChecksNote(ctx: Pick<ToolContext, "doneSummary" | "fileProblems" | "checksNoted">): string {
  const note = checksNote(ctx);
  if (ctx.checksNoted || !note || !ctx.doneSummary.trim()) return ctx.doneSummary;
  return `${ctx.doneSummary.trim()}\n\n${note}`;
}

/** Quanti file al massimo la nota dei file letti elenca per nome. */
export const READS_NOTE_MAX = 40;
const READS_NOTE_PREFIX = "Nota di SAMS: file letti davvero in questo task";

/**
 * Il riassunto con l'elenco dei file letti davvero, preso dal registro delle letture
 * e non dalle parole del modello. Simulazione 22/11: Sim-Tester ha scritto «tutti i
 * package.json sono validi, nessun duplicato» ed era falso; chi legge il riassunto deve
 * poter confrontare le verifiche dichiarate con quello che l'agente ha aperto.
 */
export function summaryWithReadsNote(ctx: Pick<ToolContext, "doneSummary" | "reads" | "readsNoted">): string {
  if (!ctx.doneSummary.trim() || !ctx.reads?.size) return ctx.doneSummary;
  // Una volta sola, decisa da un flag del server e non dal testo: il modello potrebbe
  // scrivere lui una «Nota di SAMS» con un elenco inventato per far saltare quella vera.
  if (ctx.readsNoted) return ctx.doneSummary;
  // le chiavi sono "path@offset": un file letto a pezzi conta una volta sola
  const paths = [...new Set([...ctx.reads].map((k) => k.slice(0, k.lastIndexOf("@"))))];
  const shown = paths.slice(0, READS_NOTE_MAX).join(", ");
  const rest = paths.length - READS_NOTE_MAX;
  const note = `${READS_NOTE_PREFIX} (${paths.length}): ${shown}${rest > 0 ? ` e altri ${rest}` : ""}`;
  return `${ctx.doneSummary.trim()}\n\n${note}`;
}

/**
 * Avviso di fine passi (collaudo 20/11: Sim-Revisore ha esaurito i passi leggendo e
 * si è chiuso senza lasciare nulla). Vuoto finché restano più di 2 passi.
 */
export function stepBudgetNote(stepsLeft: number | undefined): string {
  if (stepsLeft == null || stepsLeft <= 0 || stepsLeft > 2) return "";
  if (stepsLeft === 2) {
    return "ATTENZIONE: ti restano 2 passi. Non aprire altro lavoro: al prossimo passo salva quanto trovato finora (commento, file o nota) e poi chiama done.";
  }
  return "ATTENZIONE: ti resta 1 solo passo. Adesso, in questo passo, lascia il risultato parziale (commento, file o nota con quanto trovato) e chiama done con un riassunto: dopo il task si interrompe.";
}

/**
 * Un pezzo di un file lungo a partire da `offset` (in caratteri). Se il file continua,
 * in fondo c'è una nota che dice quanto è lungo e con quale offset leggere il resto:
 * prima il testo veniva tagliato con "…" e il modello lo rileggeva all'infinito.
 */
export function readChunk(content: string, offset: number, limit = FILE_READ_LIMIT): string {
  const total = content.length;
  if (offset >= total && total > 0) return `ERRORE: offset ${offset} oltre la fine del file (${total} caratteri).`;
  const end = Math.min(total, offset + limit);
  const chunk = content.slice(offset, end);
  if (end >= total) return chunk;
  return `${chunk}\n\n[File troncato: mostrati i caratteri ${offset}–${end} di ${total} caratteri. Per il resto richiama gh_read_file con offset=${end}.]`;
}

const WEB_FETCH_MAX_REDIRECTS = 4;

/**
 * Legge il corpo fermandosi a `max` byte. `content-length` da solo non basta: una
 * risposta chunked non lo dichiara e verrebbe caricata tutta in memoria.
 */
async function readCapped(resp: Response, max: number): Promise<string | null> {
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Fetch a URL's readable text, with SSRF/size/ok guards. Returns a tool-result string.
 * Redirects are followed by hand so every hop goes through `blockedUrlReason` again —
 * otherwise a public URL could simply redirect to http://localhost. The request itself
 * goes through `guardedFetch`, which re-checks the IPs at connect time (DNS rebinding).
 */
/**
 * Una risposta che non leggeremo va **annullata**: altrimenti il socket resta aperto e
 * continua a riempire la memoria fino al timeout (Ultrareview 2026-11-11).
 */
function discardBody(r: Response): void {
  r.body?.cancel().catch(() => {});
}

async function fetchUrlText(url: string): Promise<string> {
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return "ERRORE: URL non valida — deve iniziare con https://";
  }
  const signal = AbortSignal.timeout(WEB_FETCH_TIMEOUT_MS);
  let current = url;
  let httpResp: Response | null = null;
  for (let hop = 0; hop <= WEB_FETCH_MAX_REDIRECTS; hop++) {
    const blocked = await blockedUrlReason(current);
    if (blocked) return `ERRORE: ${blocked}`;
    // guardedFetch ricontrolla gli IP alla connessione (DNS rebinding) e non segue i redirect.
    const r = await guardedFetch(current, { signal, headers: { "User-Agent": "SAMS-Agent/1.0" } });
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      discardBody(r);
      current = new URL(location, current).toString();
      continue;
    }
    httpResp = r;
    break;
  }
  if (!httpResp) return `ERRORE: troppi redirect (max ${WEB_FETCH_MAX_REDIRECTS})`;
  if (!httpResp.ok) {
    discardBody(httpResp);
    return `ERRORE: HTTP ${httpResp.status} su ${current.slice(0, 70)}`;
  }
  const tooBig = `ERRORE: risposta troppo grande (max ${WEB_FETCH_MAX_BYTES / 1000} kB)`;
  const declared = Number(httpResp.headers.get("content-length") ?? "0");
  if (declared > WEB_FETCH_MAX_BYTES) {
    discardBody(httpResp);
    return tooBig;
  }
  const raw = await readCapped(httpResp, WEB_FETCH_MAX_BYTES);
  if (raw === null) return tooBig;
  const ct = httpResp.headers.get("content-type") ?? "";

  if (!ct.includes("html")) return truncate(raw, WEB_FETCH_LIMIT);

  // Extract page title for context
  const titleMatch = raw.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : "";

  // Strip scripts, styles, then all tags; decode common entities
  const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  const bodyText = raw
    .replace(/<(script|style|nav|header|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();

  const content = pageTitle ? `[${pageTitle}]\n\n${bodyText}` : bodyText;
  return truncate(content, WEB_FETCH_LIMIT);
}

/**
 * Legge prima dal branch del task — dove l'agente stesso o il collega che gli ha passato
 * il lavoro (relay) hanno appena scritto — e solo su 404 (file o branch assenti) dal
 * branch base. Collaudo 2026-11-17: leggendo solo da `main` il destinatario di un relay
 * non vedeva i file del collega e girava a vuoto fino al limite di passi.
 */
async function onTaskBranch<T>(ctx: ToolContext, read: (ref: string) => Promise<T>): Promise<T> {
  if (!ctx.branch || ctx.branch === ctx.s.baseBranch) return read(ctx.s.baseBranch);
  try {
    return await read(ctx.branch);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return read(ctx.s.baseBranch);
    throw err;
  }
}

/** Per le letture dal repo, un 404 di GitHub diventa una frase chiara (quale percorso,
 *  su quali branch si è cercato) invece del JSON grezzo dell'API. */
function notFoundMessage(name: string, args: Record<string, unknown>, ctx: ToolContext, err: unknown): string | null {
  if (!(err instanceof HttpError && err.status === 404)) return null;
  if (name !== "gh_list_files" && name !== "gh_read_file") return null;
  const path = str(args.path) || "/";
  const base = ctx.s.baseBranch;
  const where = ctx.branch && ctx.branch !== base ? `${ctx.branch} e ${base}` : base;
  return `"${path}" non esiste nel repository (cercato su ${where})`;
}

/**
 * gh_read_files: più file in un passo (collaudo 20/11: una revisione file per file
 * esauriva i passi). Al massimo READ_FILES_MAX file e READ_FILES_BUDGET caratteri;
 * un file mancante non blocca gli altri; quelli rimasti fuori sono elencati.
 */
async function readManyFiles(paths: string[], ctx: ToolContext): Promise<string> {
  if (paths.length === 0) return "ERRORE: indica almeno un percorso in paths";
  const batch = paths.slice(0, READ_FILES_MAX);
  const parts: string[] = [];
  const skipped: string[] = [];
  let used = 0;
  for (const p of batch) {
    let text: string;
    try {
      const full = await onTaskBranch(ctx, (ref) => readFile(p, ref));
      const warn = noteFileCheck(ctx, p, full);
      text = (warn ? `${warn}\n\n` : "") + readChunk(full, 0);
      ctx.reads ??= new Set();
      ctx.reads.add(`${p}@0`);
    } catch (err) {
      text = `ERRORE: ${notFoundMessage("gh_read_file", { path: p }, ctx, err) ?? (err as Error).message}`;
    }
    if (parts.length > 0 && used + text.length > READ_FILES_BUDGET) {
      skipped.push(p);
      continue;
    }
    used += text.length;
    parts.push(`=== ${p} ===\n${text}`);
  }
  if (skipped.length) parts.push(`Non letti (troppo testo in una volta): ${skipped.join(", ")} — richiedili con un'altra gh_read_files.`);
  if (paths.length > READ_FILES_MAX) parts.push(`Non letti (massimo ${READ_FILES_MAX} per volta): ${paths.slice(READ_FILES_MAX).join(", ")}`);
  return parts.join("\n\n");
}

/**
 * Execute a single tool call, mutating `ctx` and returning the result string to
 * feed back to the model. Errors are caught and returned as `ERRORE: …` (and
 * surfaced as a WARN) so a single failing tool never aborts the whole loop.
 */
/**
 * Controllo dei permessi prima di eseguire uno strumento. null = si può procedere;
 * altrimenti il testo da restituire al modello come risultato (azione non eseguita).
 */
// isWorkflowPath vive in github.ts (serve anche al commit per spiegare il 404 dello scope
// workflow); si riesporta da qui per chi la importava già.
export { isWorkflowPath };

/** I percorsi che uno strumento di scrittura vuole toccare. */
function pathsOfWrite(name: string, args: Record<string, unknown>): string[] {
  if (name === "gh_write_file") return [str(args.path)];
  if (name === "gh_write_files") return listArg(args.files).map((f) => str((f as Record<string, unknown>)?.path));
  if (name === "gh_delete_files") return listArg(args.paths).map(str);
  return [];
}

export const WORKFLOW_FILES_LABEL = "File della CI (.github/workflows)";
export const OUT_OF_SCOPE_LABEL = "Fuori dai percorsi permessi";

/** Al primo commit del task prepara il suo branch e dice nel log cosa è successo davvero. */
async function ensureTaskBranch(ctx: ToolContext): Promise<void> {
  if (ctx.branchReady) return;
  const created = await createBranch(ctx.branch, ctx.s.baseBranch);
  ctx.branchReady = true;
  ctx.emit({
    agentId: ctx.agentId, agentName: ctx.agentName, level: "INFO",
    message: created ? `Branch ${ctx.branch} creato` : `Lavoro sul branch esistente ${ctx.branch}`,
  });
}

export async function permissionGate(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string | null> {
  const group = groupOfTool(name);
  if (!group || !ctx.perms) return null;
  // La repo è già risultata senza CI in questo task: il nuovo avvio non arriva a GitHub
  // (lo blocca l'esecuzione dello strumento), quindi non si disturba una persona per niente.
  if (name === "gh_trigger_workflow" && ctx.ciNotRun === "no-workflows") return null;
  const { agentId, agentName, emit } = ctx;
  let mode = currentMode(agentId, group, ctx.perms);
  // Doc 28/11, D1: un workflow gira con i segreti della repo. Scriverlo o eliminarlo lo
  // approva sempre una persona, anche con «Scrivere» su Consentito; se le scritture vanno
  // già in attesa di approvazione, la persona lo vede lì e non serve chiedere due volte.
  const ciFiles = group === "write" && mode === "allow" && !mustStage(ctx) && pathsOfWrite(name, args).some(isWorkflowPath);
  if (ciFiles) mode = "ask";
  // Percorsi di scrittura (design 29/11): fuori da quelli permessi si chiede, anche con
  // «Scrivere» su Consentito; con le scritture in attesa di approvazione non si chiede due volte.
  const scope = group === "write" && mode !== "off" && !mustStage(ctx) ? currentScope(agentId, ctx.writeScope) : undefined;
  // Con «task» cade la regola «Solo in»; restano i divieti «Mai» e i file ambigui (in dubbio si chiede).
  const outside = scope ? outsideScope(pathsOfWrite(name, args), ctx.taskWide ? { ...scope, allow: [] } : scope) : [];
  if (outside.length) mode = "ask";
  if (mode === "allow") return null;
  const label = outside.length ? OUT_OF_SCOPE_LABEL : ciFiles ? WORKFLOW_FILES_LABEL : groupLabel(group);
  if (mode === "off") {
    emit({ agentId, agentName, level: "WARN", message: `${name} rifiutato: il gruppo «${label}» è spento per questo agente` });
    return `ERRORE: il gruppo di strumenti «${label}» è spento per questo agente: non puoi usare ${name}. Prosegui senza, o spiega nel riassunto cosa serve.`;
  }
  const call = describeCall(name, args);
  const detail = !outside.length
    ? call
    : `${scope!.unreadable ? "Percorsi permessi non letti dal database. " : ""}Fuori dai percorsi: ${outside.slice(0, 20).join(", ")}${outside.length > 20 ? ` (+${outside.length - 20})` : ""} — ${call}`;
  const since = Date.now();
  const id = newRequestId();
  emit({
    agentId, agentName, level: "WARN",
    message: `Chiede il permesso (${label}): ${truncate(detail, THOUGHT_LIMIT)}`,
    permissionRequest: { id, group, groupLabel: label, tool: name, detail, since },
  });
  const outcome = await askPermission({ id, agentId, agentName, group, groupLabel: label, tool: name, detail, since });
  emit({ agentId, agentName, permissionRequest: null });
  if (outcome === "cancel") {
    throwIfCancelled(agentId);
    return `ERRORE: richiesta di permesso annullata. Non usare ${name}.`;
  }
  if (outcome === "always") {
    // per i file della CI e quelli fuori percorso «sempre» vale per il gruppo, non toglie i
    // limiti: il prossimo workflow o file fuori percorso chiede di nuovo
    ctx.perms[group] = "allow";
    emit({ agentId, agentName, level: "INFO", message: `Permesso «${label}» concesso per sempre` });
    return null;
  }
  if (outcome === "once") {
    emit({ agentId, agentName, level: "INFO", message: `Permesso «${label}» concesso una volta` });
    return null;
  }
  if (outcome === "task") {
    // solo la copia del task in corso: il database non cambia, e i file della CI restano esclusi
    ctx.perms[group] = "allow";
    ctx.taskWide = true;
    emit({ agentId, agentName, level: "INFO", message: `Permesso «${label}» concesso per questo task` });
    return null;
  }
  const why = outcome === "timeout" ? "nessuno ha risposto in tempo" : "una persona l'ha negato";
  emit({ agentId, agentName, level: "WARN", message: `${name} non eseguito: ${why}` });
  return `ERRORE: permesso per ${name} non concesso (${why}). Non riprovare la stessa azione: prosegui senza o spiega nel riassunto cosa ti serviva.`;
}

export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const { s, agentId, agentName, emit } = ctx;
  // Task annullato da un utente: ci si ferma qui, prima di eseguire altro (fuori dal try,
  // così l'errore arriva fino a chi ha avviato il task invece di diventare un risultato).
  throwIfCancelled(agentId);
  // Risposta a un collega (01/12): solo lettura, anche se il modello chiama altro.
  if (ctx.answerMode && name !== "done" && groupOfTool(name) !== "read") {
    emit({ agentId, agentName, level: "WARN", message: `${name} rifiutato: sta rispondendo a un collega (solo lettura)` });
    return `ERRORE: mentre rispondi a un collega puoi solo leggere. Chiama done con la risposta.`;
  }
  // Ultimo passo: il modello riceve solo gli strumenti per concludere, ma può chiamarne
  // altri lo stesso (collaudo 20/11: "read 0 file"). Qui il vincolo diventa effettivo.
  if (ctx.stepsLeft === 0 && !FINAL_STEP_TOOLS.has(name)) {
    emit({ agentId, agentName, level: "WARN", message: `${name} rifiutato: ultimo passo, solo strumenti per concludere` });
    return `ERRORE: all'ultimo passo non puoi usare ${name}. Lascia il risultato (commento, file o nota) e chiama done.`;
  }
  // Scope workflow già risultato mancante: un altro tentativo sui file della CI fallirebbe
  // uguale, quindi non si chiede il permesso a una persona e non si chiama GitHub.
  if (ctx.workflowScopeMissing && pathsOfWrite(name, args).some(isWorkflowPath)) {
    emit({ agentId, agentName, level: "WARN", message: `${name} non eseguito: manca il permesso «workflow» su GitHub (tentativo ripetuto bloccato)` });
    return `GIÀ VERIFICATO in questo task: ${WORKFLOW_SCOPE_HINT} Non riprovare con nessuno strumento: prosegui senza la CI e scrivi nel riassunto cosa serve.`;
  }
  // Permessi per gruppo (idea 2): spento → rifiutato; chiedi prima → si aspetta una persona.
  const denied = await permissionGate(name, args, ctx);
  if (denied) return denied;
  // Stanze iconiche (23/11): che azione è, così la casa mette l'agente nella stanza giusta.
  // Senza messaggio: non è un passo da mostrare nel Log eventi.
  const activity = activityForTool(name);
  if (activity) emit({ agentId, agentName, activity });
  ctx.progress = Math.min(PROGRESS_CAP, ctx.progress + PROGRESS_STEP);
  const progress = ctx.progress;
  let result = "ok";
  try {
    if (name === "gh_list_files") {
      const recursive = args.recursive === true || args.recursive === "true";
      const list = recursive ? listFilesRecursive : listFiles;
      result = (await onTaskBranch(ctx, (ref) => list(str(args.path), ref))).join("\n") || "(vuoto)";
      emit({ agentId, agentName, progress, level: "INFO", message: `ls ${recursive ? "-R " : ""}${str(args.path) || "/"}` });
    } else if (name === "gh_search_code") {
      const query = str(args.query);
      if (query.trim().length < 2) return "ERRORE: scrivi almeno 2 caratteri da cercare";
      if (!ctx.searchCache) {
        ctx.searchCache = await onTaskBranch(ctx, async (ref) => ({ ref, files: filesFromTarball(await downloadTarball(ref, TARBALL_MAX_BYTES)) }));
      }
      result = searchFiles(ctx.searchCache.files, query, str(args.path));
      emit({ agentId, agentName, progress, level: "INFO", message: `cerca "${truncate(query, 60)}"` });
    } else if (name === "gh_read_files") {
      result = await readManyFiles(listArg(args.paths).map(str).filter(Boolean), ctx);
      emit({ agentId, agentName, progress, level: "INFO", message: `read ${listArg(args.paths).length} file` });
    } else if (name === "gh_read_file") {
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const full = await onTaskBranch(ctx, (ref) => readFile(str(args.path), ref));
      const warn = noteFileCheck(ctx, str(args.path), full);
      const chunk = (warn ? `${warn}\n\n` : "") + readChunk(full, offset);
      const key = `${str(args.path)}@${offset}`;
      ctx.reads ??= new Set();
      // Rilettura identica: lo si dice, così il modello va avanti invece di ripetere.
      result = ctx.reads.has(key)
        ? `Già letto in questo task (stesso file, stesso offset): il contenuto è più sopra. Non rileggerlo; prosegui col lavoro.\n\n${chunk}`
        : chunk;
      ctx.reads.add(key);
      emit({ agentId, agentName, progress, level: "INFO", message: `read ${str(args.path)}${offset ? ` (da ${offset})` : ""}` });
    } else if (name === "gh_write_file") {
      const filePath = str(args.path);
      const fileContent = str(args.content);
      const fileMessage = str(args.message) || `SAMS: ${truncate(ctx.title, COMMIT_MSG_LIMIT)}`;
      if (mustStage(ctx)) {
        ctx.stagedFiles.push({ path: filePath, content: fileContent, message: fileMessage });
        emit({ agentId, agentName, progress, level: "INFO", message: `staged ${filePath}` });
      } else {
        await ensureTaskBranch(ctx);
        await writeFile(filePath, fileContent, ctx.branch, fileMessage);
        ctx.wroteFiles = true;
        ctx.searchCache = undefined;
        emit({ agentId, agentName, progress, level: "SUCCESS", message: `write ${filePath}` });
      }
      const warn = noteFileCheck(ctx, filePath, fileContent);
      if (warn) result = `ok\n\n${warn}`;
    } else if (name === "gh_write_files") {
      const rawFiles = listArg(args.files).filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null);
      const files = rawFiles
        .filter((f) => typeof f.path === "string" && typeof f.content === "string")
        .map((f) => ({ path: str(f.path), content: str(f.content) }));
      if (files.length === 0) {
        // Detto anche nel log: prima il modello riceveva l'errore e la persona vedeva solo
        // una nuova richiesta di permesso per lo stesso tentativo.
        emit({ agentId, agentName, progress, level: "ERROR", message: "gh_write_files: nessun file valido nella lista" });
        result = 'ERRORE: nessun file valido nella lista. "files" deve essere una lista di oggetti, ' +
          'es. [{"path": "src/a.ts", "content": "..."}], con path e content come testo.';
      } else {
        const commitMsg = str(args.message) || `SAMS: ${truncate(ctx.title, COMMIT_MSG_LIMIT)}`;
        if (mustStage(ctx)) {
          for (const f of files) ctx.stagedFiles.push({ path: f.path, content: f.content, message: commitMsg });
          emit({ agentId, agentName, progress, level: "INFO", message: `staged ${files.length} file (atomic)` });
          result = `${files.length} file staged per approvazione`;
        } else {
          await ensureTaskBranch(ctx);
          await writeFilesAtomic(files, ctx.branch, commitMsg);
          ctx.wroteFiles = true;
          ctx.searchCache = undefined;
          emit({ agentId, agentName, progress, level: "SUCCESS", message: `write atomico: ${files.map((f) => f.path).join(", ")}` });
          result = `${files.length} file committati atomicamente su ${ctx.branch}`;
        }
        const warns = files.map((f) => noteFileCheck(ctx, f.path, f.content)).filter(Boolean);
        if (warns.length) result = `${result}\n\n${warns.join("\n")}`;
      }
    } else if (name === "gh_delete_files") {
      const paths = [...new Set(listArg(args.paths).map(str).map((p) => p.trim()).filter(Boolean))];
      if (paths.length === 0) return "ERRORE: indica almeno un file in paths";
      const commitMsg = str(args.message) || `SAMS: ${truncate(ctx.title, COMMIT_MSG_LIMIT)}`;
      if (mustStage(ctx)) {
        for (const p of paths) ctx.stagedFiles.push({ path: p, content: "", message: commitMsg, delete: true });
        emit({ agentId, agentName, progress, level: "INFO", message: `staged eliminazione di ${paths.join(", ")}` });
        result = `${paths.length} file da eliminare messi in attesa di approvazione`;
      } else {
        // Un percorso inesistente farebbe fallire tutto il commit: lo si dice prima, per nome.
        const missing: string[] = [];
        for (const p of paths) {
          try {
            await onTaskBranch(ctx, (ref) => readFile(p, ref));
          } catch (err) {
            if (err instanceof HttpError && err.status === 404) missing.push(p);
            else throw err;
          }
        }
        if (missing.length) return `ERRORE: ${missing.join(", ")} non esiste nel repository: nessun file eliminato.`;
        await ensureTaskBranch(ctx);
        await writeFilesAtomic(paths.map((p) => ({ path: p, content: "", delete: true })), ctx.branch, commitMsg);
        ctx.wroteFiles = true;
        ctx.searchCache = undefined;
        for (const p of paths) ctx.fileProblems?.delete(p);
        emit({ agentId, agentName, progress, level: "SUCCESS", message: `eliminati: ${paths.join(", ")}` });
        result = `${paths.length} file eliminati su ${ctx.branch}`;
      }
    } else if (name === "gh_create_issue") {
      const issue = await createIssue(
        str(args.title),
        str(args.body),
        listArg(args.labels).map(String),
      );
      result = `Issue #${issue.number}: ${issue.html_url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Issue #${issue.number} aperta` });
    } else if (name === "gh_list_issues") {
      const label = str(args.label).trim();
      result = await listIssuesForAgent(label || undefined);
      emit({ agentId, agentName, progress, level: "INFO", message: "Issue elencate" });
    } else if (name === "gh_list_prs") {
      result = await listPullRequests();
      emit({ agentId, agentName, progress, level: "INFO", message: `PR elencate` });
    } else if (name === "gh_read_pr") {
      const prNum = Number(args.pr_number);
      if (!Number.isInteger(prNum) || prNum <= 0) return "ERRORE: pr_number non valido";
      result = await readPullRequest(prNum);
      emit({ agentId, agentName, progress, level: "INFO", message: `PR #${prNum} letta` });
    } else if (name === "gh_comment_pr") {
      const prNum = Number(args.pr_number);
      if (!Number.isInteger(prNum) || prNum <= 0) return "ERRORE: pr_number non valido";
      const comment = await commentOnPullRequest(prNum, signAgentComment(str(args.body), agentName));
      result = `Commento pubblicato: ${comment.html_url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Commento su PR #${prNum}` });
    } else if (name === "gh_read_issue") {
      const num = Number(args.issue_number);
      if (!Number.isInteger(num) || num <= 0) return "ERRORE: issue_number non valido";
      result = await readIssueForAgent(num);
      emit({ agentId, agentName, progress, level: "INFO", message: `Issue #${num} letta` });
    } else if (name === "gh_comment_issue") {
      const num = Number(args.issue_number);
      if (!Number.isInteger(num) || num <= 0) return "ERRORE: issue_number non valido";
      const body = str(args.body);
      if (!body.trim()) return "ERRORE: il commento è vuoto";
      const comment = await commentOnIssue(num, signAgentComment(body, agentName));
      result = `Commento pubblicato: ${comment.html_url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Commento su issue #${num}` });
    } else if (name === "gh_pr_status") {
      const prNum = Number(args.pr_number);
      if (!Number.isInteger(prNum) || prNum <= 0) return "ERRORE: pr_number non valido";
      result = await pullRequestStatus(prNum);
      emit({ agentId, agentName, progress, level: "INFO", message: `Stato PR #${prNum}` });
    } else if (name === "gh_merge_pr") {
      const prNum = Number(args.pr_number);
      if (!Number.isInteger(prNum) || prNum <= 0) return "ERRORE: pr_number non valido";
      // Un agente non mergia MAI da solo (scelta dell'utente del 21/11; prima solo con
      // "Richiedi approvazione", revisione di sicurezza 20/11): il merge resta in attesa e,
      // a fine task, l'agente va nella sala d'attesa finché una persona non conferma.
      const method = ["merge", "squash", "rebase"].includes(str(args.method)) ? (str(args.method) as "merge" | "squash" | "rebase") : "squash";
      // La conferma vale per il commit di adesso: si salva la testa della PR e il merge
      // passa a GitHub quello SHA (se la PR cambia prima della conferma, GitHub rifiuta).
      const head = await pullRequestHead(prNum);
      if (!head.open) {
        result = `ERRORE: la PR #${prNum} non è aperta: non c'è niente da mergiare.`;
      } else if (head.fromFork) {
        emit({ agentId, agentName, level: "WARN", message: `Merge PR #${prNum} non chiesto: viene da un fork` });
        result = `ERRORE: la PR #${prNum} viene da un fork: gli agenti non chiedono il merge di codice esterno. Segnalalo nel riassunto e chiama done.`;
      } else {
        ctx.mergeRequest = { prNumber: prNum, method, headSha: head.headSha, headRef: head.headRef, baseRef: head.baseRef, title: head.title };
        emit({ agentId, agentName, progress, level: "INFO", message: `Merge PR #${prNum} chiesto (${head.headRef} → ${head.baseRef} @ ${head.headSha.slice(0, 7)}): serve la conferma di una persona` });
        result =
          `Richiesta di merge della PR #${prNum} registrata (commit ${head.headSha.slice(0, 7)}). Gli agenti non possono mergiare da soli: ` +
          `a fine task aspetterai nella sala d'attesa che una persona confermi o rifiuti. Non riprovare e non aggiungere commit alla PR ` +
          `(la conferma vale solo per questo commit); chiama done con un riassunto.`;
      }
    } else if (name === "gh_list_ci") {
      result = await listCIRuns(str(args.branch) || undefined);
      emit({ agentId, agentName, progress, level: "INFO", message: `CI run elencati` });
      const ci = ciOutcome(result, "runs");
      if (ci) emit({ agentId, agentName, ci });
    } else if (name === "gh_trigger_workflow") {
      const wf = str(args.workflow);
      const ref = str(args.ref);
      if (!wf || !ref) { result = "ERRORE: workflow e ref sono obbligatori"; }
      else {
        const inputs = args.inputs && typeof args.inputs === "object" && !Array.isArray(args.inputs)
          ? (args.inputs as Record<string, string>)
          : undefined;
        // Il base vero è quello del contesto GitHub del task (repo dell'utente o ambiente),
        // non solo quello delle impostazioni; i branch degli ambienti sono comunque esclusi.
        const decision = decideWorkflow({ workflow: wf, ref }, {
          branch: ctx.branch,
          baseBranch: githubContext().baseBranch,
          mustStage: mustStage(ctx),
          protectedBranches: protectedBranches(ctx.s, getSettings().baseBranch),
        });
        if (decision.kind === "refuse") {
          result = `NON AVVIATO: ${decision.reason} Non riprovare con un altro ref; se servono i test, scrivilo nel riassunto.`;
          emit({ agentId, agentName, progress, level: "WARN", message: `Workflow "${wf}" non avviato: ${decision.reason}` });
        } else if (decision.kind === "defer") {
          ctx.workflowRequest = { workflow: wf, ref, ...(inputs ? { inputs } : {}) };
          result = `IN ATTESA: con l'approvazione obbligatoria il workflow "${wf}" parte su "${ref}" solo quando una persona approva il lavoro. Non riprovare: prosegui e scrivi nel riassunto che i test girano dopo l'approvazione.`;
          emit({ agentId, agentName, progress, level: "INFO", message: `Workflow "${wf}" in attesa di approvazione` });
        } else if (ctx.ciNotRun === "no-workflows") {
          // Già verificato: nessun nome può funzionare, non si interroga di nuovo GitHub.
          result =
            "GIÀ VERIFICATO in questo task: la repo non ha nessun workflow di GitHub Actions, quindi nessun nome di workflow può funzionare. " +
            "Non riprovare. Se il task chiede di aggiungere la CI, scrivi il file .github/workflows/<nome>.yml; altrimenti prosegui senza CI " +
            "e scrivi nel riassunto che i test non sono stati eseguiti.";
          emit({ agentId, agentName, progress, level: "WARN", message: `Workflow "${wf}" non avviato: la repo non ha CI (tentativo ripetuto bloccato)` });
        } else {
          const run = await triggerWorkflow(wf, ref, inputs);
          result = run.text;
          if (run.started) ctx.ciStarted = true;
          else ctx.ciNotRun = run.noWorkflows ? "no-workflows" : (ctx.ciNotRun ?? "failed");
          emit(run.started
            ? { agentId, agentName, progress, level: "INFO", message: `Workflow "${wf}" avviato su ${ref}` }
            : { agentId, agentName, progress, level: "WARN", message: `Workflow "${wf}" non avviato: ${truncate(run.text, 120)}` });
        }
      }
    } else if (name === "gh_ci_jobs") {
      const runId = Number(args.run_id);
      if (!Number.isFinite(runId) || runId <= 0) { result = "ERRORE: run_id non valido"; }
      else {
        result = await getWorkflowJobs(runId);
        emit({ agentId, agentName, progress, level: "INFO", message: `Job CI del run #${runId}` });
        const ci = ciOutcome(result, "jobs");
        if (ci) emit({ agentId, agentName, ci });
      }
    } else if (name === "notion_read") {
      const { title: resolved, text } = await readPageByTitle(str(args.page_title));
      result = text;
      emit({ agentId, agentName, progress, level: "INFO", message: `Notion → letta "${resolved}"` });
    } else if (name === "notion_write") {
      const resolved = await appendToPageByTitle(str(args.page_title), str(args.content));
      ctx.notionWrote = true;
      result = `scritto sulla pagina "${resolved}"`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Notion ← "${resolved}"` });
    } else if (name === "notion_create_page") {
      const created = await notionCreatePage(str(args.parent_title), str(args.title), str(args.content));
      ctx.notionWrote = true;
      result = `Pagina "${str(args.title)}" creata: ${created.url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Notion: nuova pagina "${str(args.title)}"` });
    } else if (name === "notion_replace_page") {
      const replaced = await replacePageByTitle(str(args.page_title), str(args.content));
      ctx.notionWrote = true;
      result = `Pagina "${replaced}" sostituita`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Notion ↺ "${replaced}"` });
    } else if (name === "notion_add_row") {
      const fields = (args.fields ?? {}) as Record<string, string>;
      const dbTitle = str(args.database_title);
      const row = await addDatabaseRow(dbTitle, fields);
      ctx.notionWrote = true;
      result = `Riga aggiunta al database "${row.resolvedTitle}": ${row.url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Notion DB ← riga in "${row.resolvedTitle}"` });
    } else if (name === "notion_update_row") {
      const fields = (args.fields ?? {}) as Record<string, string>;
      const dbTitle = str(args.database_title);
      const match = str(args.match);
      const row = await updateDatabaseRow(dbTitle, match, fields);
      ctx.notionWrote = true;
      result = `Riga "${match}" aggiornata nel database "${row.resolvedTitle}": ${row.url}`;
      emit({ agentId, agentName, progress, level: "SUCCESS", message: `Notion DB ↺ riga "${match}" in "${row.resolvedTitle}"` });
    } else if (name === "remember") {
      const key = str(args.key);
      const value = str(args.value);
      if (!key) { result = "ERRORE: key è obbligatoria"; }
      else {
        await setMemory(db(), agentId, key, value);
        result = `Memorizzato: "${key}"`;
        emit({ agentId, agentName, progress, level: "INFO", message: `🧠 Memoria salvata: "${key}"` });
      }
    } else if (name === "recall") {
      const memories = await listMemory(db(), agentId);
      if (!memories.length) {
        result = "Nessuna memoria salvata";
      } else {
        result = memories.map((m) => `[${m.key}]: ${m.value}`).join("\n\n");
        emit({ agentId, agentName, progress, level: "INFO", message: `🧠 Ricordati ${memories.length} memorie` });
      }
    } else if (name === "announce_plan") {
      const steps = listArg(args.steps).map(String);
      result = "Piano ricevuto";
      emit({
        agentId, agentName, plan: steps, level: "INFO",
        message: `📋 Piano (${steps.length} passi): ${steps.slice(0, 3).join(" → ")}${steps.length > 3 ? " …" : ""}`,
      });
    } else if (name === "web_fetch") {
      const url = str(args.url);
      result = await fetchUrlText(url);
      if (!result.startsWith("ERRORE:")) {
        emit({ agentId, agentName, progress, level: "INFO", message: `fetch ${url.slice(0, 70)}` });
      }
    } else if (name === "relay_task") {
      const relayTarget = str(args.target);
      const relayTitle = str(args.title);
      const relayBranch = str(args.branch) || ctx.branch;
      const relayCtx = str(args.context);
      result = `Relay inviato a "${relayTarget}": ${relayTitle}`;
      emit({
        agentId, agentName, progress, level: "SUCCESS",
        message: `→ Relay a ${relayTarget}: ${relayTitle}`,
        relayTo: { target: relayTarget, title: relayTitle, branch: relayBranch, context: relayCtx },
      });
    } else if (name === "ask_agent") {
      result = await askColleague(ctx, { question: str(args.question), target: str(args.target), files: listArg(args.files).map(str) });
    } else if (name === "mcp_call") {
      const server = str(args.server);
      const tool = str(args.tool);
      const mcpArgs = (typeof args.args === "object" && args.args !== null ? args.args : {}) as Record<string, unknown>;
      result = await callMcpTool(parseMcpServers(s.mcpServers), server, tool, mcpArgs);
      emit({
        agentId, agentName, progress,
        level: result.startsWith("ERRORE") ? "WARN" : "INFO",
        message: `MCP ${server}/${tool}`,
      });
    } else if (name === "done") {
      ctx.doneSummary = str(args.summary);
      ctx.finished = true;
    } else {
      result = `strumento sconosciuto: ${name}`;
    }
  } catch (err) {
    // Task annullato (anche mentre aspetta un collega, ask_agent): arriva fino al ciclo.
    if (err instanceof TaskCancelledError) throw err;
    const scopeMissing = err instanceof HttpError && err.message === WORKFLOW_SCOPE_HINT;
    const msg = scopeMissing ? WORKFLOW_SCOPE_HINT : (notFoundMessage(name, args, ctx, err) ?? (err as Error).message);
    result = `ERRORE: ${msg}`;
    if (scopeMissing) {
      ctx.workflowScopeMissing = true;
      result += " Non riprovare con gh_write_file o altri strumenti: senza quel permesso nessuna scrittura in .github/workflows/ può riuscire.";
    }
    emit({ agentId, agentName, level: "WARN", message: `${name}: ${msg}` });
  }
  // Punto di lavoro (idea 5): cosa ha fatto, per riprendere al tentativo dopo.
  noteToolStep(agentId, name, args, result);
  const note = name === "done" ? "" : stepBudgetNote(ctx.stepsLeft);
  return note ? `${result}\n\n${note}` : result;
}

/** Water the SAMS garden for a given agent (1 watering per completed task). Best-effort. */
async function waterAgentGarden(agentName: string): Promise<void> {
  const store = getStore();
  const user = `sams-${agentName.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
  const today = new Date().toISOString().slice(0, 10);
  const prev = (await store.get(user)) ?? emptyGarden(user);
  await store.put(water(prev, 1, new Date().toISOString(), today));
}

/**
 * Il modello ha risposto senza chiamare strumenti: il giro finisce. Se c'è un testo, è la
 * sua conclusione e il task conta come chiuso quanto un `done` esplicito.
 */
export function concludeWithAnswer(ctx: Pick<ToolContext, "doneSummary" | "finished">, text: string | undefined): void {
  ctx.doneSummary = text ?? "";
  if (ctx.doneSummary.trim()) ctx.finished = true;
}

/**
 * Strumenti dell'ultimo passo: solo quelli che lasciano un risultato o chiudono (collaudo
 * 20/11: avvisato di concludere, Sim-Revisore all'ultimo passo ha letto ancora ed è finito
 * a mani vuote). Valgono per tutti gli agenti, qualunque ruolo abbiano.
 */
const FINAL_STEP_TOOLS = new Set([
  "done", "relay_task", "remember",
  "gh_write_file", "gh_write_files", "gh_delete_files", "gh_comment_pr", "gh_comment_issue", "gh_create_issue",
  "notion_write", "notion_create_page", "notion_replace_page", "notion_add_row", "notion_update_row",
]);

export function finalStepSpecs<T extends { name: string }>(specs: T[]): T[] {
  return specs.filter((t) => FINAL_STEP_TOOLS.has(t.name));
}

/** Risposta a un collega: solo gli strumenti del gruppo Leggere, più done. */
export function answerStepSpecs<T extends { name: string }>(specs: T[]): T[] {
  return specs.filter((t) => t.name === "done" || groupOfTool(t.name) === "read");
}

/** Forma del task per i cicli dei provider: normale, o risposta a un collega (body.answer). */
export function answerShape<T extends { name: string }>(body: AssignBody, specs: T[]): { specs: T[]; maxSteps: number; answerMode: boolean } {
  if (!body.answer) return { specs, maxSteps: MAX_STEPS, answerMode: false };
  return { specs: answerStepSpecs(specs), maxSteps: Math.max(1, body.answer.maxSteps), answerMode: true };
}

/** Richiesta del turno di chiusura, senza strumenti, quando i passi sono finiti. */
export const CLOSING_PROMPT =
  "Hai esaurito i passi disponibili e non puoi più usare strumenti. Scrivi ora, in poche righe, " +
  "il risultato parziale: cosa hai trovato o fatto finora e cosa resta da fare.";

/** Il testo del turno di chiusura diventa il riassunto del task, marcato come parziale:
 *  il task resta interrotto (non completato), ma non si chiude più a mani vuote. */
export function recordPartial(ctx: Pick<ToolContext, "doneSummary">, text: string | undefined): void {
  // Il modello può scrivere la chiamata a `done` nel testo (simulazione 24/11): se c'è,
  // il risultato è il suo riassunto, non l'XML grezzo.
  const textDone = parseTextToolCalls(text).find((c) => c.name === "done");
  const t = (typeof textDone?.args.summary === "string" ? textDone.args.summary : text)?.trim();
  if (t) ctx.doneSummary = `Risultato parziale (passi esauriti): ${t}`;
}

/**
 * Esito di un task concluso (senza approvazione in sospeso). Ha scritto file o Notion →
 * "review" (c'è qualcosa da rivedere). Non ha scritto ma ha chiuso con `done` → "done": un
 * task di sola lettura riuscito è **completato** (collaudo 2026-11-10: finiva "idle", e
 * Cronologia, metriche e dashboard pubblica non lo contavano). Né l'uno né l'altro → "idle"
 * con avviso: l'agente si è fermato senza concludere.
 */
export function taskOutcome(ctx: Pick<ToolContext, "wroteFiles" | "notionWrote" | "finished"> & { doneSummary?: string }): {
  status: "review" | "done" | "idle";
  level: "SUCCESS" | "WARN";
  message: string;
  completed: boolean;
} {
  if (ctx.wroteFiles || ctx.notionWrote) {
    if (!ctx.finished) {
      // Ha scritto qualcosa ma non ha concluso (limite di passi): da rivedere, non riuscito.
      return { status: "review", level: "WARN", message: "Interrotto prima della fine: modifiche parziali da controllare", completed: false };
    }
    return { status: "review", level: "SUCCESS", message: "Lavoro completato", completed: true };
  }
  if (ctx.finished) {
    return { status: "done", level: "SUCCESS", message: "Completato (sola lettura, nessuna modifica)", completed: true };
  }
  if (ctx.doneSummary?.trim()) {
    return { status: "idle", level: "WARN", message: "Interrotto al limite di passi: risultato parziale nel riassunto", completed: false };
  }
  return { status: "idle", level: "WARN", message: "Concluso senza modifiche — controlla strumenti/istruzioni", completed: false };
}

/**
 * Shared post-loop wrap-up: emit the summary, either pause for approval (when
 * files were staged) or emit the final status, open a PR if files were pushed,
 * and append the Notion task-log. `prProviderLabel` distinguishes the provider
 * in the PR body.
 */
export async function finalizeTask(
  ctx: ToolContext,
  opts: { totalTokens: number; repoEnabled: boolean; notionEnabled: boolean; prProviderLabel: string },
): Promise<void> {
  const { s, agentId, agentName, emit } = ctx;
  ctx.doneSummary = summaryWithCiNote(ctx);
  if (ctx.doneSummary) emit({ agentId, agentName, level: "INFO", message: truncate(ctx.doneSummary, THOUGHT_LIMIT) });
  // I problemi trovati da SAMS: nel riassunto completo e, a parte, nel registro (WARN).
  const problems = checksNote(ctx);
  if (problems && !ctx.checksNoted) {
    emit({ agentId, agentName, level: "WARN", message: truncate(problems, THOUGHT_LIMIT) });
    ctx.doneSummary = summaryWithChecksNote(ctx);
    ctx.checksNoted = true;
  }
  // La nota dei file letti va nel riassunto completo (storico, revisione) e, a parte,
  // nel registro: in coda al riassunto il taglio a THOUGHT_LIMIT la nasconderebbe.
  const withReads = summaryWithReadsNote(ctx);
  if (withReads !== ctx.doneSummary) {
    emit({ agentId, agentName, level: "INFO", message: truncate(withReads.slice(withReads.lastIndexOf("Nota di SAMS: file letti")), THOUGHT_LIMIT) });
    ctx.doneSummary = withReads;
    ctx.readsNoted = true;
  }
  // Collaudo 21/11, punto 1: il registro mostra il riassunto tagliato a una riga; il
  // risultato intero (la parte utile di un task di sola lettura) va alla UI a parte.
  if (ctx.doneSummary.trim()) {
    emit({ agentId, agentName, result: { title: ctx.title, summary: ctx.doneSummary.slice(0, RESULT_LIMIT) } });
  }

  // File in attesa (approvazione o branch principale): l'agente si ferma qui, con
  // l'eventuale merge chiesto, finché una persona non decide.
  if (ctx.stagedFiles.length > 0) {
    await awaitPerson(ctx, opts.totalTokens);
    if (ctx.notionWrote && s.notionPageId) {
      try { await appendTaskLog({ agentName, title: ctx.title, branch: ctx.branch, repo: currentRepo() }); } catch { /* best-effort */ }
    }
    return;
  }

  const didSomething = ctx.wroteFiles || ctx.notionWrote;
  const outcome = taskOutcome(ctx);
  emit({
    agentId, agentName,
    progress: 100,
    status: outcome.status,
    level: outcome.level,
    message: outcome.message,
    tokens: opts.totalTokens,
  });

  // Task completato → annaffia il giardino dell'agente (collega il lavoro reale alla simulazione).
  if (outcome.completed) {
    waterAgentGarden(agentName).catch(() => {});
  }

  await logTask({
    agentId, agentName,
    title: ctx.title,
    branch: ctx.branch,
    status: outcome.status,
    tokens: opts.totalTokens,
    ts: Date.now(),
    summary: ctx.doneSummary,
  });

  if (opts.repoEnabled && ctx.wroteFiles && s.openPRs) {
    try {
      const pr = await createPullRequest({
        branch: ctx.branch,
        title: ctx.title,
        body: `Automated by SAMS agent **${agentName}** (${opts.prProviderLabel}).\n\n**Task:** ${ctx.title}\n\n_Branch \`${ctx.branch}\` → \`${s.baseBranch}\`._`,
      });
      emit({ agentId, agentName, level: "SUCCESS", message: `${pr.existing ? "PR già aperta, aggiornata" : "PR"} #${pr.number}: ${pr.html_url}` });
    } catch (err) {
      emit({ agentId, agentName, level: "WARN", message: `PR non creata: ${(err as Error).message}` });
    }
  }

  if (didSomething && opts.notionEnabled && s.notionPageId) {
    try {
      await appendTaskLog({ agentName, title: ctx.title, branch: ctx.branch, repo: currentRepo() });
    } catch {
      /* logging is best-effort */
    }
  }

  // Merge chiesto (senza file in attesa): il lavoro sul branch del task è fatto e la PR è
  // aperta; l'agente va nella sala d'attesa finché una persona conferma o rifiuta il merge.
  if (ctx.mergeRequest || ctx.workflowRequest) await awaitPerson(ctx, opts.totalTokens);
}

/**
 * Mette il lavoro in attesa di una persona e lo annuncia. Push sul branch principale o
 * merge → `mainGate`: l'agente è nella sala d'attesa e non riceve altri task.
 */
async function awaitPerson(ctx: ToolContext, totalTokens: number): Promise<void> {
  const { s, agentId, agentName, emit } = ctx;
  const toMain = onMainBranch(ctx) && ctx.stagedFiles.length > 0;
  setPending(agentId, {
    branch: ctx.branch, title: ctx.title, agentName, files: ctx.stagedFiles, github: githubContext(),
    ownerUserId: currentRunUser(),
    ...(toMain ? { toMain: true } : {}),
    ...(ctx.mergeRequest ? { merge: ctx.mergeRequest } : {}),
    ...(ctx.workflowRequest ? { workflow: ctx.workflowRequest } : {}),
  });
  const gate = toMain || !!ctx.mergeRequest;
  const what = [
    ctx.stagedFiles.length > 0
      ? `${ctx.stagedFiles.length} file${ctx.stagedFiles.length > 1 ? " pronti" : " pronto"}${toMain ? ` per ${s.baseBranch}` : ""}`
      : "",
    ctx.mergeRequest ? `merge della PR #${ctx.mergeRequest.prNumber}` : "",
    ctx.workflowRequest ? `workflow ${ctx.workflowRequest.workflow}` : "",
  ].filter(Boolean).join(" + ");
  emit({
    agentId, agentName,
    status: "awaiting_approval",
    progress: 100,
    level: "WARN",
    message: gate
      ? `In sala d'attesa: ${what} — conferma o rifiuta nel pannello`
      : `${what} — approva o rifiuta nel pannello`,
    pendingFiles: ctx.stagedFiles,
    ...(ctx.mergeRequest ? { pendingMerge: ctx.mergeRequest } : {}),
    ...(ctx.workflowRequest ? { pendingWorkflow: { workflow: ctx.workflowRequest.workflow, ref: ctx.workflowRequest.ref } } : {}),
    ...(gate ? { mainGate: true } : {}),
    tokens: totalTokens,
  });
  // Nel registro anche i task in attesa: il Reparto revisioni ne mostra la storia.
  if (ctx.stagedFiles.length > 0) {
    await logTask({ agentId, agentName, title: ctx.title, branch: ctx.branch, status: "awaiting_approval", tokens: totalTokens, ts: Date.now(), summary: ctx.doneSummary });
  }
}
