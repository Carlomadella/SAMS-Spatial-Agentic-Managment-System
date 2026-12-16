# Regole per l'agente — SAMS

> Repo: **SAMS — Spatial Agentic Management System** (`Carlomadella/SAMS-Spatial-Agentic-Managment-System`).
> Questo file vale per la root del repo e per le sottocartelle (`src/`, `server/`).

## Stack

- **Frontend:** React 18 + TypeScript + Vite; three.js tramite `@react-three/fiber` e `@react-three/drei`; Zustand; Tailwind CSS; lucide-react.
- **Runtime:** Node.js + Express + TypeScript (`tsx`) in `server/`; `mysql2` opzionale per il Commit Garden; SQLite (`node:sqlite`) per il log task e la memoria agente.
- **Strumenti:** TypeScript (`tsc -b`), ESLint, Vitest, Playwright, Husky + lint-staged.

## Prima di scrivere codice

- All'inizio della sessione attiva il progetto in Serena con `activate_project` sulla root del repo: `C:/Users/madel/graphify-projects/SAMS`. Se usi un unico server Serena per più repo, ripeti l'attivazione a ogni sessione.
- Per capire il codice usa i tool di Serena (`find_symbol`, `find_referencing_symbols`, `get_symbols_overview`) prima di leggere file interi.
- Per ogni API di una libreria esterna (React, three.js, Express, mysql2) consulta Context7 prima di scrivere: non fidarti della memoria.
- Per il runtime: `server/src/db.ts` usa SQLite per `task_log` e `agent_memory`; il MySQL è opzionale per il Commit Garden (`server/.env.example`, `DB_NAME=sams_garden`). Non assumere MySQL per il runtime: leggi configurazione e codice prima.
- Se usi MySQL (Commit Garden), interroga il server in sola lettura con le credenziali del progetto; non inventare nomi di tabelle o colonne. Il MySQL MCP è puntato a `db_hermes_agent`; per `sams_garden` serve un grant dedicato.
- Leggi prima i file di schema/migrazione esistenti; non creare tabelle o colonne nuove senza necessità.

## Mentre scrivi

- Modifiche chirurgiche: tocca solo quello che serve al compito.
- Codice non ovvio: commento breve, scritto come lo scriverebbe una persona; non commentare ogni riga.
- Per rinominare o spostare simboli/componenti/route usa i tool di refactoring di Serena, non cerca-e-sostituisci.
- Gli errori TypeScript/ESLint/LSP che compaiono dopo una scrittura vanno risolti subito, prima di andare avanti.
- Niente fallback silenziosi: se una precondizione manca (config, DB, servizio, token), lancia un errore chiaro.
- Non introdurre dipendenze nuove senza necessità; se le introduci, spiega perché e verifica il bundle.
- Nella scena 3D evita rigenerazioni inutili: memoizza componenti/effect e controlla le performance prima di dire che va bene.

## Web, 3D e prestazioni

- La scena 3D richiede WebGL: controlla console, errori di caricamento e prestazioni con i tool DevTools prima di dichiarare completata una modifica.
- Dopo modifiche a rendering/stato, esegui `npm run build` e, se rilevante, `npm run dev` e verifica la scena nel browser.
- Accessibilità: usa etichette/ruoli corretti e garantisci i comandi principali anche da tastiera dove l'interfaccia lo consente; non dipendere solo dal mouse.
- Mantieni il codice HTML semanticamente corretto dove applicabile; la SEO non è l'obiettivo primario di questa app, ma title/meta restano corretti.

## Sicurezza

- Mai scrivere chiavi, password, token o dati personali in codice, log, commit o messaggi.
- I segreti stanno in `.env` / `server/.env`, e sono in `.gitignore`; usa `.env.example` per le placeholder.
- Il runtime tiene i segreti server-side; il browser non deve parlare direttamente con Anthropic/Google/GitHub.
- Le operazioni di source control (commit/push/PR) vanno confermate con l'utente quando sono distruttive o pubbliche.

## Fine di ogni compito

- Esegui i controlli pertinenti:
  - root: `npm run typecheck`, `npm run lint`, `npm test`
  - build: `npm run build`
  - e2e: `npm run test:e2e` se tocchi flussi UI critici
  - runtime: `npm run typecheck --prefix server` e `npm test --prefix server`
- Avvia il server/preview e verifica a mano il percorso modificato.
- Proponi un messaggio di commit già pronto e ricorda all'utente di fare commit/push su GitHub.
- Se il compito tocca il runtime, esegui `npm run setup` solo se cambi configurazione/provisioning (di norma no).