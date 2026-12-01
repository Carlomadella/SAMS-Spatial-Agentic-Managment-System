# Commenti tra agenti (Parte 2) — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** gli agenti leggono sempre, all'avvio del task, i commenti lasciati sulla PR del loro branch dagli altri agenti; per riconoscerli SAMS firma i commenti degli agenti.

**Spec:** `docs/superpowers/specs/2026-12-01-domanda-a-un-collega-design.md`, sezione «Parte 2» (sul branch `feat/domanda-a-un-collega`, PR #85).

## Global Constraints

- Branch `feat/commenti-tra-agenti`. Testi in italiano.
- Firma: riga finale `— <nome agente> (agente SAMS)`, separata da una riga vuota; mai doppia.
- Nel primo messaggio: commenti di **altri** agenti (firma diversa dalla propria), solo autori fidati (`TRUSTED_ASSOCIATIONS`), più recenti prima, massimo **10** commenti e **6000** caratteri, intestazione `Commenti degli altri agenti sulla PR #N`.
- Un errore nel leggere i commenti non ferma mai il task.

## Review Focus

1. Commento di un utente esterno al repository che imita la firma: escluso (non fidato) — test in Task 1.
2. Branch senza PR aperta o API in errore: nessun testo, il task parte — test in Task 2.
3. Commenti lunghissimi: il totale resta entro 6000 caratteri — test in Task 1.

### Task 1: firma e riconoscimento (github.ts)

- Produces: `signAgentComment(body: string, agentName: string): string`; `agentOfComment(body: string): string | null`; `otherAgentsCommentsPrompt(prNumber: number, comments: PrComment[], selfName: string): string` ("" se nessuno).
- [ ] Test rossi in `github.agentComments.test.ts`: firma aggiunta una volta sola; `agentOfComment` legge il nome; prompt con soli altri agenti fidati, più recenti prima, max 10, ≤ 6000 caratteri, vuoto se nessuno.
- [ ] Implementare; test verdi; commit.

### Task 2: uso negli strumenti e all'avvio

- Modify: `agentTools.ts` (`gh_comment_pr`, `gh_comment_issue` firmano con `ctx.agentName`), `github.ts` (`agentCommentsForBranch(branch: string, selfName: string): Promise<string>`: PR aperta del branch → commenti issue + revisioni + righe → `otherAgentsCommentsPrompt`; errori → ""), `server.ts` (in `launchTask`, dentro il contesto GitHub del task, prima del runner: aggiungere il testo a `body.extraContext`).
- [ ] Test rossi: `executeTool("gh_comment_pr")` manda il corpo firmato (fetch finto); `agentCommentsForBranch` con fetch finto: PR trovata → testo; nessuna PR → ""; errore 500 → "".
- [ ] Implementare; suite del server, typecheck, lint; commit, push, PR.
