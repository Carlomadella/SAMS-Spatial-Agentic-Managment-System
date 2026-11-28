// Ricerca nel codice del branch del task (doc «Strumenti degli agenti» 28/11, D2.1).
//
// La ricerca di GitHub (/search/code) indicizza solo il branch principale, mentre gli
// agenti lavorano sul branch del task: si scarica l'archivio .tar.gz del branch (una sola
// richiesta) e si cerca qui, riga per riga. Tetti su archivio, file e risultati, perché
// il server gira anche su Render free (512 MB).

import { gunzipSync } from "node:zlib";

/** Archivio scaricato al massimo (compresso) e testo massimo una volta decompresso. */
export const TARBALL_MAX_BYTES = 25_000_000;
export const TARBALL_MAX_UNZIPPED = 80_000_000;
/** File più grandi di così non si cercano (minificati, dati, bundle). */
export const SEARCH_FILE_MAX = 1_000_000;
export const SEARCH_MAX_RESULTS = 60;
const LINE_SHOWN_MAX = 200;

export interface RepoFile {
  path: string;
  text: string;
}

function readString(buf: Buffer, start: number, len: number): string {
  const raw = buf.subarray(start, start + len);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
}

/** Il percorso da un header pax ("NN path=...\n"), se c'è. */
function paxPath(data: Buffer): string | null {
  for (const rec of data.toString("utf8").split("\n")) {
    const m = /^\d+ path=(.*)$/.exec(rec);
    if (m) return m[1]!;
  }
  return null;
}

/**
 * I file di testo di un archivio .tar.gz di GitHub, senza la cartella radice
 * ("owner-repo-sha/") che GitHub mette davanti a tutto. Binari e file enormi esclusi.
 */
export function filesFromTarball(tgz: Buffer): RepoFile[] {
  const tar = gunzipSync(tgz, { maxOutputLength: TARBALL_MAX_UNZIPPED });
  const files: RepoFile[] = [];
  let off = 0;
  let nextName: string | null = null;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(readString(h, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 0x30);
    const prefix = readString(h, 345, 155);
    const name = nextName ?? (prefix ? `${prefix}/${readString(h, 0, 100)}` : readString(h, 0, 100));
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      nextName = paxPath(data);
      continue;
    }
    if (type === "L") {
      nextName = readString(data, 0, data.length);
      continue;
    }
    nextName = null;
    if (type !== "0" && type !== "\0") continue; // cartelle, link, header globali
    const path = name.split("/").slice(1).join("/");
    if (!path || size > SEARCH_FILE_MAX) continue;
    if (data.subarray(0, 8000).includes(0)) continue; // binario
    files.push({ path, text: data.toString("utf8") });
  }
  return files;
}

function shorten(line: string, at: number): string {
  const t = line.trim();
  if (t.length <= LINE_SHOWN_MAX) return t;
  const lead = line.length - line.trimStart().length;
  const start = Math.max(0, at - lead - 60);
  const piece = t.slice(start, start + LINE_SHOWN_MAX - 2);
  return `${start > 0 ? "…" : ""}${piece}…`;
}

/** Righe che contengono `query` (senza distinguere maiuscole), con percorso e numero di riga. */
export function searchFiles(files: RepoFile[], query: string, pathPrefix = ""): string {
  const q = query.toLowerCase();
  const prefix = pathPrefix.replace(/^\.?\//, "");
  const shown: string[] = [];
  const hitFiles = new Set<string>();
  let total = 0;
  for (const f of files) {
    if (prefix && !f.path.startsWith(prefix)) continue;
    const lines = f.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const at = lines[i]!.toLowerCase().indexOf(q);
      if (at === -1) continue;
      total++;
      hitFiles.add(f.path);
      if (shown.length < SEARCH_MAX_RESULTS) shown.push(`${f.path}:${i + 1}: ${shorten(lines[i]!, at)}`);
    }
  }
  if (total === 0) return `Nessun risultato per "${query}"${prefix ? ` in ${prefix}` : ""}.`;
  const head = `${total} ${total === 1 ? "riga" : "righe"} in ${hitFiles.size} file per "${query}"${prefix ? ` in ${prefix}` : ""}:`;
  const rest = total - shown.length;
  return [head, ...shown, ...(rest > 0 ? [`… altre ${rest} righe non mostrate: restringi la ricerca (testo più preciso o una cartella).`] : [])].join("\n");
}
