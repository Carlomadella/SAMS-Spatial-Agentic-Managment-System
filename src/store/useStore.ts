import { create } from "zustand";
import type { RoomId } from "../lib/roomFor";
import { persist, createJSONStorage } from "zustand/middleware";
import {
  AGENT_COLORS,
  type ActivityView,
  type Agent,
  type AgentColor,
  type AgentMood,
  type AgentStatus,
  type BottomTab,
  type ChatMessage,
  type EnvironmentName,
  type Handoff,
  type LogEvent,
  type TaskResult,
  type LogLevel,
  type PendingFile,
  type PendingMerge,
  type PendingWorkflow,
  type QueuedTask,
  type SimIssue,
  type TaskRecord,
  type Toast,
  type Vec2,
} from "../types";
import { SEED_AGENTS } from "../data/seed";
import { clampToRoom, freeFromWalls, house, SPAWN_POINT, type HouseLayout } from "../data/world";

/**
 * La pianta della casa, da usare nei componenti: stanze fisse (23/11), con una
 * postazione per agente in Biblioteca, Officina e Laboratorio (24/11).
 */
export function useHouse(): HouseLayout {
  return house(useStore((s) => s.agents.length));
}
import { clamp, uid } from "../lib/utils";
import { canonicalRole } from "../lib/agentRoles";
import { countsAsUnread } from "../lib/chat";
import { sanitizePeople } from "../lib/presence";
import { pruneCursors as prunePureCursors, type LiveCursor } from "../lib/cursors";
import { pruneSelections as prunePureSelections, type RemoteSelection } from "../lib/selections";
import { pruneSim as prunePureSim, ingestSim, iAmSimulator, liveAgentPositions, type SimAgent } from "../lib/worldsim";
import type { ViewerRole } from "../lib/roleUi";
import type { GithubAccountStatus } from "../lib/backend";
import { NO_ENV_BRANCHES, type EnvBranches } from "../lib/environments";
import { reconcileAgents, type RemoteWorldAgent } from "../lib/reconcile";
import { XP_PER_TASK } from "../lib/skill";
import type { EngineStatus } from "../lib/engine";
import { applyTemplate, migrateLegacyRoleRules, templateFromAgent, type AgentTemplate } from "../lib/agentTemplates";
import { dropFakeSeedXp } from "../lib/fakeSeedXp";
import { addPreset, removePreset } from "../lib/agentPresets";
import { DEFAULT_ROOM_THEME } from "../lib/roomThemes";
import { DEFAULT_OFFICE_ARRANGEMENT } from "../lib/officeLayout";
import type { FurniturePlacement } from "../lib/furnitureLayout";
import { bumpAffinity as bumpAffinityMap, type AffinityMap } from "../lib/relationships";
import { advanceGoal as advanceGoalList, type Goal } from "../lib/goals";
import { earnCoins as earnCoinsMap, type Wallets } from "../lib/economy";
import { enqueueOrdered } from "../lib/orchestration";
import type { ChainRule } from "../lib/chains";
import { storageGet } from "../lib/safeStorage";
import {
  addContributor,
  advanceRun,
  sanitizePlaybookInput,
  startRun,
  type Playbook,
  type PlaybookRun,
} from "../lib/collaboration";

/** Perché si toglie il task a un agente (simulazioni 21/11 e 30/11: a ogni task finito il
 *  log diceva «Task annullato», anche se nessuno l'aveva annullato). */
export type ClearReason = "cancelled" | "freed" | "finished";
const CLEAR_LOG: Record<ClearReason, string | null> = {
  cancelled: "Task annullato · ora inattivo",
  freed: "Task tolto · ora inattivo",
  finished: null,
};

const STATUS_LEVEL: Record<AgentStatus, LogLevel> = {
  idle: "IDLE",
  working: "INFO",
  review: "WARN",
  blocked: "ERROR",
  done: "SUCCESS",
  awaiting_approval: "WARN",
};

interface State {
  // --- domain ---
  agents: Agent[];
  events: LogEvent[];
  tasks: TaskRecord[];
  environment: EnvironmentName;
  selectedAgentId: string | null;
  /** La telecamera segue l'agente selezionato; si spegne al primo movimento manuale della visuale. */
  cameraFollow: boolean;
  /** Cresce a ogni richiesta di «Vista d'insieme»: la scena la guarda e vola al centro. */
  homeViewTick: number;

  // --- ui ---
  activity: ActivityView;
  bottomTab: BottomTab;
  commandOpen: boolean;
  settingsOpen: boolean;
  /** Reparto revisioni aperto (schermata grande); `reviewAgentId` = richiesta selezionata. */
  reviewOpen: boolean;
  reviewAgentId: string | null;
  openReview: (agentId?: string | null) => void;
  closeReview: () => void;
  /** Categoria aperta nella finestra Impostazioni (vedi `SETTINGS_SECTIONS`). */
  settingsSection: string;
  gardenOpen: boolean;
  /** Percorso del file del repo aperto nel visualizzatore, o null (transient). */
  openedFilePath: string | null;
  /** Branch del repo di lavoro (dalla sidebar), per leggere il contenuto dei file. */
  repoBranch: string;
  /** Interactive UI tour overlay (transient — never persisted). */
  tourOpen: boolean;
  theme: "dark" | "light";
  /** Tema cromatico della stanza 3D (pareti/pavimento/modanature). */
  roomTheme: string;
  /** Disposizione dei mobili del salotto (personalizzazione dell'ufficio). */
  officeLayout: string;
  /** Offset per-mobile dal drag libero (id → dx/dz), persistito localmente. */
  furniturePlacements: Record<string, FurniturePlacement>;
  /** Modalità "riordino": in scena i mobili diventano trascinabili (non persistita). */
  roomEditMode: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  bottomOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;

  /** whether the optional managed-agents runtime is connected */
  backendOnline: boolean;
  /** il runtime ha negato il biglietto dello stream (401): con i ruoli attivi serve l'accesso (D4-C) */
  streamAuthRequired: boolean;
  /** how many views (SSE clients) are watching the world right now; 1 = just you */
  observers: number;
  /** Stato del motore AI annunciato dal runtime (barra in basso); null finché non c'è. */
  engine: EngineStatus | null;
  /** last-seen authoritative world version from the server (CAS base, monotonic). */
  serverWorldVersion: number;
  /** distinct names of who is watching right now (empty on old runtimes) */
  people: string[];
  /** live presence cursors from other views, keyed by view id (server-owned,
   *  ephemeral — pruned on staleness, never persisted). */
  cursors: Record<string, LiveCursor>;
  /** which agent each other view has selected, keyed by view id (server-owned,
   *  ephemeral — pruned on staleness, never persisted). */
  remoteSelections: Record<string, RemoteSelection>;
  /** who holds the authoritative driver lease (opzione B3), or null if nobody. */
  worldDriver: { holderId: string; name: string } | null;
  /** live agent positions pushed by the driver (opzione B3), keyed by agent id —
   *  followers adopt these read-only to animate the shared movement. Server-owned,
   *  ephemeral (pruned on staleness, never persisted). */
  remoteSim: Record<string, SimAgent>;
  /** id di QUESTA vista (dal backend), per capire se siamo il driver senza importare
   *  `backend` nello store (eviterebbe un ciclo). Seminato una volta all'avvio; ""
   *  finché non impostato → trattati come simulatore, come una vista da sola. */
  selfViewerId: string;
  /** workspace chat: server-owned messages (not persisted locally) */
  chatMessages: ChatMessage[];
  /** the name this view posts under in the workspace chat (persisted) */
  chatName: string;
  /** nome dell'account loggato (dal server, non persistito): identità di default
   *  per presence/cursori/chat quando l'utente non ha scelto un nome personalizzato. */
  accountName: string;
  /** unread chat messages while the Chat tab isn't the active one (transient) */
  chatUnread: number;
  /** ruolo del chiamante sul workspace (server-owned; owner in dev aperto) */
  viewerRole: ViewerRole;
  /** true se il server impone i ruoli (token configurati): guida il badge in UI */
  roleEnforced: boolean;
  /** whether the runtime has its keys set (ready to run tasks) */
  runtimeReady: boolean;
  /** modello usato davvero dal provider attivo ("" se il runtime non l'ha ancora detto) */
  runtimeModel: string;
  /** branch base del repo di lavoro secondo il runtime ("" se non lo ha detto o non c'è repo) */
  runtimeBranch: string;
  /** il runtime ha strumenti per lavorare (GitHub/Notion/MCP); null finché non l'ha detto */
  toolsReady: boolean | null;
  /** branch base di Dev/Staging/Prod impostati dall'owner ("" = branch base solito) */
  envBranches: EnvBranches;
  /** collegamento GitHub di chi guarda ("Accedi con GitHub"); null se ignoto */
  githubAccount: GithubAccountStatus | null;
  /** Live Sim: agents pick GitHub issues automatically when enabled */
  simMode: boolean;
  /** GitHub label filter for Live Sim (default "sams") */
  simLabel: string;
  /** Current issues fetched from GitHub for the Live Sim */
  simIssues: SimIssue[];
  /** cumulative Gemini tokens used across tasks this workspace */
  tokensUsed: number;
  /** transient on-screen notifications */
  toasts: Toast[];

  // --- actions: agents ---
  /** Crea subito un agente (usato dopo la conferma della finestra «Nuovo agente», dal
   *  terminale e dai template). `opts` sceglie nome (reso unico) e ruolo. */
  addAgent: (
    color?: AgentColor,
    opts?: { name?: string; role?: string; model?: string; instructions?: string; presetId?: string },
  ) => string;
  /** Finestra «Nuovo agente» aperta (con l'eventuale colore chiesto) o null. */
  newAgentOpen: { color?: AgentColor } | null;
  /** Apre la finestra di conferma invece di creare subito l'agente. */
  openNewAgent: (color?: AgentColor) => void;
  closeNewAgent: () => void;
  removeAgent: (id: string) => void;
  /** Agente di cui si sta chiedendo conferma della cancellazione (finestra aperta), o null. */
  agentToRemove: string | null;
  /** Apre la finestra «Eliminare l'agente?»: i pulsanti del cestino passano da qui. */
  askRemoveAgent: (id: string) => void;
  cancelRemoveAgent: () => void;
  selectAgent: (id: string | null) => void;
  setCameraFollow: (v: boolean) => void;
  /** Pulsante «Vista d'insieme»: smette di seguire e chiede alla scena di tornare al centro. */
  requestHomeView: () => void;
  setRole: (id: string, role: string) => void;
  setInstructions: (id: string, instructions: string) => void;
  setMeta: (id: string, meta: boolean) => void;
  setRepo: (id: string, repo: string) => void;
  /** Squadra dell'agente (testo libero; vuoto = nessuna). */
  setSquad: (id: string, squad: string) => void;
  applyTemplate: (id: string, t: AgentTemplate) => void;
  /** Preset ruolo/modello salvati dall'utente (persistiti), applicabili in un click. */
  agentPresets: AgentTemplate[];
  /** Salva la configurazione corrente di un agente come preset con un nome. */
  saveAgentPreset: (agentId: string, name: string) => void;
  /** Rimuove un preset salvato per id. */
  removeAgentPreset: (id: string) => void;
  moveAgent: (id: string, target: Vec2) => void;
  arriveAgent: (id: string) => void;
  /** Rimette a posto un agente fermo (es. fuori da un muro); non tocca chi sta camminando. */
  placeAgent: (id: string, position: Vec2) => void;
  /** Manda un agente in una stanza (il tipo impedisce nomi di stanze che non esistono). */
  sendToZone: (id: string, zoneId: RoomId) => void;
  setStatus: (id: string, status: AgentStatus) => void;
  assignTask: (id: string, title: string, branch: string) => void;
  updateProgress: (id: string, progress: number) => void;
  /** Toglie il task e rimette l'agente inattivo. Il motivo decide cosa scrive il log:
   *  «cancelled» = annullato da una persona, «freed» = tolto a mano dal terminale,
   *  «finished» = task già concluso (il log l'ha già detto, non si aggiunge niente). */
  clearTask: (id: string, reason: ClearReason) => void;
  /** Increase every agent's hunger over time (driven by HungerBridge). */
  growHunger: (amount: number) => void;
  /** Reduce a single agent's hunger (e.g. a manual "snack"). */
  feedAgent: (id: string, amount: number) => void;
  renameAgent: (id: string, name: string) => void;
  enqueueTask: (id: string, task: QueuedTask) => void;
  shiftQueue: (id: string) => void;
  removeFromQueue: (id: string, index: number) => void;
  setPendingFiles: (id: string, files: PendingFile[]) => void;
  clearPendingFiles: (id: string) => void;
  /** Cosa aspetta l'agente (ricaricato dal server dopo un refresh della pagina). */
  setPendingWork: (id: string, work: { pendingFiles: PendingFile[]; pendingMerge?: PendingMerge; pendingWorkflow?: PendingWorkflow; mainGate?: boolean }) => void;
  pendingRelays: Array<{ target: string; title: string; branch: string; context: string; fromName: string; fromId: string }>;
  pushRelay: (r: { target: string; title: string; branch: string; context: string; fromName: string; fromId: string }) => void;
  shiftRelay: () => void;
  /** "Wakes": contextual tasks to assign to a free agent (webhook or routine). */
  pendingWakes: Array<{ title: string; branch?: string; reason: string; source?: "webhook" | "routine" }>;
  pushWake: (w: { title: string; branch?: string; reason: string; source?: "webhook" | "routine" }) => void;
  shiftWake: () => void;
  /** Opt-in: assign incoming-webhook "wakes" to a free agent automatically. */
  webhookAutoAssign: boolean;
  setWebhookAutoAssign: (v: boolean) => void;
  /** Opt-in: idle meta-agents propose SAMS improvements on their own. */
  metaProactive: boolean;
  setMetaProactive: (v: boolean) => void;
  /** Opt-in: high-signal events raise an OS desktop notification when the tab is hidden. */
  desktopNotifications: boolean;
  setDesktopNotifications: (v: boolean) => void;
  /** Short-lived handoff arcs drawn in the 3D scene. */
  handoffs: Handoff[];
  addHandoff: (fromId: string, toId: string) => void;
  /** Pairwise affinity built up by collaboration (relay handoffs + chatter). */
  affinity: AffinityMap;
  bumpAffinity: (a: string, b: string, delta?: number) => void;
  /** Long-term goals ("projects"): a milestone of N completed tasks per agent. */
  goals: Goal[];
  addGoal: (agentId: string, title: string, milestone: number) => void;
  advanceAgentGoal: (agentId: string, by?: number) => void;
  removeGoal: (id: string) => void;
  /** Token economy: per-agent "coin" balances, earned by completing work. */
  wallets: Wallets;
  earnCoins: (agentId: string, amount: number) => void;
  /** Reazioni a catena: regole dichiarative "task completato → nuovo task". */
  chains: ChainRule[];
  addChain: (rule: Omit<ChainRule, "id">) => void;
  updateChain: (id: string, patch: Partial<Omit<ChainRule, "id">>) => void;
  removeChain: (id: string) => void;
  toggleChain: (id: string) => void;
  /** Protocolli di collaborazione: modelli di pipeline multi-agente (persistiti). */
  playbooks: Playbook[];
  addPlaybook: (input: Omit<Playbook, "id">) => void;
  removePlaybook: (id: string) => void;
  /** Run in corso dei playbook (lo "stato condiviso" dei tavoli, persistite). */
  playbookRuns: PlaybookRun[];
  /** Avvia un playbook: crea e registra la run al primo stadio, e la restituisce. */
  startPlaybook: (playbookId: string) => PlaybookRun | null;
  /** Avanza la run allo stadio successivo (chiamata dal bridge al completamento),
   * registrando il nome dell'agente che ha chiuso lo stadio come contributore. */
  advancePlaybookRun: (runId: string, contributor?: string) => void;
  /** Scarta una run (conclusa o abbandonata). */
  removePlaybookRun: (runId: string) => void;

  // --- actions: world / log ---
  log: (e: Omit<LogEvent, "id" | "ts">) => void;
  /** Ultima frase "detta" da ogni agente (chiacchiere sociali): solo fumetto 3D,
   *  non entra nel Log eventi né nello stato salvato. */
  speech: Record<string, { id: string; text: string; ts: number }>;
  say: (agentId: string, text: string) => void;
  /** Ultimo risultato completo di ogni agente (riassunto finale del task), per l'Inspector.
   *  Collaudo 21/11, punto 1: resta anche quando il task si chiude o la pagina si ricarica. */
  results: Record<string, TaskResult>;
  /** Stanze iconiche: che azione sta facendo ogni agente (dal runtime) e da quando. */
  agentActivity: Record<string, { kind: ActivityKind; at: number }>;
  /** Nome breve dell'ultimo file scritto da ogni agente (monitor dell'Officina). */
  lastWrite: Record<string, string>;
  /** Ultimo esito dei test letto dalla CI (lampada del Laboratorio). */
  labResult: { result: "success" | "failure"; at: number } | null;
  clearEvents: () => void;
  clearTasks: () => void;
  setEnvironment: (env: EnvironmentName) => void;
  resetWorld: () => void;
  /** Adotta lo snapshot autorevole del server negli agenti locali (frontiera #1). */
  adoptWorld: (remote: RemoteWorldAgent[]) => void;
  /** Aggiorna la versione autorevole nota del mondo (monotòna: mai indietro). */
  noteWorldVersion: (version: number) => void;

  // --- actions: ui ---
  setActivity: (a: ActivityView) => void;
  setBottomTab: (t: BottomTab) => void;
  setCommandOpen: (open: boolean) => void;
  /** Apre/chiude le Impostazioni; con `section` le apre su quella categoria. */
  setSettingsOpen: (open: boolean, section?: string) => void;
  setSettingsSection: (section: string) => void;
  setGardenOpen: (open: boolean) => void;
  /** Apre un file del repo nel visualizzatore (per percorso repo-relativo). */
  openRepoFile: (path: string) => void;
  /** Chiude il visualizzatore di file. */
  closeRepoFile: () => void;
  /** Registra il branch del repo di lavoro (dalla sidebar). */
  setRepoBranch: (branch: string) => void;
  setTourOpen: (open: boolean) => void;
  toggleTheme: () => void;
  setRoomTheme: (id: string) => void;
  setOfficeLayout: (id: string) => void;
  setRoomEditMode: (on: boolean) => void;
  setFurniturePlacement: (id: string, placement: FurniturePlacement) => void;
  resetFurniture: (id?: string) => void;
  setLeftOpen: (open: boolean) => void;
  setRightOpen: (open: boolean) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  toggleBottom: () => void;
  toggleFocus: () => void;
  setLeftWidth: (w: number) => void;
  setRightWidth: (w: number) => void;
  setBottomHeight: (h: number) => void;

  // --- actions: runtime (managed agents) ---
  setBackendOnline: (online: boolean) => void;
  setStreamAuthRequired: (required: boolean) => void;
  setRuntimeReady: (ready: boolean) => void;
  setRuntimeModel: (model: string) => void;
  setToolsReady: (ready: boolean | null) => void;
  setEnvBranches: (branches: EnvBranches) => void;
  setGithubAccount: (account: GithubAccountStatus | null) => void;
  setRuntimeBranch: (branch: string) => void;
  setSimMode: (on: boolean) => void;
  setSimLabel: (label: string) => void;
  setSimIssues: (issues: SimIssue[]) => void;
  setChatMessages: (messages: ChatMessage[]) => void;
  pushChatMessage: (message: ChatMessage) => void;
  setChatName: (name: string) => void;
  /** Registra il nome dell'account loggato appreso dal server (`/api/whoami`). */
  setAccountName: (name: string) => void;
  markChatRead: () => void;
  /** Registra il ruolo del chiamante appreso dal server (`/api/whoami`). */
  setViewer: (role: ViewerRole, enforced: boolean) => void;
  pushToast: (level: LogLevel, message: string) => void;
  dismissToast: (id: string) => void;
  applyRemote: (e: {
    agentId: string;
    agentName?: string;
    status?: AgentStatus;
    progress?: number;
    level?: LogLevel;
    message?: string;
    /** testo tecnico dietro a un errore tradotto dal server */
    detail?: string;
    /** risultato completo del task (riassunto finale) */
    result?: { title: string; summary: string };
    /** Stanze iconiche: che azione sta facendo l'agente */
    activity?: ActivityKind;
    /** esito dei test letto dalla CI */
    ci?: "success" | "failure";
    tokens?: number;
    pendingFiles?: PendingFile[];
    pendingMerge?: PendingMerge;
    pendingWorkflow?: PendingWorkflow;
    mainGate?: boolean;
    relayTo?: { target: string; title: string; branch: string; context: string };
    plan?: string[];
    /** branch reale annunciato dal runtime all'avvio del task */
    branch?: string;
    wake?: { title: string; branch?: string; reason: string; source?: "webhook" | "routine" };
    presence?: number;
    engine?: EngineStatus;
    /** titolo del task partito dal server (coda, idea 4) */
    taskTitle?: string;
    people?: string[];
    chat?: { id: string; author: string; text: string; ts: number };
    world?: { agents: RemoteWorldAgent[]; version: number; updatedAt: number };
    cursor?: LiveCursor;
    selection?: RemoteSelection;
    driver?: { holderId: string; name: string };
    worldsim?: { agents: { id: string; x: number; z: number; tx: number | null; tz: number | null }[]; ts: number };
  }) => void;
  /** set who holds the driver lease (null = nobody). */
  setWorldDriver: (d: { holderId: string; name: string } | null) => void;
  /** upsert a live presence cursor from another view (frontiera #2). */
  applyCursor: (c: LiveCursor) => void;
  /** drop presence cursors that have gone stale. */
  pruneCursors: () => void;
  /** upsert a remote view's current agent selection (frontiera #2). */
  applySelection: (s: RemoteSelection) => void;
  /** drop remote selections that have gone stale. */
  pruneSelections: () => void;
  /** adopt the driver's live movement snapshot (opzione B3); replaces prior sim. */
  applyWorldSim: (agents: { id: string; x: number; z: number; tx: number | null; tz: number | null; energy?: number; hunger?: number }[]) => void;
  /** drop live movement states that have gone stale (driver went quiet). */
  pruneSim: () => void;
  /** id di questa vista dal backend (per il gating driver/follower). */
  setSelfViewerId: (id: string) => void;
  /** al passaggio di lease (follower→simulatore) semina la posizione degli agenti
   *  dall'ultima posizione live seguita, così la simulazione riparte senza scatto. */
  seedLivePositions: () => void;
}

function nextColor(agents: Agent[]): AgentColor {
  const counts = new Map<AgentColor, number>();
  for (const c of AGENT_COLORS) counts.set(c, 0);
  for (const a of agents) counts.set(a.color, (counts.get(a.color) ?? 0) + 1);
  // pick the least-used color (ties resolved by palette order)
  let best: AgentColor = AGENT_COLORS[0];
  let bestCount = Infinity;
  for (const c of AGENT_COLORS) {
    const n = counts.get(c) ?? 0;
    if (n < bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

function uniqueName(agents: Agent[], color: AgentColor, wanted?: string): string {
  const base = wanted?.trim() || `${color}-agent`;
  const taken = new Set(agents.map((a) => a.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i += 1;
  return `${base}-${i}`;
}

/** Colore e nome che un nuovo agente avrebbe (proposta della finestra «Nuovo agente»). */
export function suggestNewAgent(agents: Agent[], color?: AgentColor): { color: AgentColor; name: string } {
  const c = color ?? nextColor(agents);
  return { color: c, name: uniqueName(agents, c) };
}

/** Identità dell'utente di *questa* vista per l'attribuzione (chi assegna/completa
 *  il task): il nome scelto a mano in chat, poi l'account loggato, infine "Ospite".
 *  Rispecchia `viewerName()` in `lib/backend`, ma vive qui per non importare il
 *  backend nello store (eviterebbe un ciclo). */
function selfActor(s: Pick<State, "chatName" | "accountName">): string {
  return s.chatName?.trim() || s.accountName?.trim() || "Ospite";
}

/** Compute mood from status, energy and hunger — outcome signals take priority. */
function moodFor(status: AgentStatus, energy: number, hunger: number, prevMood: AgentMood): AgentMood {
  if (status === "blocked") return "frustrated";
  if (status === "done" || status === "review") return "proud";
  if (hunger >= 80) return "hungry"; // starving has its own mood, distinct from tired
  if (status === "idle") return energy >= 70 ? "happy" : "focused";
  if (energy < 30) return "tired"; // low energy = worn out
  if (status === "working" || status === "awaiting_approval") return "focused";
  return prevMood;
}

function patchLatestTask(
  tasks: TaskRecord[],
  agentId: string,
  patch: Partial<TaskRecord>,
): TaskRecord[] {
  for (let i = tasks.length - 1; i >= 0; i--) {
    if (tasks[i].agentId === agentId) {
      const next = tasks.slice();
      next[i] = { ...next[i], ...patch };
      return next;
    }
  }
  return tasks;
}

export type ActivityKind = "read" | "write" | "test";

/**
 * Nome breve dell'ultimo file scritto, dai messaggi del runtime («write src/a.ts»,
 * «staged src/a.ts», «write atomico: a.ts, b.ts»). `null` se il messaggio non è una scrittura.
 */
export function writtenFileName(message: string): string | null {
  const m = message.match(/^(?:write|staged) (?:atomico: )?(.+)$/);
  if (!m || /^\d+ file\b/.test(m[1])) return null;
  const last = m[1].split(",").pop()!.trim();
  return last.split("/").pop() || null;
}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
  agents: SEED_AGENTS.map((a) => ({ ...a })),
  // Il log parte vuoto: niente cronologia inventata (collaudo 2026-11-10).
  events: [],
  tasks: [],
  environment: "staging",
  selectedAgentId: null,
  cameraFollow: true,
  homeViewTick: 0,

  activity: "explorer",
  bottomTab: "eventlog",
  commandOpen: false,
  settingsOpen: false,
  reviewOpen: false,
  reviewAgentId: null,
  openReview: (agentId = null) => set({ reviewOpen: true, reviewAgentId: agentId }),
  closeReview: () => set({ reviewOpen: false }),
  settingsSection: "account",
  gardenOpen: false,
  openedFilePath: null,
  repoBranch: "",
  tourOpen: false,
  theme: storageGet("sams.theme") === "light" ? "light" : "dark",
  roomTheme: DEFAULT_ROOM_THEME,
  officeLayout: DEFAULT_OFFICE_ARRANGEMENT,
  furniturePlacements: {},
  roomEditMode: false,
  leftOpen: true,
  rightOpen: true,
  bottomOpen: true,
  leftWidth: 256,
  rightWidth: 296,
  bottomHeight: 248,
  backendOnline: false,
  streamAuthRequired: false,
  observers: 1,
  engine: null,
  serverWorldVersion: 0,
  people: [],
  cursors: {},
  remoteSelections: {},
  worldDriver: null,
  remoteSim: {},
  selfViewerId: "",
  chatMessages: [],
  chatName: "",
  accountName: "",
  chatUnread: 0,
  viewerRole: "owner",
  roleEnforced: false,
  runtimeReady: false,
  runtimeModel: "",
  runtimeBranch: "",
  toolsReady: null,
  envBranches: NO_ENV_BRANCHES,
  githubAccount: null,
  simMode: false,
  simLabel: "sams",
  simIssues: [],
  tokensUsed: 0,
  toasts: [],
  pendingRelays: [],
  pendingWakes: [],
  webhookAutoAssign: false,
  metaProactive: false,
  desktopNotifications: false,
  handoffs: [],
  affinity: {},
  goals: [],
  wallets: {},
  chains: [],
  playbooks: [],
  playbookRuns: [],

  log: (e) =>
    set((s) => ({
      events: [...s.events, { ...e, id: uid("evt"), ts: Date.now() }].slice(-300),
    })),

  speech: {},
  results: {},
  agentActivity: {},
  lastWrite: {},
  labResult: null,
  say: (agentId, text) =>
    set((s) => ({ speech: { ...s.speech, [agentId]: { id: uid("say"), text, ts: Date.now() } } })),

  newAgentOpen: null,
  openNewAgent: (color) => set({ newAgentOpen: color ? { color } : {} }),
  closeNewAgent: () => set({ newAgentOpen: null }),

  addAgent: (color, opts) => {
    const { agents, log } = get();
    const c = color ?? nextColor(agents);
    const name = uniqueName(agents, c, opts?.name);
    const id = uid("agent");
    const agent: Agent = {
      id,
      name,
      color: c,
      model: opts?.model?.trim() || "Claude Sonnet",
      role: opts?.role?.trim() || "Generalist",
      instructions: opts?.instructions ?? "",
      ...(opts?.presetId ? { presetId: opts.presetId } : {}),
      status: "idle",
      position: [...SPAWN_POINT] as Vec2,
      target: null,
      task: null,
      taskQueue: [],
      energy: 100,
      hunger: 0,
      mood: "happy",
      xp: 0,
    };
    set((s) => ({ agents: [...s.agents, agent], cameraFollow: true, selectedAgentId: id }));
    log({ agentId: id, agentName: name, color: c, level: "INFO", message: "Agente creato nell'area di lavoro" });
    return id;
  },

  removeAgent: (id) => {
    const a = get().agents.find((x) => x.id === id);
    set((s) => ({
      agents: s.agents.filter((x) => x.id !== id),
      selectedAgentId: s.selectedAgentId === id ? null : s.selectedAgentId,
    }));
    if (a) get().log({ agentId: null, agentName: a.name, color: a.color, level: "WARN", message: "Agente rimosso dall'area di lavoro" });
  },

  agentToRemove: null,
  askRemoveAgent: (id) => set({ agentToRemove: id }),
  cancelRemoveAgent: () => set({ agentToRemove: null }),

  selectAgent: (id) => set({ selectedAgentId: id, cameraFollow: id !== null }),
  setCameraFollow: (v) => set({ cameraFollow: v }),
  requestHomeView: () => set((s) => ({ homeViewTick: s.homeViewTick + 1, cameraFollow: false })),

  setRole: (id, role) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, role } : a)) })),

  setInstructions: (id, instructions) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, instructions } : a)) })),

  setMeta: (id, meta) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, meta } : a)) })),

  setRepo: (id, repo) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, repo: repo.trim() } : a)) })),

  setSquad: (id, squad) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? { ...a, squad: squad.slice(0, 40) } : a)) })),

  applyTemplate: (id, t) =>
    set((s) => ({ agents: s.agents.map((a) => (a.id === id ? applyTemplate(a, t) : a)) })),

  agentPresets: [],
  saveAgentPreset: (agentId, name) => {
    const agent = get().agents.find((a) => a.id === agentId);
    if (!agent) return;
    const preset = templateFromAgent(agent, name);
    set((s) => ({ agentPresets: addPreset(s.agentPresets, preset) }));
  },
  removeAgentPreset: (id) =>
    set((s) => ({ agentPresets: removePreset(s.agentPresets, id) })),

  moveAgent: (id, target) =>
    set((s) => ({
      agents: s.agents.map((a) =>
        // mai una meta dentro un muro (25/11: un clic sul muro lasciava l'agente lì dentro)
        a.id === id ? { ...a, target: freeFromWalls(clampToRoom(target)) } : a,
      ),
    })),

  placeAgent: (id, position) =>
    set((s) => ({
      agents: s.agents.map((a) => (a.id === id && !a.target ? { ...a, position } : a)),
    })),

  arriveAgent: (id) =>
    set((s) => ({
      agents: s.agents.map((a) =>
        a.id === id && a.target ? { ...a, position: a.target, target: null } : a,
      ),
    })),

  sendToZone: (id, zoneId) => {
    const zone = house().zoneById[zoneId];
    const a = get().agents.find((x) => x.id === id);
    if (!zone || !a) return;
    get().moveAgent(id, zone.position);
    get().log({ agentId: id, agentName: a.name, color: a.color, level: "INFO", message: `In viaggio verso ${zone.label} · ${zone.sublabel}` });
  },

  setStatus: (id, status) => {
    const a = get().agents.find((x) => x.id === id);
    set((s) => ({
      agents: s.agents.map((x) => {
        if (x.id !== id) return x;
        const energy = status === "idle" ? Math.min(100, x.energy + 15) : x.energy;
        // "Inattivo" vuol dire senza task (come dice il log): il task corrente si toglie,
        // la coda resta e il prossimo task partirà come al solito.
        const task = status === "idle" ? null : x.task;
        return { ...x, status, task, energy, mood: moodFor(status, energy, x.hunger, x.mood) };
      }),
    }));
    if (a) {
      const msg: Record<AgentStatus, string> = {
        idle: "Ora inattivo · nessun task",
        working: "Lavoro ripreso",
        review: "In attesa di revisione",
        blocked: "Bloccato · richiede attenzione",
        done: "Task segnato come completato",
        awaiting_approval: "In attesa di approvazione",
      };
      get().log({ agentId: id, agentName: a.name, color: a.color, level: STATUS_LEVEL[status], message: msg[status] });
    }
    // When explicitly marked done, clear the task after a short visual pause.
    // Guard on the agent STILL being "done": if it was reassigned within the
    // window the timeout must not wipe the fresh task.
    if (status === "done") {
      setTimeout(() => {
        const agent = get().agents.find((x) => x.id === id);
        if (agent?.status === "done" && agent.task) get().clearTask(id, "finished");
      }, 1500);
    }
  },

  assignTask: (id, title, branch) => {
    const a = get().agents.find((x) => x.id === id);
    if (!a) return;
    // Chi sta assegnando (e quindi completerà) il task, da questa vista. Viaggia col
    // task nello snapshot del mondo → ogni utente vede *chi* l'ha avviato/completato.
    const assignedBy = selfActor(get());
    const rec: TaskRecord = {
      id: uid("task"),
      agentId: id,
      agentName: a.name,
      color: a.color,
      title,
      branch: branch || "main",
      status: "working",
      progress: 0,
      assignedBy,
      createdAt: Date.now(),
    };
    set((s) => ({
      agents: s.agents.map((x) => {
        if (x.id !== id) return x;
        // a fresh task feeds the agent (a need à la The Sims): keep them busy to keep them fed
        const hunger = Math.max(0, x.hunger - 45);
        return {
          ...x,
          status: "working",
          task: { title, branch: branch || "main", progress: 0, assignedBy },
          hunger,
          mood: moodFor("working", x.energy, hunger, x.mood),
        };
      }),
      tasks: [...s.tasks, rec].slice(-100),
    }));
    get().log({ agentId: id, agentName: a.name, color: a.color, level: "INFO", message: `Task avviato: ${title}` });
  },

  updateProgress: (id, progress) => {
    const p = clamp(Math.round(progress), 0, 100);
    const a = get().agents.find((x) => x.id === id);
    if (!a || !a.task) return;
    const willComplete = p >= 100 && a.task.progress < 100;
    // Drain 1 energy point for every 7% of progress — long tasks tire the agent.
    const energyDrain = Math.max(0, Math.floor((p - a.task.progress) / 7));
    set((s) => ({
      agents: s.agents.map((x) => {
        if (x.id !== id || !x.task) return x;
        const newEnergy = Math.max(0, x.energy - energyDrain);
        const newStatus = p >= 100 ? "done" as const : x.status;
        const newMood = moodFor(newStatus, newEnergy, x.hunger, x.mood);
        const completed = p >= 100 && x.task.progress < 100;
        const xp = completed ? x.xp + XP_PER_TASK : x.xp;
        return { ...x, task: { ...x.task, progress: p }, status: newStatus, energy: newEnergy, mood: newMood, xp };
      }),
      tasks: patchLatestTask(s.tasks, id, { progress: p, ...(p >= 100 ? { status: "done" as const } : {}) }),
    }));
    if (willComplete) {
      const by = a.task.assignedBy ? ` · assegnato da ${a.task.assignedBy}` : "";
      get().log({ agentId: id, agentName: a.name, color: a.color, level: "SUCCESS", message: `Task completato: ${a.task.title}${by}` });
      setTimeout(() => {
        const agent = get().agents.find((x) => x.id === id);
        if (agent?.status === "done" && agent.task) get().clearTask(id, "finished");
      }, 1500);
    }
  },

  clearTask: (id, reason) => {
    const a = get().agents.find((x) => x.id === id);
    set((s) => ({
      agents: s.agents.map((x) => {
        if (x.id !== id) return x;
        const energy = Math.min(100, x.energy + 15);
        return { ...x, task: null, status: "idle", energy, mood: moodFor("idle", energy, x.hunger, x.mood) };
      }),
    }));
    const message = CLEAR_LOG[reason];
    if (a && message) get().log({ agentId: id, agentName: a.name, color: a.color, level: "IDLE", message });
  },

  growHunger: (amount) =>
    set((s) => ({
      agents: s.agents.map((x) => {
        const hunger = clamp(x.hunger + amount, 0, 100);
        return { ...x, hunger, mood: moodFor(x.status, x.energy, hunger, x.mood) };
      }),
    })),

  feedAgent: (id, amount) =>
    set((s) => ({
      agents: s.agents.map((x) => {
        if (x.id !== id) return x;
        const hunger = clamp(x.hunger - amount, 0, 100);
        return { ...x, hunger, mood: moodFor(x.status, x.energy, hunger, x.mood) };
      }),
    })),

  renameAgent: (id, name) =>
    set((s) => ({
      agents: s.agents.map((a) => (a.id === id ? { ...a, name: name || a.name } : a)),
    })),

  enqueueTask: (id, task) =>
    set((s) => ({
      agents: s.agents.map((a) =>
        a.id === id ? { ...a, taskQueue: enqueueOrdered(a.taskQueue ?? [], task) } : a,
      ),
    })),

  shiftQueue: (id) =>
    set((s) => ({
      agents: s.agents.map((a) =>
        a.id === id ? { ...a, taskQueue: (a.taskQueue ?? []).slice(1) } : a,
      ),
    })),

  removeFromQueue: (id, index) =>
    set((s) => ({
      agents: s.agents.map((a) =>
        a.id === id
          ? { ...a, taskQueue: (a.taskQueue ?? []).filter((_, i) => i !== index) }
          : a,
      ),
    })),

  setPendingFiles: (id, files) =>
    set((s) => ({
      agents: s.agents.map((a) => (a.id === id ? { ...a, pendingFiles: files } : a)),
    })),

  clearPendingFiles: (id) =>
    set((s) => ({
      agents: s.agents.map((a) => (a.id === id ? { ...a, pendingFiles: undefined, pendingMerge: undefined, pendingWorkflow: undefined, mainGate: undefined } : a)),
    })),

  setPendingWork: (id, work) =>
    set((s) => ({
      agents: s.agents.map((a) => (a.id === id
        ? { ...a, status: "awaiting_approval" as const, pendingFiles: work.pendingFiles, pendingMerge: work.pendingMerge, pendingWorkflow: work.pendingWorkflow, mainGate: work.mainGate }
        : a)),
    })),

  pushRelay: (r) => set((s) => ({ pendingRelays: [...s.pendingRelays, r] })),
  shiftRelay: () => set((s) => ({ pendingRelays: s.pendingRelays.slice(1) })),

  pushWake: (w) => set((s) => ({ pendingWakes: [...s.pendingWakes, w] })),
  shiftWake: () => set((s) => ({ pendingWakes: s.pendingWakes.slice(1) })),
  setWebhookAutoAssign: (v) => set({ webhookAutoAssign: v }),
  setMetaProactive: (v) => set({ metaProactive: v }),
  setDesktopNotifications: (v) => set({ desktopNotifications: v }),
  addHandoff: (fromId, toId) =>
    set((s) => ({
      handoffs: [
        ...s.handoffs.filter((h) => Date.now() - h.ts < 6000),
        { id: uid("ho"), fromId, toId, ts: Date.now() },
      ].slice(-8),
    })),
  bumpAffinity: (a, b, delta = 1) => set((s) => ({ affinity: bumpAffinityMap(s.affinity, a, b, delta) })),
  addGoal: (agentId, title, milestone) =>
    set((s) => ({
      goals: [
        ...s.goals,
        {
          id: uid("goal"),
          agentId,
          title: title.trim(),
          milestone: Math.max(1, Math.round(milestone)),
          completed: 0,
          createdAt: Date.now(),
          done: false,
        },
      ],
    })),
  advanceAgentGoal: (agentId, by = 1) => set((s) => ({ goals: advanceGoalList(s.goals, agentId, by) })),
  removeGoal: (id) => set((s) => ({ goals: s.goals.filter((g) => g.id !== id) })),
  earnCoins: (agentId, amount) => set((s) => ({ wallets: earnCoinsMap(s.wallets, agentId, amount) })),
  addChain: (rule) => set((s) => ({ chains: [...s.chains, { ...rule, id: uid("chain") }] })),
  updateChain: (id, patch) =>
    set((s) => ({ chains: s.chains.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
  removeChain: (id) => set((s) => ({ chains: s.chains.filter((c) => c.id !== id) })),
  toggleChain: (id) =>
    set((s) => ({ chains: s.chains.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)) })),
  addPlaybook: (input) => {
    const clean = sanitizePlaybookInput(input);
    if (!clean) return;
    set((s) => ({ playbooks: [...s.playbooks, { ...clean, id: uid("pb") }].slice(-20) }));
  },
  removePlaybook: (id) => set((s) => ({ playbooks: s.playbooks.filter((p) => p.id !== id) })),
  startPlaybook: (playbookId) => {
    const pb = get().playbooks.find((p) => p.id === playbookId);
    if (!pb) return null;
    const run = startRun(pb, uid("run"), Date.now());
    set((s) => ({ playbookRuns: [...s.playbookRuns, run] }));
    return run;
  },
  advancePlaybookRun: (runId, contributor) =>
    set((s) => ({
      playbookRuns: s.playbookRuns.map((r) =>
        r.id === runId ? advanceRun(contributor ? addContributor(r, contributor) : r) : r,
      ),
    })),
  removePlaybookRun: (runId) =>
    set((s) => ({ playbookRuns: s.playbookRuns.filter((r) => r.id !== runId) })),

  clearEvents: () => set({ events: [] }),
  clearTasks: () => set({ tasks: [] }),

  setEnvironment: (env) => {
    set({ environment: env });
    get().log({ agentId: null, agentName: "sistema", color: null, level: "INFO", message: `Ambiente cambiato → ${env}` });
  },

  resetWorld: () =>
    set({
      agents: SEED_AGENTS.map((a) => ({ ...a })),
      events: [],
      selectedAgentId: null,
      environment: "staging",
    }),

  adoptWorld: (remote) =>
    set((s) => {
      const agents = reconcileAgents(s.agents, remote);
      return agents === s.agents ? {} : { agents };
    }),

  noteWorldVersion: (version) =>
    set((s) => (version > s.serverWorldVersion ? { serverWorldVersion: version } : {})),

  setActivity: (a) => set({ activity: a }),
  setBottomTab: (t) => set(t === "chat" ? { bottomTab: t, bottomOpen: true, chatUnread: 0 } : { bottomTab: t, bottomOpen: true }),
  setCommandOpen: (open) => set({ commandOpen: open }),
  setSettingsOpen: (open, section) => set(section ? { settingsOpen: open, settingsSection: section } : { settingsOpen: open }),
  setSettingsSection: (section) => set({ settingsSection: section }),
  setGardenOpen: (open) => set({ gardenOpen: open }),
  openRepoFile: (path) => set({ openedFilePath: path }),
  closeRepoFile: () => set({ openedFilePath: null }),
  setRepoBranch: (branch) => set((s) => (s.repoBranch === branch ? s : { repoBranch: branch })),
  setTourOpen: (open) => set({ tourOpen: open }),
  toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
  setRoomTheme: (id) => set({ roomTheme: id }),
  setOfficeLayout: (id) => set({ officeLayout: id }),
  setRoomEditMode: (on) => set({ roomEditMode: on }),
  setFurniturePlacement: (id, placement) =>
    set((s) => ({ furniturePlacements: { ...s.furniturePlacements, [id]: placement } })),
  resetFurniture: (id) =>
    set((s) => {
      if (!id) return { furniturePlacements: {} };
      if (!(id in s.furniturePlacements)) return s;
      const next = { ...s.furniturePlacements };
      delete next[id];
      return { furniturePlacements: next };
    }),
  setLeftOpen: (open) => set({ leftOpen: open }),
  setRightOpen: (open) => set({ rightOpen: open }),
  toggleLeft: () => set((s) => ({ leftOpen: !s.leftOpen })),
  toggleRight: () => set((s) => ({ rightOpen: !s.rightOpen })),
  toggleBottom: () => set((s) => ({ bottomOpen: !s.bottomOpen })),
  toggleFocus: () =>
    set((s) => {
      const anyOpen = s.leftOpen || s.rightOpen || s.bottomOpen;
      return { leftOpen: !anyOpen, rightOpen: !anyOpen, bottomOpen: !anyOpen };
    }),
  setLeftWidth: (w) => set({ leftWidth: clamp(w, 200, 520) }),
  setRightWidth: (w) => set({ rightWidth: clamp(w, 220, 560) }),
  setBottomHeight: (h) => set({ bottomHeight: clamp(h, 140, 560) }),

  setBackendOnline: (online) => set(online ? { backendOnline: true } : { backendOnline: false, observers: 1, people: [], cursors: {}, remoteSelections: {}, worldDriver: null, remoteSim: {} }),
  setStreamAuthRequired: (required) => set({ streamAuthRequired: required }),
  setWorldDriver: (d) => set({ worldDriver: d }),
  applyCursor: (c) => set((s) => ({ cursors: { ...s.cursors, [c.id]: { ...c, ts: Date.now() } } })),
  pruneCursors: () => {
    const s = get();
    const next = prunePureCursors(s.cursors, Date.now());
    if (next !== s.cursors) set({ cursors: next });
  },
  applySelection: (sel) => set((s) => ({ remoteSelections: { ...s.remoteSelections, [sel.id]: { ...sel, ts: Date.now() } } })),
  pruneSelections: () => {
    const s = get();
    const next = prunePureSelections(s.remoteSelections, Date.now());
    if (next !== s.remoteSelections) set({ remoteSelections: next });
  },
  // timbro con l'ora locale (non il `ts` del server): la staleness usa il clock del
  // ricevente, come per i cursori, così clock disallineati non scadono male.
  applyWorldSim: (agents) => {
    set({ remoteSim: ingestSim(agents, Date.now()) });
    // Adozione dei bisogni (opzione B3, 3° mattone): il follower committa energy/hunger
    // dal driver e ricalcola l'umore, così barra energia/piattino/badge combaciano con
    // la vista che guida. Il simulatore NON adotta (simula per sé); da solo o senza
    // driver eletto → simulatore → nessun commit, comportamento identico a prima.
    const st = get();
    if (iAmSimulator(st.worldDriver, st.selfViewerId)) return;
    const needs = new Map(agents.map((a) => [a.id, a] as const));
    let changed = false;
    const next = st.agents.map((x) => {
      const n = needs.get(x.id);
      if (!n) return x;
      // adotta solo un valore spinto (il driver può omettere i bisogni): altrimenti conserva
      const energy = typeof n.energy === "number" ? n.energy : x.energy;
      const hunger = typeof n.hunger === "number" ? n.hunger : x.hunger;
      if (energy === x.energy && hunger === x.hunger) return x;
      changed = true;
      return { ...x, energy, hunger, mood: moodFor(x.status, energy, hunger, x.mood) };
    });
    if (changed) set({ agents: next });
  },
  pruneSim: () => {
    const s = get();
    const next = prunePureSim(s.remoteSim, Date.now());
    if (next !== s.remoteSim) set({ remoteSim: next });
  },
  setSelfViewerId: (id) => set((s) => (s.selfViewerId === id ? s : { selfViewerId: id })),
  seedLivePositions: () =>
    set((s) => {
      let changed = false;
      const next = s.agents.map((a) => {
        const live = liveAgentPositions.get(a.id);
        // niente posizione live seguita (mai stati follower di quell'agente) → lascia
        if (!live) return a;
        if (a.position[0] === live[0] && a.position[1] === live[1]) return a;
        changed = true;
        // solo la posizione: il `path` in Agent3D si ricalcola da qui verso il target
        // esistente (percorso fresco dal punto a schermo), quindi nessuno scatto.
        return { ...a, position: [live[0], live[1]] as Vec2 };
      });
      return changed ? { agents: next } : s;
    }),
  setChatMessages: (messages) => set({ chatMessages: messages.slice(-200) }),
  pushChatMessage: (message) =>
    set((s) =>
      s.chatMessages.some((m) => m.id === message.id)
        ? s
        : { chatMessages: [...s.chatMessages, message].slice(-200) },
    ),
  setChatName: (name) => set({ chatName: name.slice(0, 40) }),
  setAccountName: (name) => set({ accountName: name.slice(0, 40) }),
  setViewer: (role, enforced) => set({ viewerRole: role, roleEnforced: enforced }),
  markChatRead: () => set((s) => (s.chatUnread === 0 ? s : { chatUnread: 0 })),
  setRuntimeReady: (ready) => set({ runtimeReady: ready }),
  setRuntimeModel: (model) => set({ runtimeModel: model }),
  setToolsReady: (ready) => set({ toolsReady: ready }),
  setEnvBranches: (branches) => set({ envBranches: branches }),
  setGithubAccount: (account) => set({ githubAccount: account }),
  setRuntimeBranch: (branch) => set({ runtimeBranch: branch }),
  setSimMode: (on) => set({ simMode: on }),
  setSimLabel: (label) => set({ simLabel: label }),
  setSimIssues: (issues) => set({ simIssues: issues }),

  pushToast: (level, message) => {
    const id = uid("toast");
    set((s) => ({ toasts: [...s.toasts, { id, level, message }].slice(-4) }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 7000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  applyRemote: (e) => {
    // Presence: a count-only event (no agent state). Handle it and stop, so it
    // never touches agents/tasks/events or spawns a phantom "presence" agent.
    // Motore AI: stato per la barra in basso, nessun agente coinvolto.
    if (e.engine) {
      set({ engine: e.engine });
      return;
    }
    if (e.presence != null) {
      set({ observers: Math.max(0, Math.floor(e.presence)), people: sanitizePeople(e.people) });
      return;
    }
    // Risultato completo del task: va nell'Inspector, non nel Log eventi (lì c'è già la
    // riga tagliata). Un avviso dice dove trovarlo.
    if (e.result) {
      const res = { title: e.result.title, summary: e.result.summary, ts: Date.now() };
      set((s) => ({ results: { ...s.results, [e.agentId]: res } }));
      const name = e.agentName ?? get().agents.find((a) => a.id === e.agentId)?.name ?? e.agentId;
      get().pushToast("SUCCESS", `📄 Risultato di ${name} pronto: lo trovi nell'Inspector`);
      return;
    }
    // World: the authoritative snapshot broadcast live after another view saved.
    // Adopt it (server is the truth) and remember its version as our CAS base, so
    // our next push is fresh instead of conflicting. Not an agent-log event.
    if (e.world) {
      get().adoptWorld(e.world.agents as RemoteWorldAgent[]);
      get().noteWorldVersion(e.world.version);
      return;
    }
    // Cursor: a live presence pointer from another view. Upsert and stop — it's
    // ephemeral and never touches agents/tasks/events.
    if (e.cursor) {
      get().applyCursor(e.cursor);
      return;
    }
    // Selection: which agent another view is focused on. Upsert and stop.
    if (e.selection) {
      get().applySelection(e.selection);
      return;
    }
    // Driver: who holds the authoritative driver lease (opzione B3). Not an event.
    if (e.driver) {
      get().setWorldDriver(e.driver.holderId ? e.driver : null);
      return;
    }
    // Worldsim: the driver's live agent positions (opzione B3). Adopt read-only and
    // stop — ephemeral, never touches agents/tasks/events (followers render from it).
    if (e.worldsim) {
      get().applyWorldSim(e.worldsim.agents);
      return;
    }
    // Chat: a workspace message. Append (deduped) and stop — not an agent event.
    if (e.chat) {
      const st = get();
      const already = st.chatMessages.some((m) => m.id === e.chat!.id);
      st.pushChatMessage(e.chat);
      const chatActive = st.bottomTab === "chat" && st.bottomOpen;
      if (!already && countsAsUnread(e.chat.author, st.chatName, chatActive)) {
        set({ chatUnread: st.chatUnread + 1 });
      }
      return;
    }
    // Stanze iconiche: fase dell'agente ed esito dei test. Non sono passi da mostrare nel
    // Log eventi; una fase per un agente che non c'è si ignora.
    if (e.activity || e.ci) {
      const now = Date.now();
      set((s) => ({
        agentActivity: e.activity && s.agents.some((a) => a.id === e.agentId)
          ? { ...s.agentActivity, [e.agentId]: { kind: e.activity, at: now } }
          : s.agentActivity,
        labResult: e.ci ? { result: e.ci, at: now } : s.labResult,
      }));
      return;
    }
    const written = e.message ? writtenFileName(e.message) : null;
    if (written) set((s) => ({ lastWrite: { ...s.lastWrite, [e.agentId]: written } }));
    set((s) => {
      const agent = s.agents.find((a) => a.id === e.agentId);
      const agents =
        agent && (e.status || e.progress != null || e.pendingFiles || e.pendingMerge || e.pendingWorkflow || e.plan != null || e.branch || e.taskTitle)
          ? s.agents.map((a) => {
              if (a.id !== e.agentId) return a;
              const progress = e.progress != null ? clamp(Math.round(e.progress), 0, 100) : undefined;
              // Task partito dal server (coda): il titolo vero, non il primo messaggio.
              const base = e.taskTitle && a.task?.title !== e.taskTitle ? { title: e.taskTitle, branch: "", progress: 0 } : a.task;
              const task =
                progress != null
                  ? base
                    ? { ...base, progress }
                    : { title: e.message ?? "Runtime task", branch: "", progress }
                  : base;
              const withBranch = e.branch && task ? { ...task, branch: e.branch } : task;
              const taskWithPlan = e.plan != null && withBranch ? { ...withBranch, plan: e.plan } : withBranch;
              const leaving = !!e.status && e.status !== "awaiting_approval";
              const pendingFiles = e.pendingFiles ?? (leaving ? undefined : a.pendingFiles);
              const pendingMerge = e.pendingMerge ?? (leaving || e.pendingFiles ? undefined : a.pendingMerge);
              const pendingWorkflow = e.pendingWorkflow ?? (leaving || e.pendingFiles ? undefined : a.pendingWorkflow);
              const mainGate = e.mainGate ?? (leaving || e.pendingFiles ? undefined : a.mainGate);
              const newStatus = e.status ?? a.status;
              const energyDrain = progress != null ? Math.max(0, Math.floor((progress - (a.task?.progress ?? 0)) / 7)) : 0;
              const energy = e.status === "idle"
                ? Math.min(100, a.energy + 15)
                : Math.max(0, a.energy - energyDrain);
              const xp = newStatus === "done" && a.status !== "done" ? a.xp + XP_PER_TASK : a.xp;
              return { ...a, status: newStatus, task: taskWithPlan, pendingFiles, pendingMerge, pendingWorkflow, mainGate, energy, mood: moodFor(newStatus, energy, a.hunger, a.mood), xp };
            })
          : s.agents;

      const events = e.message
        ? [
            ...s.events,
            {
              id: uid("evt"),
              ts: Date.now(),
              agentId: e.agentId,
              agentName: e.agentName ?? agent?.name ?? "runtime",
              color: agent?.color ?? null,
              level: e.level ?? "INFO",
              message: e.message,
              ...(e.detail ? { detail: e.detail } : {}),
            },
          ].slice(-300)
        : s.events;

      let tasks = s.tasks;
      if (agent) {
        const tp: Partial<TaskRecord> = {};
        if (e.status) tp.status = e.status;
        if (e.progress != null) tp.progress = clamp(Math.round(e.progress), 0, 100);
        if (e.tokens != null) tp.tokens = e.tokens;
        if (e.branch) tp.branch = e.branch;
        const url = e.message?.match(/https?:\/\/\S+/)?.[0];
        if (url) tp.url = url;
        if (Object.keys(tp).length > 0) tasks = patchLatestTask(s.tasks, e.agentId, tp);
      }

      const tokensUsed = s.tokensUsed + (e.tokens ?? 0);

      return { agents, events, tasks, tokensUsed };
    });

    // Agent-to-agent relay: queue this for RelayBridge to process
    if (e.relayTo) {
      get().pushRelay({ ...e.relayTo, fromName: e.agentName ?? "?", fromId: e.agentId });
    }

    // Incoming webhook wake: queue this for WakeBridge to assign to a free agent
    if (e.wake) {
      get().pushWake(e.wake);
    }

    // Auto-clear task when runtime finishes without producing changes (status "idle"):
    // the agent didn't write anything useful so there's nothing to review — reset immediately.
    if (e.status === "idle") {
      setTimeout(() => {
        const agent = get().agents.find((x) => x.id === e.agentId);
        if (agent?.task && agent.status === "idle") get().clearTask(e.agentId, "finished");
      }, 900);
    }

    // surface notable outcomes as toasts
    if (e.message) {
      if (e.level === "ERROR") get().pushToast("ERROR", e.message);
      else if (e.level === "SUCCESS" && /\bPR\b|pull request|notion|https?:\/\//i.test(e.message))
        get().pushToast("SUCCESS", e.message);
    }
    // notify when an agent reaches a terminal state
    if (e.status === "done" || e.status === "review") {
      const name = e.agentName ?? e.agentId;
      // Attribuzione: se il task porta il nome di chi l'ha assegnato, mostralo — così si
      // vede *quale utente* ha completato il lavoro, non solo *quale agente*.
      const by = get().agents.find((x) => x.id === e.agentId)?.task?.assignedBy;
      const suffix = by ? ` (${by})` : "";
      get().pushToast("SUCCESS", e.status === "done" ? `✓ ${name} ha completato il task${suffix}` : `⏳ ${name} — task in revisione${suffix}`);
    } else if (e.status === "blocked") {
      const name = e.agentName ?? e.agentId;
      get().pushToast("ERROR", `⚠ ${name} bloccato`);
    }
  },
    }),
    {
      name: "sams.store",
      // v2 (20/11/2026): tolti i vincoli cablati sul ruolo nel server; agli agenti
      // con quei ruoli e senza istruzioni si copiano una volta le regole equivalenti.
      // v3 (23/11/2026): azzerati gli XP inventati dei sei agenti di partenza (collaudo 21/11).
      version: 3,
      migrate: (persisted, version) => {
        const st = persisted as { agents?: Agent[] } | null;
        if (version < 2 && st && Array.isArray(st.agents)) st.agents = migrateLegacyRoleRules(st.agents);
        if (version < 3 && st && Array.isArray(st.agents)) st.agents = dropFakeSeedXp(st.agents).agents;
        return st as never;
      },
      storage: createJSONStorage(() => localStorage),
      // Persist only durable slices — never transient UI/runtime flags.
      partialize: (s) => ({
        agents: s.agents,
        events: s.events,
        tasks: s.tasks,
        environment: s.environment,
        selectedAgentId: s.selectedAgentId,
        tokensUsed: s.tokensUsed,
        webhookAutoAssign: s.webhookAutoAssign,
        metaProactive: s.metaProactive,
        desktopNotifications: s.desktopNotifications,
        affinity: s.affinity,
        goals: s.goals,
        wallets: s.wallets,
        chains: s.chains,
        playbooks: s.playbooks,
        playbookRuns: s.playbookRuns,
        agentPresets: s.agentPresets,
        results: s.results,
        theme: s.theme,
        roomTheme: s.roomTheme,
        officeLayout: s.officeLayout,
        furniturePlacements: s.furniturePlacements,
        chatName: s.chatName,
        activity: s.activity,
        bottomTab: s.bottomTab,
        leftOpen: s.leftOpen,
        rightOpen: s.rightOpen,
        bottomOpen: s.bottomOpen,
        leftWidth: s.leftWidth,
        rightWidth: s.rightWidth,
        bottomHeight: s.bottomHeight,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) {
          // back-fill affinity + goals added after initial persist (migration)
          if (!state.affinity) state.affinity = {};
          if (!state.goals) state.goals = [];
          if (!state.wallets) state.wallets = {};
          if (!state.chains) state.chains = [];
          if (!state.playbooks) state.playbooks = [];
          if (!state.playbookRuns) state.playbookRuns = [];
          if (!state.agentPresets) state.agentPresets = [];
          if (!state.furniturePlacements) state.furniturePlacements = {};
          if (!state.roomTheme) state.roomTheme = DEFAULT_ROOM_THEME;
          if (!state.officeLayout) state.officeLayout = DEFAULT_OFFICE_ARRANGEMENT;
          // «Estensioni» tolta dalla sidebar (25/11): chi l'aveva aperta torna su Esplora risorse
          if ((state.activity as string) === "extensions") state.activity = "explorer";
          for (const a of state.agents) {
            // don't resume stale walk targets after a reload
            a.target = null;
            // back-fill fields added after initial persist (migration)
            if (a.instructions === undefined) a.instructions = "";
            if (a.taskQueue === undefined) a.taskQueue = [];
            if (typeof a.energy !== "number") a.energy = 100;
            if (typeof a.hunger !== "number") a.hunger = 0;
            if (typeof a.xp !== "number") a.xp = 0;
            // ruoli vecchi (Backend, QA, Reviewer…) → ruolo attuale equivalente
            if (typeof a.role === "string") a.role = canonicalRole(a.role);
            // pending files are transient — never restore across reloads
            a.pendingFiles = undefined;
            a.pendingMerge = undefined;
            a.mainGate = undefined;
            a.pendingWorkflow = undefined;
            // if agent was awaiting_approval before reload, reset to idle (se è in sala
            // d'attesa sul server, /api/world lo riporta in attesa e l'Inspector ricarica cosa aspetta)
            if (a.status === "awaiting_approval") a.status = "idle";
            // A persisted "working" status is always stale after a reload: no
            // local runtime loop survives the page refresh to drive it. Reset it
            // to idle (a genuine in-flight task re-syncs from the backend SSE).
            // This also clears legacy seed agents that were "working" forever.
            if (a.status === "working") {
              a.status = "idle";
              a.task = null;
            }
          }
        }
      },
    },
  ),
);

// Stable selector helpers ----------------------------------------------------

export const useSelectedAgent = (): Agent | null => {
  const id = useStore((s) => s.selectedAgentId);
  return useStore((s) => s.agents.find((a) => a.id === id) ?? null);
};

