// Percorsi di scrittura per agente (collaudo 21/11, punto 3B; design del 29/11/2026).
//
// I permessi per gruppo dicono *se* un agente può scrivere; questi due elenchi dicono
// *dove*. Fuori dai percorsi permessi l'agente chiede prima, con la solita richiesta.
//   - «Solo in questi percorsi» (allow): vuoto = ovunque;
//   - «Mai in questi percorsi» (deny): vince su allow.
// Ogni riga è `cartella/` (tutto dentro, a ogni livello), un percorso con `*` / `**`,
// oppure un percorso esatto. Nel dubbio (riga o file non leggibili) si chiede.

import { safeTreePath } from "./github";
import type { SqlDriver, SqlRunner } from "./sql";

export interface WriteScope {
  allow: string[];
  deny: string[];
  /** i limiti non si sono potuti leggere dal database: ogni scrittura chiede */
  unreadable?: boolean;
}

export const SCOPE_MAX_LINES = 50;
export const SCOPE_MAX_CHARS = 200;

/**
 * Il percorso di un file come lo scrive il commit, o null se è ambiguo. Il commit non
 * tratta "\" come "/" e non toglie gli spazi dentro il percorso: un file così finirebbe
 * altrove da dove sembra, quindi non corrisponde a nessuna riga (e chiede).
 */
function normalizeFile(path: string): string | null {
  const p = path.trim();
  if (!p || p.includes("\\")) return null;
  if (p.split("/").some((seg) => seg !== seg.trim())) return null;
  try {
    return safeTreePath(p) || null;
  } catch {
    return null;
  }
}

type Matcher = { kind: "dir"; dir: string } | { kind: "globDir"; re: RegExp } | { kind: "glob"; re: RegExp } | { kind: "exact"; path: string };

function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 3;
    } else if (glob.startsWith("/**", i) && i + 3 === glob.length) {
      out += "(?:/.*)?";
      i += 3;
    } else if (glob.startsWith("**", i)) {
      out += ".*";
      i += 2;
    } else if (glob[i] === "*") {
      out += "[^/]*";
      i += 1;
    } else {
      out += glob[i]!.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  return new RegExp(`^${out}$`);
}

/** Come leggere una riga, o null se non indica niente di sicuro (vuota, "..", "\"). */
function compile(pattern: string): Matcher | null {
  const raw = pattern.trim();
  if (!raw || raw.includes("\\")) return null;
  let norm: string;
  try {
    norm = safeTreePath(raw);
  } catch {
    return null;
  }
  if (!norm) return null;
  // Prima gli asterischi: "src/*/" vuol dire tutto dentro ogni cartella di src, non una
  // cartella chiamata "*" (revisione di sicurezza 29/11: in «Mai» non bloccava niente).
  if (norm.includes("*")) return { kind: raw.endsWith("/") ? "globDir" : "glob", re: globToRegExp(norm) };
  if (raw.endsWith("/")) return { kind: "dir", dir: norm };
  return { kind: "exact", path: norm };
}

function test(m: Matcher, file: string): boolean {
  if (m.kind === "dir") return file.startsWith(`${m.dir}/`);
  if (m.kind === "glob") return m.re.test(file);
  if (m.kind === "globDir") {
    // dentro una cartella che corrisponde: una delle cartelle che contengono il file
    const segs = file.split("/");
    for (let k = 1; k < segs.length; k++) if (m.re.test(segs.slice(0, k).join("/"))) return true;
    return false;
  }
  return file === m.path;
}

/** Il file corrisponde alla riga. Un file ambiguo o una riga non leggibile: no. */
export function matchesPattern(path: string, pattern: string): boolean {
  const file = normalizeFile(path);
  const m = compile(pattern);
  return file != null && m != null && test(m, file);
}

export function scopeHasLimits(scope?: WriteScope): boolean {
  return Boolean(scope && (scope.unreadable || scope.allow.length > 0 || scope.deny.length > 0));
}

/**
 * I file fuori dai percorsi permessi: quelli che corrispondono a una riga di «Mai» o, se
 * «Solo in» non è vuoto, a nessuna delle sue righe. In dubbio è fuori: un file ambiguo,
 * una riga di «Mai» non leggibile (vale per tutti), limiti non letti dal database.
 */
export function outsideScope(paths: string[], scope: WriteScope | undefined): string[] {
  if (!scopeHasLimits(scope)) return [];
  if (scope!.unreadable) return [...paths];
  const deny = scope!.deny.map(compile);
  const allow = scope!.allow.map(compile);
  return paths.filter((p) => {
    const file = normalizeFile(p);
    if (file == null) return true;
    if (deny.some((m) => m == null || test(m, file))) return true;
    return allow.length > 0 && !allow.some((m) => m != null && test(m, file));
  });
}

type Validated = { ok: true; scope: WriteScope } | { ok: false; error: string };

function cleanList(v: unknown, name: string): string[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return `«${name}» deve essere un elenco di percorsi`;
  const out: string[] = [];
  for (const line of (v as string[]).map((x) => x.trim()).filter(Boolean)) {
    if (line.length > SCOPE_MAX_CHARS) return `«${name}»: una riga supera ${SCOPE_MAX_CHARS} caratteri`;
    if (!compile(line)) return `«${name}»: percorso non valido «${line}» (niente "..", "\\" o righe che indicano solo la radice)`;
    if (!out.includes(line)) out.push(line);
  }
  if (out.length > SCOPE_MAX_LINES) return `«${name}»: al massimo ${SCOPE_MAX_LINES} righe`;
  return out;
}

/** Controlla i due elenchi arrivati dall'interfaccia: righe pulite, oppure l'errore da mostrare. */
export function validateScope(input: { allow?: unknown; deny?: unknown }): Validated {
  const allow = cleanList(input.allow, "Solo in questi percorsi");
  if (typeof allow === "string") return { ok: false, error: allow };
  const deny = cleanList(input.deny, "Mai in questi percorsi");
  if (typeof deny === "string") return { ok: false, error: deny };
  return { ok: true, scope: { allow, deny } };
}

// --- database ----------------------------------------------------------------------

const SQLITE_DDL = `
  CREATE TABLE IF NOT EXISTS agent_write_scope (
    agent_id   TEXT    NOT NULL PRIMARY KEY,
    allow_json TEXT    NOT NULL,
    deny_json  TEXT    NOT NULL,
    updated_by TEXT    NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  );
`;
const MYSQL_DDL = `
  CREATE TABLE IF NOT EXISTS agent_write_scope (
    agent_id   VARCHAR(191) NOT NULL PRIMARY KEY,
    allow_json TEXT         NOT NULL,
    deny_json  TEXT         NOT NULL,
    updated_by VARCHAR(255) NOT NULL DEFAULT '',
    updated_at BIGINT       NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
`;

export async function ensureWriteScopeTable(db: SqlDriver): Promise<void> {
  await db.exec(db.dialect === "mysql" ? MYSQL_DDL : SQLITE_DDL);
}

export interface WriteScopeRow extends WriteScope {
  updatedBy: string;
  /** 0 = mai salvati */
  updatedAt: number;
}

/** Una lista salvata; se la riga è rovinata lancia, così chi legge passa a «si chiede sempre». */
function parseList(json: string): string[] {
  const v: unknown = JSON.parse(json);
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error("percorsi salvati non validi");
  return v as string[];
}

/** I percorsi dell'agente; mai salvati = nessun limite. */
export async function loadWriteScope(db: SqlRunner, agentId: string): Promise<WriteScopeRow> {
  // "by" è una parola riservata in MySQL: l'alias è "who" (come in agent_permissions).
  const r = await db.get<{ allow_json: string; deny_json: string; who: string; at: number }>(
    `SELECT allow_json, deny_json, updated_by AS who, updated_at AS at FROM agent_write_scope WHERE agent_id = ?`,
    [agentId],
  );
  if (!r) return { allow: [], deny: [], updatedBy: "", updatedAt: 0 };
  return { allow: parseList(r.allow_json), deny: parseList(r.deny_json), updatedBy: String(r.who ?? ""), updatedAt: Number(r.at) };
}

export async function saveWriteScope(db: SqlRunner, agentId: string, scope: WriteScope, by: string, now = Date.now()): Promise<void> {
  const upd =
    db.dialect === "mysql"
      ? `ON DUPLICATE KEY UPDATE allow_json = VALUES(allow_json), deny_json = VALUES(deny_json), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`
      : `ON CONFLICT (agent_id) DO UPDATE SET allow_json = excluded.allow_json, deny_json = excluded.deny_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`;
  await db.run(
    `INSERT INTO agent_write_scope (agent_id, allow_json, deny_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ${upd}`,
    [agentId, JSON.stringify(scope.allow), JSON.stringify(scope.deny), by.slice(0, 255), now],
  );
}

/** Un agente cancellato non lascia in giro i suoi percorsi. */
export async function deleteWriteScope(db: SqlRunner, agentId: string): Promise<void> {
  await db.run(`DELETE FROM agent_write_scope WHERE agent_id = ?`, [agentId]);
}

// --- cambi a task in corso ----------------------------------------------------------

/** Ultimi percorsi salvati mentre il server gira: valgono anche per i task già partiti. */
const liveScopes = new Map<string, WriteScope>();

export function noteLiveScope(agentId: string, scope: WriteScope): void {
  liveScopes.set(agentId, { allow: [...scope.allow], deny: [...scope.deny] });
}

/** I percorsi da usare adesso: quelli cambiati dal vivo, altrimenti quelli letti all'avvio del task. */
export function currentScope(agentId: string, atStart: WriteScope | undefined): WriteScope | undefined {
  return liveScopes.get(agentId) ?? atStart;
}

/** Solo per i test. */
export function resetLiveScopes(): void {
  liveScopes.clear();
}

// --- istruzioni all'agente ----------------------------------------------------------

/** Riga per il prompt di sistema, così l'agente evita richieste inutili. "" senza limiti. */
export function scopePromptLine(scope: WriteScope | undefined): string {
  if (!scope || (!scope.allow.length && !scope.deny.length)) return "";
  const allow = scope.allow.join(", ");
  const deny = scope.deny.join(", ");
  const head = allow ? `Puoi scrivere solo in: ${allow}${deny ? `; mai in: ${deny}` : ""}.` : `Non puoi scrivere in: ${deny}.`;
  return `PERCORSI DI SCRITTURA (vale anche per eliminare file): ${head} Fuori da questi percorsi devi chiedere il permesso a una persona, quindi resta dentro se puoi.`;
}
