// ---------------------------------------------------------------------------
// SAMS — domain model
// ---------------------------------------------------------------------------

/** The six "Sims-like" agent colors. The key doubles as a stable palette id. */
export type AgentColor =
  | "blue"
  | "green"
  | "orange"
  | "purple"
  | "red"
  | "yellow";

export const AGENT_COLORS: AgentColor[] = [
  "blue",
  "green",
  "orange",
  "purple",
  "red",
  "yellow",
];

/** Hex values mirror tailwind.config `agent.*`. Kept here for the 3D scene. */
export const AGENT_HEX: Record<AgentColor, string> = {
  blue: "#3b82f6",
  green: "#22c55e",
  orange: "#f97316",
  purple: "#a855f7",
  red: "#ef4444",
  yellow: "#eab308",
};

export type AgentStatus =
  | "idle"
  | "working"
  | "review"
  | "blocked"
  | "done"
  | "awaiting_approval";

/** Emotional state of an agent — changes based on task outcomes and energy level. */
export type AgentMood = "happy" | "focused" | "tired" | "hungry" | "proud" | "frustrated";

/** A file the agent wants to commit, staged for user approval. */
export interface PendingFile {
  path: string;
  content: string;
  message: string;
  /** il file va eliminato (gh_delete_files, 28/11): content resta vuoto */
  delete?: boolean;
}

export type LogLevel = "INFO" | "SUCCESS" | "WARN" | "ERROR" | "IDLE";

/** Transient on-screen notification. */
export interface Toast {
  id: string;
  level: LogLevel;
  message: string;
}

export type EnvironmentName = "dev" | "staging" | "prod";

/** A point on the floor plane, in world units (x = east/west, z = north/south). */
export type Vec2 = [number, number];

export interface Task {
  title: string;
  branch: string;
  /** 0..100 */
  progress: number;
  /** step-by-step plan broadcast by announce_plan before the agent starts */
  plan?: string[];
  /** nome dell'utente che ha assegnato il task (attribuzione multi-utente). Viaggia
   *  nello snapshot del mondo così ogni vista sa *chi* lo ha avviato e completato. */
  assignedBy?: string;
}

/** A historical record of an assigned task (for the Tasks panel). */
export interface TaskRecord {
  id: string;
  agentId: string;
  agentName: string;
  color: AgentColor | null;
  title: string;
  branch: string;
  status: AgentStatus;
  /** 0..100 */
  progress: number;
  /** nome dell'utente che ha assegnato (e quindi completato) il task. */
  assignedBy?: string;
  /** a result link (PR or Notion), if any */
  url?: string;
  /** Gemini tokens used by this task, if reported by the runtime */
  tokens?: number;
  createdAt: number;
}

/** A task waiting in the agent's queue to be started when the agent is free. */
export interface QueuedTask {
  title: string;
  branch: string;
  /** Override del repository per *questo* task (owner/repo). Vuoto = usa la
   * risoluzione per-agente. Vedi `resolveTaskRepo` in lib/metaAgent. */
  repo?: string;
  /** Task urgente: salta la coda inserendosi davanti a quelli normali (FIFO tra
   * gli urgenti). Vedi `enqueueOrdered` in lib/orchestration. */
  urgent?: boolean;
  /** Ambiente scelto quando il task è stato accodato: parte lì anche se intanto l'ambiente cambia. */
  environment?: EnvironmentName;
}

export interface Agent {
  id: string;
  name: string;
  color: AgentColor;
  /** Free-text flavor — which model / role this agent represents. */
  model: string;
  role: string;
  /** Standing instructions injected into the system prompt on every task. */
  instructions: string;
  /** Preimpostato da cui sono partite le istruzioni (per "torna alle regole del
   * preimpostato"). Facoltativo: un agente può nascere vuoto. */
  presetId?: string;
  status: AgentStatus;
  /** Committed floor position. */
  position: Vec2;
  /** Where the agent is walking to, if anywhere. */
  target: Vec2 | null;
  task: Task | null;
  /** Tasks waiting to start once this agent finishes its current task. */
  taskQueue: QueuedTask[];
  /** Files staged by the runtime, waiting for the user to approve before committing. */
  pendingFiles?: PendingFile[];
  /** Merge di una PR chiesto dall'agente: lo esegue il server solo dopo la conferma. */
  pendingMerge?: PendingMerge;
  /** workflow GitHub da avviare quando una persona approva (approvazione obbligatoria) */
  pendingWorkflow?: PendingWorkflow;
  /** In sala d'attesa: push o merge sul branch principale da confermare (l'agente è bloccato). */
  mainGate?: boolean;
  /** 0..100. Decreases during long tasks, recovers while idle. */
  energy: number;
  /** 0..100 hunger (0 = sazio, 100 = affamato). Grows over time; assigning a
   * task "feeds" the agent — keeping them fed means keeping them busy. */
  hunger: number;
  /** Emotional state — changes based on task outcomes, energy and hunger. */
  mood: AgentMood;
  /** Cumulative experience points; each completed task grants XP_PER_TASK.
   * Drives the agent's level/rank (see lib/skill.ts). */
  xp: number;
  /** Meta-agente: i suoi task lavorano sul repository di SAMS stesso (proposte
   * di auto-miglioramento + PR), non sul repo globale configurato. */
  meta?: boolean;
  /** Override del repository target per questo agente (owner/repo). Vuoto =
   * usa il repo globale configurato nel runtime (o SAMS se meta). */
  repo?: string;
  /** Squadra (testo libero, es. "Simulazione"): il relay preferisce i compagni di
   *  squadra del mittente. Vuoto = nessuna squadra. */
  squad?: string;
}

/** Workflow chiesto da un agente con l'approvazione obbligatoria: parte dopo la conferma. */
export interface PendingWorkflow {
  workflow: string;
  ref: string;
}

/** Risultato completo dell'ultimo task di un agente (riassunto finale). */
export interface TaskResult {
  title: string;
  summary: string;
  /** epoch ms */
  ts: number;
}

export interface LogEvent {
  id: string;
  /** epoch ms */
  ts: number;
  agentId: string | null;
  agentName: string;
  color: AgentColor | null;
  level: LogLevel;
  message: string;
  /** testo tecnico dietro a un errore tradotto (mostrato in «Dettagli» richiudibile) */
  detail?: string;
}

/** A short-lived task handoff between two agents, drawn as a 3D arc. */
export interface Handoff {
  id: string;
  fromId: string;
  toId: string;
  /** epoch ms when the handoff fired (drives the animation + expiry) */
  ts: number;
}

/** A fixed point of interest in the office the user can dispatch agents to. */
export interface Zone {
  id: string;
  label: string;
  sublabel: string;
  position: Vec2;
}

// --- Explorer file tree -----------------------------------------------------

export type FileBadge = "M" | "U" | "A" | null;

export interface FileNode {
  id: string;
  name: string;
  kind: "folder" | "file";
  /** git-style status badge shown on the right (M = modified, U = untracked). */
  badge?: FileBadge;
  /** when set, clicking the node selects this agent */
  agentId?: string;
  /** when set, clicking the node opens the workflow runner for this workflow */
  workflowId?: string;
  children?: FileNode[];
}

/** A workflow definition that can be triggered from the Explorer. */
export interface WorkflowDef {
  id: string;
  name: string;
  description: string;
  /** Task title sent to the agent when the workflow is triggered */
  taskTemplate: string;
  /** Preferred agent role (used to pre-select in the runner) */
  defaultRole: string;
  /** Lucide icon name */
  icon: string;
}

// --- UI state ---------------------------------------------------------------

export type ActivityView =
  | "explorer"
  | "search"
  | "scm"
  | "cad";

export type BottomTab = "terminal" | "output" | "eventlog" | "problems" | "tasks" | "history" | "livesim" | "diario" | "replay" | "chat";

/** A workspace chat message (mondo condiviso). */
export interface ChatMessage {
  id: string;
  author: string;
  text: string;
  /** epoch ms */
  ts: number;
}

/** A GitHub issue available to the Live Sim, with optional claim info. */
export interface SimIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  labels: string[];
  /** agentId that has claimed this issue, if any */
  claimedBy?: string;
}

/** Merge di una PR in attesa della conferma di una persona. */
export interface PendingMerge {
  prNumber: number;
  method: "merge" | "squash" | "rebase";
  /** commit di testa approvato: il merge vale solo per questo */
  headSha?: string;
  headRef?: string;
  baseRef?: string;
  title?: string;
}
