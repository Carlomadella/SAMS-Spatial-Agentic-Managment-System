/**
 * Ruoli degli agenti mostrati dall'inspector (Generalist, Tester, Revisore,
 * Documentatore, Architetto). Il ruolo è un'etichetta: serve al passaggio di lavoro
 * tra agenti (relay "al Tester…") ma non aggiunge vincoli, che dal 20/11/2026 stanno
 * solo nelle istruzioni dell'agente. I mondi salvati prima dell'attuale elenco hanno
 * agenti con ruoli vecchi (Backend, QA, Reviewer, DevOps, Workflows…): qui si
 * traducono nel ruolo equivalente. Un ruolo sconosciuto resta com'è.
 */
export const AGENT_ROLE_IDS = ["Generalist", "Tester", "Revisore", "Documentatore", "Architetto"] as const;

const ALIASES: Record<string, (typeof AGENT_ROLE_IDS)[number]> = {
  generalist: "Generalist",
  generalista: "Generalist",
  backend: "Generalist",
  frontend: "Generalist",
  fullstack: "Generalist",
  devops: "Generalist",
  workflows: "Generalist",
  tester: "Tester",
  qa: "Tester",
  revisore: "Revisore",
  reviewer: "Revisore",
  documentatore: "Documentatore",
  docs: "Documentatore",
  documentation: "Documentatore",
  architetto: "Architetto",
  architect: "Architetto",
};

export function canonicalRole(role: string): string {
  const r = role.trim();
  return ALIASES[r.toLowerCase()] ?? r;
}

/** Lunghezza massima di un ruolo (come ROLE_CAP dei passaggi di lavoro). */
const ROLE_MAX = 40;

/**
 * Il ruolo è un'etichetta libera (collaudo 21/11, 6.4 B): si scrive o si sceglie. Qui il
 * valore da salvare, senza spazi ai lati e al massimo 40 caratteri; vuoto vale Generalist.
 */
export function cleanRole(input: string): string {
  return input.trim().slice(0, ROLE_MAX).trim() || "Generalist";
}

/** I suggerimenti per il campo Ruolo: i 5 ruoli e i nomi dei preimpostati, senza doppioni. */
export function roleSuggestions(templates: ReadonlyArray<{ name: string }>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of [...AGENT_ROLE_IDS, ...templates.map((t) => t.name)]) {
    const k = r.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(r.trim());
  }
  return out;
}
