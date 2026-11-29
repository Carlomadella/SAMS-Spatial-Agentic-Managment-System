# Percorsi di scrittura per agente — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** il server fa rispettare, agente per agente, dove può scrivere/eliminare file: fuori dai percorsi permessi l'agente chiede prima.

**Architecture:** un modulo server nuovo `writeScope.ts` (confronto dei percorsi, validazione, tabella, stato dal vivo, riga del prompt), agganciato a `permissionGate` e ai quattro provider; API accanto ai permessi; nel frontend un editor sotto il gruppo «Scrivere ed eliminare file», una finestra «Scegli dalla repo…» e il limite proposto dai preimpostati.

**Tech Stack:** TypeScript, Express, SQLite/MySQL (TiDB) via `SqlDriver`, React + zustand, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-percorsi-scrittura-design.md`

## Global Constraints

- Massimo 50 righe per elenco, 200 caratteri per riga; righe vuote e spazi ai lati ignorati; niente `..`.
- Maiuscole/minuscole distinte; normalizzazione come il commit (`safeTreePath`), `\` contano come `/`.
- «Mai» vince su «Solo in». «Solo in» vuoto = ovunque.
- Lettura dal DB fallita → ogni scrittura chiede (mai «tutto consentito»).
- Con approvazione obbligatoria attiva (o branch protetto, `mustStage`) non si chiede per il percorso.
- «Approva sempre» mette il gruppo su Consentito ma non toglie i limiti.
- Pulsanti: «Solo file di test» = `**/*.test.*`, `**/*.spec.*`, `**/test/**`, `**/tests/**`, `**/__tests__/**`; «Solo documentazione» = `docs/`, `**/*.md`.
- Preimpostati con limite: `test-writer` (test) e `doc-writer` (documentazione). Nessuna dipendenza nuova.

## Review Focus

- Pattern che normalizza a vuoto (`/`, `.`, `./`) → rifiutato dalla validazione (test in Task 1).
- Percorso del file con `..` o non normalizzabile → fuori percorso, si chiede (test in Task 1).
- `docs/` non deve coprire `docs-old/a.md` né il file `docs` (test in Task 1).
- Modifica dei limiti a task in corso → vale subito (test in Task 2).
- Agente eliminato → i percorsi spariscono (test in Task 2).

---

### Task 1: confronto e validazione dei percorsi

**Files:** Create `server/src/writeScope.ts`, Test `server/src/writeScope.test.ts`

**Produces:**
- `interface WriteScope { allow: string[]; deny: string[]; unreadable?: boolean }`
- `matchesPattern(path: string, pattern: string): boolean`
- `outsideScope(paths: string[], scope: WriteScope | undefined): string[]` — i percorsi fuori; con `unreadable` tutti; con scope assente o vuoto nessuno.
- `validateScope(input: { allow?: unknown; deny?: unknown }): { ok: true; scope: WriteScope } | { ok: false; error: string }`
- `scopeHasLimits(scope?: WriteScope): boolean`

- [ ] Test: `docs/` copre `docs/a.md`, `docs/x/y.md`, non `docs-old/a.md` né `docs`; `**/*.md` copre `README.md` e `docs/a.md`; `src/*.ts` copre `src/a.ts` non `src/x/a.ts`; `README.md` esatto non copre `readme.md`; `./docs//a.md` e `docs\a.md` normalizzati; percorso con `..` → fuori; deny vince su allow; allow vuoto = ovunque; validazione: 51 righe → errore, riga di 201 caratteri → errore, `..` → errore, `/` → errore, righe vuote/spazi tolti, non-array → errore.
- [ ] Implementazione: normalizza percorso e pattern come `isWorkflowPath` (spazi attorno ai segmenti, `\`→`/`, `safeTreePath`); pattern che finisce in `/` → prefisso di cartella; con `*` → regex (`**/`→`(?:.*/)?`, `/**` finale → `(?:/.*)?`, `**`→`.*`, `*`→`[^/]*`, resto escapato); altrimenti uguaglianza. Pattern non normalizzabile: in `deny` corrisponde, in `allow` no.
- [ ] Commit.

### Task 2: tabella, stato dal vivo, gate, prompt, provider

**Files:** Modify `server/src/writeScope.ts`, `server/src/permissionsLive.ts`, `server/src/db.ts`, `server/src/agentTools.ts`, `server/src/agent.ts` (`composeSystem`), `server/src/openai.ts`, `server/src/groq.ts`, `server/src/openrouter.ts`; Test `server/src/writeScope.test.ts`, `server/src/permissions.test.ts`.

**Produces:**
- `ensureWriteScopeTable(db)`, `loadWriteScope(db, agentId): Promise<WriteScopeRow>` (`WriteScopeRow = WriteScope & { updatedBy: string; updatedAt: number }`, mai salvato → elenchi vuoti, `updatedAt: 0`), `saveWriteScope(db, agentId, scope, by, now?)`, `deleteWriteScope(db, agentId)`.
- `noteLiveScope(agentId, scope)`, `currentScope(agentId, atStart?)`, `resetLiveScopes()`.
- `scopePromptLine(scope?): string` — `""` senza limiti.
- `writeScopeForTask(agentId): Promise<WriteScope | undefined>` in `permissionsLive.ts` (errore → `{allow:[],deny:[],unreadable:true}`).
- `ToolContext.writeScope?: WriteScope`; `composeSystem({... writeScope})`.
- `OUT_OF_SCOPE_LABEL = "Fuori dai percorsi permessi"`.

- [ ] Test DB: salva e rilegge (SQLite), sovrascrive, `deleteWriteScope` e `tombstoneWorldAgent` cancellano.
- [ ] Test gate: Consentito + file fuori → chiede con etichetta e dettaglio che elenca i file fuori; dentro → passa; Chiedi prima + fuori → chiede con etichetta fuori percorso; `requireApproval` → non chiede; Spento → resta spento; «sempre» → passa ma il prossimo fuori chiede di nuovo; `unreadable` → chiede; `noteLiveScope` a metà task vale subito.
- [ ] Test prompt: riga presente con «Puoi scrivere solo in: …; mai in: ….» e assente senza limiti.
- [ ] Implementazione e cablaggio nei quattro provider (stessa riga dopo `permissionsForTask`).
- [ ] Commit.

### Task 3: API

**Files:** Modify `server/src/server.ts`; Test `server/src/server.roles.test.ts` (o nuovo `server.writeScope.test.ts` sullo stesso schema).

- [ ] `GET /api/permissions/:agentId` aggiunge `writeScope: { allow, deny, updatedBy, updatedAt }`.
- [ ] `POST /api/permissions/:agentId/scope` (editor), `validateScope` → 400 con l'errore; salva con `actorOf`, `noteLiveScope`, risponde `{ ok, writeScope }`.
- [ ] Test: viewer → 403, dati invalidi → 400, salvataggio → GET lo restituisce.
- [ ] Commit.

### Task 4: interfaccia

**Files:** Create `src/lib/writeScope.ts` (+ test), `src/components/RepoPathPicker.tsx`; Modify `src/lib/permissions.ts`, `src/components/AgentPermissions.tsx`, `src/components/NewAgentDialog.tsx`.

**Produces:** `TEST_PATHS`, `DOC_PATHS`, `scopeForTemplate(templateId): string[] | null`, `linesOf(text): string[]`, `setWriteScopeRemote(agentId, allow, deny)`.

- [ ] Test lib: `linesOf` toglie spazi/righe vuote e duplicati; `scopeForTemplate("test-writer")` = `TEST_PATHS`, `"doc-writer"` = `DOC_PATHS`, altri `null`.
- [ ] Editor sotto la riga «write»: due textarea, pulsanti, «Scegli dalla repo…», nota «Cambiato da X, data», Salva; sola lettura per i viewer.
- [ ] `RepoPathPicker`: albero da `fetchRepoTree`, ricerca, caselle, scelta dell'elenco, cartelle come `cartella/`, avvisi troncato / non raggiungibile.
- [ ] `NewAgentDialog`: per i due preimpostati campo «Solo in questi percorsi» precompilato; dopo `addAgent` salva con `setWriteScopeRemote` se il runtime è online.
- [ ] `npm run build` + lint + test; prova a vista in Chrome.
- [ ] Commit.
