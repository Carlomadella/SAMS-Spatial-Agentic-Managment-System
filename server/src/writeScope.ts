// Percorsi di scrittura per agente (collaudo 21/11, punto 3B; design del 29/11/2026).
//
// I permessi per gruppo dicono *se* un agente può scrivere; questi due elenchi dicono
// *dove*. Fuori dai percorsi permessi l'agente chiede prima, con la solita richiesta.
//   - «Solo in questi percorsi» (allow): vuoto = ovunque;
//   - «Mai in questi percorsi» (deny): vince su allow.
// Ogni riga è `cartella/` (tutto dentro, a ogni livello), un percorso con `*` / `**`,
// oppure un percorso esatto. Nel dubbio (riga o file non leggibili) si chiede.

import { safeTreePath } from "./github";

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

type Matcher = { kind: "dir"; dir: string } | { kind: "glob"; re: RegExp } | { kind: "exact"; path: string };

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
  if (raw.endsWith("/")) return { kind: "dir", dir: norm };
  if (norm.includes("*")) return { kind: "glob", re: globToRegExp(norm) };
  return { kind: "exact", path: norm };
}

function test(m: Matcher, file: string): boolean {
  if (m.kind === "dir") return file.startsWith(`${m.dir}/`);
  if (m.kind === "glob") return m.re.test(file);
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
