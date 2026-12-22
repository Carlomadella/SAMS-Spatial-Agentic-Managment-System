# Domanda a un collega (Parte 1) — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** strumento `ask_agent`: un agente fa una domanda a un compagno di Squadra, che risponde con un mini-task di sola lettura, e la risposta torna come risultato dello strumento.

**Architecture:** un modulo nuovo `server/src/colleagues.ts` decide chi risponde (Squadra, storico dei task), aspetta che sia libero e lancia la risposta tramite un *runner* iniettato da `server.ts` (evita l'import circolare). I quattro cicli dei provider (Gemini, Groq, OpenRouter, OpenAI) imparano un «modo risposta» (`AssignBody.answer`): solo strumenti di lettura + `done`, massimo 4 passi, niente `finalizeTask`. Nuovo gruppo di permessi `colleagues`, predefinito Consentito.

**Tech Stack:** Node + TypeScript, Express, Vitest, SQLite/MySQL (TiDB) tramite `SqlRunner`.

**Spec:** `docs/superpowers/specs/2026-12-01-domanda-a-un-collega-design.md` (Parte 1). La Parte 2 (commenti tra agenti) ha un piano e un branch suoi.

## Global Constraints

- Branch: `feat/domanda-a-un-collega`. Testi per l'utente e commenti in italiano.
- Solo stessa Squadra (campo `squad`, confronto senza maiuscole e spazi ai bordi, non vuoto), agenti non `deleted`, mai sé stessi.
- Gruppo permessi `colleagues`, etichetta «Chiedere ai colleghi», strumento `ask_agent`, **predefinito `allow`**; gli altri gruppi restano `ask`.
- Massimo **3** domande con risposta per task; attesa collega occupato **5 minuti**, controllo ogni **5 s**; risposta in **massimo 4 passi**.
- Il collega che risponde: solo gruppo Leggere + `done`, letture sul branch di chi chiede, sue istruzioni e suoi permessi, richieste contate a lui (`noteRequest`), tetto giornaliero rispettato.
- `body.answer` non deve mai arrivare dal client: `/api/assign` lo cancella come già fa con `extraContext`.
- Provider `claude` (sessions.ts, Managed Agents): `ask_agent` risponde «non disponibile con questo provider».
- Liste negli argomenti: se la PR #84 è già unita usare `listArg`, altrimenti `Array.isArray` e allineare al rebase.
- TDD: ogni comportamento nasce da un test rosso. Suite completa del server verde prima di ogni commit finale.

## Review Focus

1. Domanda a un collega mentre **chi chiede** viene annullato: l'attesa e la risposta devono fermarsi, e il collega deve tornare libero (`endRun`) — test in Task 3.
2. Due agenti che si chiedono a vicenda nello stesso momento: nessuno resta bloccato oltre 5 minuti, entrambi ricevono «occupato» — test in Task 3 (il collega in risposta non ha `ask_agent`, e chi è in un task risulta occupato).
3. Il runner del collega lancia un errore (quota 429, rete): `ask_agent` restituisce `ERRORE: …` leggibile, chi chiede continua, il collega torna libero — test in Task 3.
4. Nome del collega scritto con maiuscole/spazi diversi o nome di un agente cancellato con lo stesso nome — test in Task 2.
5. Client che manda `answer` in `/api/assign`: ignorato — test in Task 5.

---

### Task 1: Gruppo di permessi `colleagues` con predefinito per gruppo

**Files:**
- Modify: `server/src/permissions.ts` (tipo `PermGroup`, `PERM_GROUPS`, `defaultPermissions`)
- Test: `server/src/permissions.test.ts`

**Interfaces:**
- Produces: `PermGroup` include `"colleagues"`; `PERM_GROUPS` voce `{ id: "colleagues", label: "Chiedere ai colleghi", tools: ["ask_agent"], defaultMode: "allow" }`; campo opzionale `defaultMode?: PermMode` sulle voci; `defaultPermissions()` usa `g.defaultMode ?? DEFAULT_MODE`.

- [ ] **Step 1: test rossi**
  - `defaultPermissions().colleagues === "allow"` e `defaultPermissions().write === "ask"`.
  - `loadPermissions(db, "nuovo")` (nessuna riga) → `colleagues: "allow"`; dopo `setPermission(db, "nuovo", "colleagues", "off", "x")` → `"off"`.
  - `groupOfTool("ask_agent") === "colleagues"`.
- [ ] **Step 2:** `npx vitest run src/permissions.test.ts` → falliscono.
- [ ] **Step 3:** implementare come in Interfaces (`isPermGroup` accetta il nuovo id da sé).
- [ ] **Step 4:** test verdi; `npx tsc --noEmit -p .` pulito (eventuali `Record<PermGroup,…>` nel client/server da completare).
- [ ] **Step 5:** commit `feat(permessi): gruppo «Chiedere ai colleghi», consentito di partenza`.

### Task 2: Scelta del collega (Squadra e storico)

**Files:**
- Create: `server/src/colleagues.ts`
- Test: `server/src/colleagues.test.ts`

**Interfaces:**
- Consumes: `loadWorldAgents(db): Promise<WorldAgentSnapshot[]>` (db.ts), tabelle `task_events` (`task_id, ts, level, message`) e `tasks` (`id, agent_id`).
- Produces:
  - `squadKey(s: string | undefined): string` — `trim().toLowerCase()`.
  - `squadMates(agents: WorldAgentSnapshot[], askerId: string): WorldAgentSnapshot[]` — vivi, stessa Squadra non vuota, escluso chi chiede.
  - `filesOfWriteMessage(message: string): string[]` — da `write a.ts` → `["a.ts"]`, da `write atomico: a.ts, b.ts` → `["a.ts","b.ts"]`, altro → `[]`.
  - `findWriter(db: SqlRunner, mateIds: string[], files: string[]): Promise<string | null>` — id del compagno con la scrittura più recente di uno dei file (eventi `level='SUCCESS'`, `message LIKE 'write %'`, ultimi 500 per ts).
  - `writerSummaries(db: SqlRunner, agentId: string, files: string[], limit = 3): Promise<string[]>` — `data.summary` degli eventi `kind='result'` dei task di quell'agente che hanno scritto uno dei file, più recenti prima.
  - `resolveColleague(o: { agents: WorldAgentSnapshot[]; askerId: string; target: string; files: string[]; db: SqlRunner }): Promise<{ ok: true; agent: WorldAgentSnapshot } | { ok: false; error: string }>`.

- [ ] **Step 1: test rossi** (`colleagues.test.ts`, DB SQLite in memoria come in `permissions.test.ts`)
  - `squadMates`: esclude Squadra diversa, Squadra vuota, `deleted: true`, sé stesso; `" Simulazione "` = `"simulazione"`.
  - `filesOfWriteMessage` sui tre casi sopra.
  - `findWriter`: due compagni scrivono `server/src/a.ts` a ts 10 e 20 → id di quello a 20; nessuno → `null`.
  - `resolveColleague`: `target: "sim-dev "` trova «Sim-Dev»; target fuori Squadra → `error` che contiene i nomi dei compagni; agente cancellato con lo stesso nome ignorato; target vuoto + files → scrittore; target vuoto senza scrittore → `error` che chiede `target`; nessun compagno → `error` «non hai compagni di Squadra».
  - `writerSummaries` restituisce al massimo 3 riassunti, più recenti prima.
- [ ] **Step 2:** `npx vitest run src/colleagues.test.ts` → falliscono (modulo assente).
- [ ] **Step 3:** implementare le funzioni con le firme sopra.
- [ ] **Step 4:** test verdi.
- [ ] **Step 5:** commit `feat(colleghi): scelta del collega per Squadra e storico dei task`.

### Task 3: `askColleague` — attesa, limite, tetto, risposta

**Files:**
- Modify: `server/src/colleagues.ts`
- Modify: `server/src/types.ts` (`AssignBody.answer`)
- Modify: `server/src/agentTools.ts` (`ToolContext.questionsAsked?: number`, `ToolContext.answerMode?: boolean`)
- Test: `server/src/colleagues.test.ts`

**Interfaces:**
- Consumes: Task 2; `currentRun`, `beginRun`, `endRun`, `throwIfCancelled` (taskRuns.ts); `getAgentCap`, `agentRequestsToday` (usage.ts).
- Produces:
  - `AssignBody.answer?: { from: string; question: string; maxSteps: number; onAnswer: (text: string) => void }`.
  - `type AnswerRunner = (body: AssignBody, emit: (e: WireEvent) => void) => Promise<void>`.
  - `setAnswerRunner(r: AnswerRunner | null): void` — `null` = provider senza modo risposta.
  - `MAX_QUESTIONS = 3`, `WAIT_MS = 5 * 60_000`, `POLL_MS = 5_000`, `ANSWER_STEPS = 4`.
  - `askColleague(ctx: ToolContext, args: { question: string; target?: string; files?: string[] }, deps?: { db?: SqlRunner; agents?: WorldAgentSnapshot[]; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<string>`.

Comportamento (in ordine): domanda vuota → `ERRORE`; `ctx.questionsAsked >= 3` → «hai già fatto 3 domande in questo task: continua da solo»; runner `null` → «non disponibile con questo provider»; `resolveColleague`; tetto del collega raggiunto → «<nome> ha raggiunto il tetto giornaliero»; emit a chi chiede `❓ Chiede a <nome>: <domanda troncata a 160>`; attesa: finché `currentRun(id)` o `!beginRun(id, "Risponde a <chi>: …")`, `throwIfCancelled(ctx.agentId)` poi `sleep(POLL_MS)`; oltre `WAIT_MS` → «<nome> è occupato: riprova più tardi o continua da solo» (non conta); poi runner con body `{ agentId, agentName, title: "Risponde a <chi>: <domanda>", branch: ctx.branch, instructions: agent.instructions, extraContext: <domanda, chi chiede, branch, files, riassunti di writerSummaries>, answer: { from: ctx.agentName, question, maxSteps: ANSWER_STEPS, onAnswer } }` ed emit del collega; `finally endRun(id)` ed emit del collega `{ status: "idle", message: "💬 Ha risposto a <chi>" }`; risposta vuota → «<nome> non ha dato una risposta»; altrimenti `ctx.questionsAsked++`, emit a chi chiede `💬 Risposta di <nome>: <inizio>` e ritorno `Risposta di <nome>:\n<testo>`. Errore del runner → `ERRORE: <nome> non ha potuto rispondere: <messaggio>`, collega libero. `TaskCancelledError` di chi chiede si rilancia.

- [ ] **Step 1: test rossi** (runner finto che chiama `body.answer.onAnswer("perché …")`, `sleep` finto, agenti passati in `deps`)
  - risposta: ritorno contiene «Risposta di Sim-Dev» e il testo; il runner ha ricevuto `branch` di chi chiede, `answer.maxSteps === 4`, `instructions` del collega; dopo, `currentRun("dev") === null`.
  - quarta domanda dopo tre risposte → messaggio del limite, runner non chiamato.
  - collega occupato (`beginRun("dev", …)` prima) e `now` che avanza oltre 5 minuti → «occupato», `questionsAsked` invariato, runner non chiamato.
  - collega occupato che si libera dopo 2 giri di `sleep` → risponde.
  - chi chiede annullato durante l'attesa (`requestCancel(askerId)`) → la promessa rifiuta con `TaskCancelledError`.
  - runner che lancia `new Error("429")` → `ERRORE: … 429`, collega libero.
  - `setAnswerRunner(null)` → «non disponibile con questo provider».
  - tetto: `setAgentCap(db, "dev", 1)` con 1 richiesta già registrata → messaggio del tetto.
- [ ] **Step 2:** test → falliscono.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** test verdi.
- [ ] **Step 5:** commit `feat(colleghi): ask_agent aspetta il collega libero e restituisce la sua risposta`.

### Task 4: Strumento `ask_agent` e modo risposta nei cicli dei provider

**Files:**
- Modify: `server/src/agentTools.ts` (spec dello strumento in `buildToolSpecs`, ramo in `executeTool`, `answerStepSpecs`, blocco strumenti non di lettura in `answerMode`)
- Modify: `server/src/agent.ts` (`composeAnswerSystem`, `composeSystem` con `colleaguesEnabled`, ciclo Gemini)
- Modify: `server/src/groq.ts`, `server/src/openrouter.ts`, `server/src/openai.ts` (ciclo)
- Test: `server/src/agentTools.test.ts`, `server/src/agentTools.execute.test.ts`, `server/src/agent.test.ts` (o il file che già testa `composeSystem`), un test di ciclo per OpenRouter con `fetch` finto se esiste già quel pattern

**Interfaces:**
- Consumes: `askColleague` (Task 3), `PERM_GROUPS` (Task 1).
- Produces:
  - spec `ask_agent` con `question` (obbligatorio), `target`, `files` (array di string); descrizione: «Fai una domanda a un compagno della tua Squadra (per esempio a chi ha scritto i file su cui sei bloccato) e ricevi la sua risposta. Massimo 3 domande per task.»
  - `answerStepSpecs<T extends { name: string }>(specs: T[]): T[]` — tiene gli strumenti del gruppo `read` e `done`.
  - `composeAnswerSystem(o: { agentName: string; askerName: string; instructions?: string }): string` — istruzioni del collega in cima (come `composeSystem`), poi: «Rispondi alla domanda di <askerName>. Leggi i file prima di affermare qualcosa. Non puoi scrivere né modificare nulla. Chiama done con la risposta.»
  - `composeSystem(o)` accetta `colleaguesEnabled?: boolean` e aggiunge «Se sei bloccato su file scritti da un compagno di Squadra, puoi chiedergli con ask_agent (massimo 3 domande).»

Nei cicli: con `body.answer` presente → specs = `answerStepSpecs(filterOffTools(...))`, limite = `body.answer.maxSteps`, system = `composeAnswerSystem`, `ctx.answerMode = true`, niente guida/memoria/`announce_plan`; alla fine `body.answer.onAnswer(ctx.doneSummary)` e `return` **prima** di `finalizeTask`. `ask_agent` offerto solo se il gruppo non è spento: la presenza di compagni la controlla `askColleague` (errore chiaro), così la lista strumenti non dipende dal DB.

- [ ] **Step 1: test rossi**
  - `buildToolSpecs` contiene `ask_agent`; `filterOffTools` con `colleagues: "off"` lo toglie.
  - `answerStepSpecs` su tutte le spec → solo nomi del gruppo `read` + `done`.
  - `executeTool("gh_write_file", …, ctx con answerMode)` → `ERRORE` «mentre rispondi a un collega puoi solo leggere», nessuna scrittura.
  - `executeTool("ask_agent", …)` chiama `askColleague` (runner finto via `setAnswerRunner`) e restituisce la risposta.
  - `composeAnswerSystem` contiene le istruzioni del collega prima della regola e il nome di chi chiede; `composeSystem({ colleaguesEnabled: true })` contiene «ask_agent».
  - ciclo OpenRouter in modo risposta (fetch finto: un turno `done` con summary «x»): `onAnswer("x")` chiamato, nessuna chiamata a GitHub per PR.
- [ ] **Step 2:** test → falliscono.
- [ ] **Step 3:** implementare nei quattro cicli lo stesso schema (estrarre un piccolo helper condiviso se riduce davvero la duplicazione).
- [ ] **Step 4:** test verdi; `npx tsc --noEmit -p .`.
- [ ] **Step 5:** commit `feat(colleghi): strumento ask_agent e modo risposta nei cicli dei provider`.

### Task 5: Collegamento nel server e protezione di `/api/assign`

**Files:**
- Modify: `server/src/server.ts` (registrazione del runner, `delete body.answer`)
- Test: test esistente di `/api/assign` (cercare `extraContext` nei `*.test.ts` del server e affiancare il caso)

**Interfaces:**
- Consumes: `setAnswerRunner` (Task 3), i runner dei provider.
- Produces: all'avvio `setAnswerRunner((body, emit) => pick(getSettings().provider)(body, emit))` con `pick` = stessa scelta di `launchTask`, `null` per il provider `claude`; il runner gira con `broadcast` come emit (il contesto GitHub/repo/utente è già quello di chi chiede perché `ask_agent` gira dentro il suo task).

- [ ] **Step 1: test rosso** — POST `/api/assign` con `answer: {…}` nel body: il runner riceve un body **senza** `answer`.
- [ ] **Step 2:** test → fallisce.
- [ ] **Step 3:** implementare (`delete body.answer` accanto a `delete body.extraContext`; registrazione del runner dove si registrano gli altri hook all'avvio, con `getSettings()` letto a ogni chiamata).
- [ ] **Step 4:** suite completa del server `npx vitest run` verde; `npx tsc --noEmit -p .`; dalla radice `npm run typecheck` e `npm run lint`.
- [ ] **Step 5:** commit `feat(colleghi): il server collega ask_agent al provider attivo`; push del branch e PR verso `claude/epic-goodall-y8kej4` con descrizione in italiano (cosa fa, scelte dal doc Drive, prove).

### Task 6: Prova in simulazione (dopo merge e deploy, con l'utente)

- [ ] Confermare con l'utente il testo del task per Sim-Collaudatore (errori di «Build server» sulla PR #3, con «se ti serve, chiedi a chi ha scritto i file»).
- [ ] Seguire lo stream SSE: domanda a Sim-Dev, letture di Sim-Dev sul branch della PR #3, risposta, ritorno a idle.
- [ ] Contare le richieste consumate (`/api/usage` o `llm_usage`) e annotare nel diario e nella memoria.
