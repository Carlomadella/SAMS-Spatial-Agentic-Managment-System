# AGENTS.md — SAMS

> **Repo-specifico.** Il core generico è in `C:\HermesLab\AGENTS-GENERICO.md`: leggilo e rispettalo all'inizio di ogni sessione. Questo file contiene solo la scheda progetto SAMS; non duplicare le regole generali. Se il core cambia, questo file non va aggiornato per ripeterlo: il puntatore basta.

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