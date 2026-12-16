# Regole per l'agente — SAMS

> **File ibrido:** core generico (utile quasi ovunque) + scheda progetto SAMS in fondo.
> Per un altro repo: conserva il core e sostituisci solo la scheda.

## Core generico

### Prima di scrivere codice
- Attiva il progetto in Serena con `activate_project` sulla root del repo indicato nella scheda progetto.
- Esplora con i tool di Serena (`find_symbol`, `find_referencing_symbols`, `get_symbols_overview`) prima di leggere file interi.
- Per ogni API di una libreria esterna consulta Context7 prima di scrivere: non fidarti della memoria.
- Non inventare comandi, schema, tabelle o colonne: leggi config, schema e codice esistenti.
- Se il progetto usa un database, usa le credenziali in sola lettura per ispezionare; non modificare dati durante l'esplorazione.

### Mentre scrivi
- Modifiche chirurgiche: tocca solo quello che serve al compito.
- Codice non ovvio: commento breve, scritto come lo scriverebbe una persona; non commentare ogni riga.
- Per rinominare o spostare simboli/componenti/route usa i tool di refactoring del progetto (Serena dove disponibile), non cerca-e-sostituisci.
- Correggi subito gli errori LSP/TS/ESLint che compaiono dopo una scrittura, prima di andare avanti.
- Niente fallback silenziosi: se una precondizione manca (config, DB, servizio, token), lancia un errore chiaro.
- Non introdurre dipendenze nuove senza necessità; se le introduci, spiega perché e verifica bundle/impatti.
- Se tocco rendering o performance, evita rigenerazioni inutili e verifica con build o misura.

### Web e prestazioni
- Se il progetto ha una UI web: controlla console e richieste di rete prima di dire che funziona; verifica accessibilità e HTML semantico dove applicabile; SEO/title/meta solo se rilevante.
- Se il progetto ha 3D/WebGL: controlla console, caricamento e prestazioni; proteggi frame rate/memoria.
- Dopo modifiche al frontend, esegui il build e, se rilevante, l'avvio locale e una verifica manuale.
- Usa audit performance/SEO (es. Lighthouse) dove il progetto lo richiede.

### Sicurezza
- Mai scrivere chiavi, password, token o dati personali in codice, log, commit o messaggi.
- I segreti stanno negli env file del progetto, esclusi da git; usa i `.env.example` per le placeholder.
- Tieni i segreti dal lato sicuro: il browser non deve parlare direttamente con servizi di provisioning.
- Conferma con l'utente prima di operazioni distruttive o pubbliche (delete, force push, PR/pubblicazione).

### Fine di ogni compito
- Esegui i controlli pertinenti: typecheck, lint, test, build; e2e se tocchi flussi UI critici.
- Avvia server/preview e verifica a mano il percorso modificato.
- Proponi un messaggio di commit già pronto e ricorda all'utente di fare commit/push su GitHub.
- Se tocchi configurazione/provisioning, leggi le procedure del progetto prima di comandi invasivi.

## Scheda progetto — SAMS

- **Repo:** `Carlomadella/SAMS-Spatial-Agentic-Managment-System`.
- **Stack frontend:** React 18 + TypeScript + Vite; three.js via `@react-three/fiber` e `@react-three/drei`; Zustand; Tailwind CSS; lucide-react.
- **Runtime:** Node.js + Express + TypeScript (`tsx`) in `server/`; `mysql2` opzionale per il Commit Garden; SQLite (`node:sqlite`) per `task_log` e `agent_memory`.
- **Strumenti:** TypeScript (`tsc -b`), ESLint, Vitest, Playwright, Husky + lint-staged.
- **Comandi root:** `npm run bootstrap` (install web+runtime), `npm start` (web + runtime), `npm run dev` (solo web/Vite), `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:e2e`.
- **Comandi server:** `cd server && npm install`, `npm run typecheck`, `npm test`, `npm run dev` (porta 8787), `npm run setup` solo per provisioning agenti/environment.
- **Storage:** runtime = SQLite in `server/src/db.ts` (`task_log`, `agent_memory`); MySQL opzionale per il Commit Garden (`server/.env.example`, `DB_NAME=sams_garden`). Il MySQL MCP è puntato a `db_hermes_agent`; per `sams_garden` serve un grant dedicato. Non assumere MySQL per il runtime.
- **Architettura/gotchas:** la scena 3D è il cuore dell'UX; proteggi performance e memoizzazione. Il runtime tiene i segreti server-side e può agire su un repo diverso da SAMS: verifica `GITHUB_REPO`/config prima di assumere il target. Il remote non ha `main` (`origin/HEAD` → `claude/epic-goodall-y8kej4`): usa branch dedicati e PR.
- **Verifica SAMS:** root `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`; e2e `npm run test:e2e` se tocchi UI critiche; server `cd server && npm run typecheck`, `npm test`.
- **Note:** SEO non è l'obiettivo primario; title/meta restano corretti dove applicabile. Non introdurre dipendenze senza necessità.

## Promemoria operativo

- Prima di modificare: controlla branch/stato e crea un branch dedicato se non ce l'hai.
- Non toccare `main`/branch di lunga durata senza indicazione; lavora su branch dedicati.
- Alla fine: commit con messaggio chiaro, push su branch dedicato, PR se il flusso del repo lo prevede.