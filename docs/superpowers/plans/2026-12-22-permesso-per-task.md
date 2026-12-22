# Permesso «Approva per questo task» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Aggiungere la risposta `task` al riquadro del permesso: approva il gruppo «Scrivere ed eliminare file» per il solo task in corso, anche fuori dai percorsi, senza salvare nulla nel database.

**Architecture:** Il server accetta `task` ma non chiama `setPermission`. Il motore dei permessi (`permissionGate`) imposta, sull'oggetto di contesto del solo task in corso, il gruppo su `allow` e un flag `taskWide` che ignora i percorsi fuori scope. I file di workflow (CI) restano esclusi dal flag e continuano a chiedere.

**Tech Stack:** TypeScript, Express (server), React (client), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-permesso-per-task-design.md`

## Global Constraints

- Il database non cambia: `task` non chiama mai `setPermission`.
- I file sotto `.github/workflows/` chiedono sempre il permesso, anche con `task`.
- Chi decide: solo chi ha avviato il task o l'owner (controllo già presente, non cambiare).
- «Approva una volta» e «Approva sempre» restano come sono.

## Review Focus

1. Un file di workflow scritto dopo un `task` chiede ancora il permesso (test in Task 3).
2. Un task di ripresa o un nuovo task non eredita il `task` (test in Task 3: il flag vive solo sul contesto).
3. Un `task` già scaduto o annullato non sblocca niente (test in Task 1: richiesta non più attesa → `null`).
4. Un percorso in `deny` dentro lo scope è fuori scope: con `task` passa (decisione del design, da confermare nel test di Task 3).
5. La risposta `task` da un utente senza diritto non viene accettata (già coperto dal controllo esistente, test in Task 1).

---

### Task 1: Accettare la risposta `task` nel server

**Files:**
- Modify: `server/src/permissions.ts` (tipo `PermDecision`, riga ~157)
- Modify: `server/src/server.ts` (route `POST /api/permissions/:agentId/answer`, riga ~1855)
- Test: `server/src/permissions.test.ts`

**Interfaces:**
- Consumes: `answerPermission(agentId, requestId, decision)` esistente.
- Produces: `PermDecision = "once" | "always" | "task" | "deny"`. La route risponde 200 per `task`, e non chiama `setPermission`.

- [ ] **Step 1: Scrivere il test che fallisce**

In `server/src/permissions.test.ts`, aggiungere:

```ts
it("accetta la risposta task e la restituisce come decisa", () => {
  // askPermission mette una richiesta in attesa; answerPermission con "task" la chiude
  // senza toccare il database (la route non chiama setPermission per task)
  // (usare il helper di test già presente nel file per creare una richiesta in attesa)
  expect(answerPermission("agente-1", "req-1", "task")).not.toBeNull();
});
```

- [ ] **Step 2: Eseguire il test e vedere che fallisce**

Run: `npx vitest run server/src/permissions.test.ts -t "risposta task"`
Expected: FAIL (errore di tipo: `"task"` non è un `PermDecision`).

- [ ] **Step 3: Aggiungere `task` al tipo e alla route**

- `server/src/permissions.ts`: `export type PermDecision = "once" | "always" | "task" | "deny";`
- `server/src/server.ts`: nel controllo `decision !== "once" && decision !== "always" && decision !== "deny"` aggiungere `&& decision !== "task"`. Nessun `setPermission` per `task`: il blocco `if (decision === "always")` resta com'è.

- [ ] **Step 4: Eseguire il test e vedere che passa**

Run: `npx vitest run server/src/permissions.test.ts -t "risposta task"`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add server/src/permissions.ts server/src/server.ts server/src/permissions.test.ts
git commit -m "feat(permessi): risposta task nel server, senza salvarla"
```

---

### Task 2: Il flag `taskWide` nel contesto del task

**Files:**
- Modify: `server/src/agentTools.ts` (tipo `ToolContext`, riga ~589)

**Interfaces:**
- Consumes: `ToolContext` esistente. Il contesto è creato una volta per task in `server/src/agent.ts:187` e negli altri provider (`openrouter.ts:221`, `openai.ts:177`, `groq.ts:179` se presente): il flag sta su quell'oggetto e quindi vale solo per il task.
- Produces: `ToolContext.taskWide?: boolean`. Non valorizzato di default.

- [ ] **Step 1: Aggiungere il campo al tipo**

In `server/src/agentTools.ts`, dentro `ToolContext` (vicino a `perms?: Permissions;`, riga ~587) aggiungere:

```ts
  /** Approvato «per questo task»: vale solo per questo contesto (quindi solo per questo task). */
  taskWide?: boolean;
```

- [ ] **Step 2: Verificare che il tipo compili**

Run: `npm run typecheck`
Expected: exit 0.

- [ ] **Step 3: Commit**

```bash
git add server/src/agentTools.ts
git commit -m "feat(permessi): flag taskWide sul contesto del task"
```

---

### Task 3: Il motore applica `task`

**Files:**
- Modify: `server/src/agentTools.ts` (`permissionGate`, righe ~905-960)
- Test: `server/src/agentTools.taskGrant.test.ts` (nuovo, stesso schema di `agentTools.stepBudget.test.ts`: `vi.mock` su `askPermission` e sulla risposta del permesso)

**Interfaces:**
- Consumes: `ToolContext.taskWide` (Task 2), la risposta `task` (Task 1), `outsideScope` e `isWorkflowPath` già importati in `agentTools.ts`.
- Produces: nessuna nuova funzione pubblica.

Comportamento richiesto, in `permissionGate`:
- Se `outcome === "task"`: impostare `ctx.perms[group] = "allow"` e `ctx.taskWide = true`, emettere un log INFO «Permesso «<label>» concesso per questo task», e ritornare `null`. **Non** chiamare `setPermission`.
- Se `ctx.taskWide` è vero: `outside` vale sempre `[]` per i file che non sono workflow (`isWorkflowPath`). I file di workflow restano nel ramo `ciFiles` che forza `mode = "ask"`.

- [ ] **Step 1: Scrivere i test che falliscono**

`server/src/agentTools.taskGrant.test.ts` deve coprire, con il mock di `askPermission` che risponde `"task"` alla prima richiesta:

```ts
it("task copre le scritture successive dello stesso task, fuori scope compreso", async () => {
  // prima scrittura fuori scope: chiede, l'utente risponde "task"
  // seconda scrittura fuori scope nello stesso ctx: non chiede (askPermission chiamata 1 volta)
  // setPermission non viene mai chiamata
});

it("task non copre i file di workflow", async () => {
  // dopo "task", una scrittura su .github/workflows/ci.yml chiede di nuovo (askPermission chiamata 2 volte)
});

it("un contesto nuovo non eredita task", async () => {
  // ctx nuovo (nuovo task): la prima scrittura fuori scope chiede di nuovo
});
```

- [ ] **Step 2: Eseguire i test e vederli fallire**

Run: `npx vitest run server/src/agentTools.taskGrant.test.ts`
Expected: FAIL (`task` non gestito: il gate tratta l'esito come un rifiuto).

- [ ] **Step 3: Implementare nel `permissionGate`**

1. Subito dopo `if (outcome === "always") { ... }` aggiungere:

```ts
  if (outcome === "task") {
    ctx.perms[group] = "allow";
    ctx.taskWide = true;
    emit({ agentId, agentName, level: "INFO", message: `Permesso «${label}» concesso per questo task` });
    return null;
  }
```

2. Dove si calcola `outside` (riga ~923) aggiungere il filtro:

```ts
  const outside = scope && !ctx.taskWide ? outsideScope(pathsOfWrite(name, args), scope) : [];
```

Il ramo `ciFiles` resta prima e invariato, così i file di workflow continuano a chiedere.

- [ ] **Step 4: Eseguire i test e vederli passare**

Run: `npx vitest run server/src/agentTools.taskGrant.test.ts`
Expected: PASS (3 test)

- [ ] **Step 5: Commit**

```bash
git add server/src/agentTools.ts server/src/agentTools.taskGrant.test.ts
git commit -m "feat(permessi): il motore applica la risposta task solo al task in corso"
```

---

### Task 4: Il pulsante nel riquadro del permesso

**Files:**
- Modify: `src/lib/permissions.ts` (tipo `PermDecision`, riga ~9)
- Modify: `src/components/AgentPermissions.tsx` (`PermissionPrompt`, griglia dei pulsanti, righe ~54-66)
- Test: `src/components/AgentPermissions.test.tsx` (nuovo, o estendere quello esistente se c'è)

**Interfaces:**
- Consumes: `answerPermissionRemote(agentId, requestId, decision: PermDecision)`.
- Produces: pulsante «Approva per questo task» che chiama `answer("task")`.

- [ ] **Step 1: Test che fallisce**

Il test renderizza `PermissionPrompt` con una richiesta in attesa e verifica:
- esiste un pulsante con testo «Approva per questo task»;
- cliccandolo chiama `answerPermissionRemote` con `"task"`.

- [ ] **Step 2: Eseguire il test e vederlo fallire**

Run: `npx vitest run src/components/AgentPermissions.test.tsx`
Expected: FAIL (pulsante assente).

- [ ] **Step 3: Implementare**

- `src/lib/permissions.ts`: `export type PermDecision = "once" | "always" | "task" | "deny";`
- `AgentPermissions.tsx`: tra «Approva una volta» e «Approva sempre» aggiungere il pulsante `<button disabled={busy} onClick={() => answer("task")} className="btn text-[11px]" title="Vale solo per questo task: i file di CI chiedono sempre">Approva per questo task</button>`, e portare la griglia da `grid-cols-3` a `grid-cols-2` (su due righe) per far stare il testo.

- [ ] **Step 4: Eseguire il test e vederlo passare**

Run: `npx vitest run src/components/AgentPermissions.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/lib/permissions.ts src/components/AgentPermissions.tsx src/components/AgentPermissions.test.tsx
git commit -m "feat(permessi): pulsante Approva per questo task"
```

---

### Task 5: Verifica finale

- [ ] **Step 1: Typecheck, lint, test**

Run: `npm run typecheck && npx eslint . && npx vitest run`
Expected: tutto verde. Se un test già esistente fallisce, riportare il nome e l'output, non dichiararlo passato.

- [ ] **Step 2: Riepilogo**

Riportare i comandi eseguiti e il loro esito reale. Non dichiarare il fix in produzione: serve la PR, il merge e il rilascio su Render.

---

## Note per la revisione

- Il design parla di «lista di percorsi approvati»; questo piano usa un flag `taskWide` che copre tutti i percorsi fuori scope tranne la CI. È la lettura di «coprili anche tu» data in chat. Il design va aggiornato di conseguenza al commit successivo.
