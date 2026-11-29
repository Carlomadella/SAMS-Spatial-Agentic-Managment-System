// Percorsi di scrittura per agente (design 29/11/2026): elenchi pronti e aiuti per i campi.
// Le regole vere (confronto, validazione) le applica il server.

/** «Solo file di test» */
export const TEST_PATHS: readonly string[] = ["**/*.test.*", "**/*.spec.*", "**/test/**", "**/tests/**", "**/__tests__/**"];
/** «Solo documentazione» */
export const DOC_PATHS: readonly string[] = ["docs/", "**/*.md"];

/** Il limite che un preimpostato propone alla creazione dell'agente, o null. */
export function scopeForTemplate(templateId: string): string[] | null {
  if (templateId === "test-writer") return [...TEST_PATHS];
  if (templateId === "doc-writer") return [...DOC_PATHS];
  return null;
}

/** Le righe di un campo: spazi ai lati, righe vuote e doppioni tolti. */
export function linesOf(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split(/\r?\n/).map((x) => x.trim())) if (l && !out.includes(l)) out.push(l);
  return out;
}

/** Aggiunge percorsi al testo di un campo senza ripetere quelli già scritti. */
export function mergeLines(text: string, add: readonly string[]): string {
  return linesOf([text, ...add].join("\n")).join("\n");
}
