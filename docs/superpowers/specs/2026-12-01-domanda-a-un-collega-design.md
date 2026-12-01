# Domanda a un collega e commenti tra agenti — design

Data: 01/12/2026 · Decisioni: doc Drive «SAMS · Agenti che si parlano tra loro (decisione)»
(id 1ihV_6_mxU4K_8fyLMGHZWcaFYPaNM9qeVTHKAvnReQg), compilato dall'utente il 01/12; scelta del
modo di risposta (mini-task di sola lettura) in chat lo stesso giorno.

## Perché

Nella simulazione sim-prenota-sale Sim-Collaudatore deve correggere errori di build in file
scritti prima da Sim-Dev. Oggi un agente può solo passare il lavoro (`relay_task`, a senso
unico, eseguito dalla pagina aperta nel browser) o scrivere un commento sulla PR che nessuno
legge se non gli viene detto. L'utente vuole che chi ha in mano il lavoro possa **chiedere** a
chi ha scritto quei file e ricevere la risposta, per arrivare prima alla correzione giusta.

## Obiettivi

1. **Parte 1 — strumento `ask_agent`**: un agente fa una domanda a un compagno di Squadra e
   riceve la risposta come risultato dello strumento, nello stesso task.
2. **Parte 2 — commenti tra agenti**: gli agenti leggono **sempre** i commenti lasciati sulla
   PR dagli altri agenti; per riconoscerli, SAMS firma i commenti degli agenti.

Due branch separati (regola «un branch per task»): `feat/domanda-a-un-collega` e
`feat/commenti-tra-agenti`.

## Non obiettivi / anti-obiettivi

- Niente bacheca della squadra (opzione B) né agente intermediario (opzione E): si valutano
  dopo, se `ask_agent` consuma troppe richieste.
- Il collega che risponde **non scrive** niente (né file, né commenti, né relay) e **non fa
  domande a sua volta**: niente catene né giri infiniti.
- Fallimento anche se «funziona»: se la risposta del collega è inventata senza leggere i file
  (problema del 22/11), o se le domande esauriscono la quota OpenRouter della giornata.
- Nessun limite o comportamento legato al **ruolo** degli agenti (regola dell'utente): conta
  solo la Squadra.

## Vincoli

- OpenRouter gratuito: ~50 richieste al giorno in tutto. Ogni domanda costa da 2 a 5 richieste.
- Cinque cicli di provider separati (`agent.ts` Gemini, `groq.ts`, `openrouter.ts`,
  `openai.ts`, `sessions.ts`), con la catena di riserva tra provider: la risposta deve
  funzionare con qualunque provider attivo.
- Tutto sul **server**: deve funzionare anche senza pagine aperte (Render, simulazione).
- Su GitHub tutti gli agenti scrivono con lo stesso account (es. MadKid8).

## Approcci considerati (modo di rispondere)

1. **Mini-task di sola lettura — scelto dall'utente.** Il collega riceve la domanda, le sue
   istruzioni e i riassunti dei suoi task passati su quei file; può leggere file, PR e CI per
   al massimo 4 passi, poi risponde. 2–5 richieste a domanda; risposta verificata sul codice.
2. Risposta in un colpo solo (1 richiesta, senza strumenti): più economica ma rischia di
   rispondere a memoria. Scartata.
(Le opzioni B/C/D/E del doc riguardano il canale, non il modo: vedi doc Drive.)

## Parte 1 — `ask_agent`

### Strumento

`ask_agent { question: string, target?: string, files?: string[] }`

- `question`: la domanda (obbligatoria).
- `target`: nome del collega. Se vuoto, SAMS lo sceglie da `files` (sotto).
- `files`: percorsi su cui verte la domanda; servono a scegliere il collega e vanno nel suo
  contesto.
- Le liste si leggono con `listArg` (accetta anche testo JSON, PR #84).

### Chi può chiedere a chi (D3 = b, spegnibile)

- Solo tra agenti **della stessa Squadra** (campo `squad` del mondo, non vuoto, confronto
  senza maiuscole/spazi), non cancellati (`deleted`), diversi da chi chiede.
- Nuovo gruppo di permessi **`colleagues`** «Chiedere ai colleghi» con lo strumento
  `ask_agent`. È l'unico gruppo il cui modo **predefinito è Consentito** (vale anche per gli
  agenti esistenti senza riga salvata); dalla scheda dei permessi dell'agente si mette su
  Chiedi prima o Spento come gli altri. Per farlo: default per gruppo in `PERM_GROUPS`
  (es. campo `defaultMode`), usato da `defaultPermissions()` e `loadPermissions()`.
- Lo strumento è offerto solo se il gruppo non è spento **e** l'agente ha almeno un compagno di
  Squadra vivo. Se `target` non è nella Squadra: `ERRORE` con l'elenco dei compagni.

### Scelta del collega da `files` (storico dei task, scelta dell'utente)

Dagli eventi dei task (`task_events` con le righe `write <percorso>` e
`write atomico: a, b, …`, uniti a `tasks.agent_id`) si prende il compagno di Squadra che ha
scritto **più di recente** uno dei file indicati. Nessuno → `ERRORE` che chiede di indicare
`target` ed elenca i compagni.

### Collega occupato (D2 = a)

- Se il collega ha un task in corso (`currentRun`) o sta già rispondendo a un'altra domanda,
  la domanda **aspetta** fino a 5 minuti (controllo ogni ~5 s, senza consumare passi né
  richieste); passato il tempo: risultato «occupato, riprova più tardi o continua da solo».
- L'attesa si interrompe se il task di chi chiede viene annullato (`throwIfCancelled`).
- Mentre risponde, il collega è **occupato** (`beginRun` con titolo «Risponde a <nome>:
  <domanda>»): `/api/assign` e la coda non gli danno altri task; a fine risposta `endRun`.

### La risposta (mini-task)

- Gira **dentro il contesto di chi chiede**: stesso GitHub, stessa repo, e le letture vanno sul
  **branch del task di chi chiede** (lì ci sono le modifiche di cui si parla).
- Usa il provider attivo con la catena di riserva, come un task normale, ma con:
  - prompt di sistema del collega (le sue istruzioni in cima, come `composeSystem`) più una
    regola: «Rispondi alla domanda di <chi chiede>. Leggi i file prima di affermare qualcosa.
    Non puoi scrivere. Chiama done con la risposta.»;
  - strumenti: solo il gruppo **Leggere** (rispettando i permessi del collega: se per lui
    Leggere è Spento, risponde senza leggere; se è Chiedi prima, le richieste di permesso
    arrivano come per un task normale) più `done`. Niente `announce_plan`, niente scrittura,
    commenti, relay, web, MCP, `ask_agent`;
  - **massimo 4 passi**; all'ultimo solo `done`; se non chiude, la risposta è il testo del
    turno di chiusura (come `recordPartial`);
  - primo messaggio: la domanda, chi la fa, il branch, i `files`, e i riassunti degli ultimi
    3 task del collega che hanno scritto quei file (dallo storico).
- Niente `finalizeTask`: nessuna PR, nessun commit, nessun riassunto di task nello storico del
  collega oltre agli eventi.
- Richieste e token contano per il **collega** (`noteRequest(collega)`) e per il suo tetto
  giornaliero: se il tetto è raggiunto, risposta subito «tetto raggiunto», senza chiamare il
  modello.
- Implementazione suggerita (scelta del builder): un parametro «modo risposta» nei cicli dei
  provider (`AssignBody` con `answer?: { from: string; question: string; maxSteps: number }`)
  che filtra gli strumenti, cambia il limite di passi e salta `finalizeTask`, restituendo il
  testo; `ask_agent` chiama il runner del provider attivo e aspetta la promessa.

### Limite (D4 = 3)

Al massimo **3 domande per task** (contatore nel `ToolContext`). La quarta riceve «hai già
fatto 3 domande in questo task: continua da solo». **Conta ogni domanda vera**, anche se
finisce in «occupato» o in errore (revisione del 01/12: altrimenti il modello potrebbe
aspettare 5 minuti a ogni passo).

### Dopo la revisione del 01/12

- **Tempo massimo della risposta: 5 minuti.** Le richieste di permesso del collega (es.
  Leggere su «Chiedi prima») possono durare 30 minuti: passato il tempo chi chiede riparte
  («non ha risposto entro 5 minuti»), il collega viene fermato e resta occupato finché il suo
  ciclo non si ferma davvero.
- **Annullamento**: se viene annullato chi chiede, si ferma subito anche il collega; se viene
  fermato il collega, chi chiede riceve un errore e continua (non viene annullato).
- **Stato del collega**: dopo la risposta torna quello di prima (es. in attesa di
  approvazione), non sempre «inattivo».
- **Domande incrociate**: se A aspetta B e B chiede ad A, B riceve subito «ti sta già facendo
  una domanda» invece di aspettare 5 minuti.
- Limite noto: il collega legge il branch di chi chiede; le scritture di chi chiede ancora in
  attesa di approvazione non ci sono ancora.

### Cosa si vede

- Log di chi chiede: `❓ Chiede a Sim-Dev: <domanda>` e poi `💬 Risposta di Sim-Dev: <inizio>`.
- Log del collega (eventi col suo `agentId`): stato «working» con il titolo della risposta, le
  letture, poi `💬 Ha risposto a Sim-Collaudatore` e ritorno a «idle». Gli eventi del
  collega finiscono nello storico solo come eventi (nessun task nuovo nella lista).
- Il fumetto nella stanza, se esiste già un evento adatto per le chiacchiere: scelta del
  builder; altrimenti basta il log.
- Prompt di sistema di chi chiede: una riga «Se sei bloccato su file scritti da un compagno di
  Squadra, puoi chiedergli con ask_agent (max 3 domande)», solo quando lo strumento è offerto.

## Parte 2 — commenti tra agenti

- **Firma**: `gh_comment_pr` e `gh_comment_issue` aggiungono in fondo una riga fissa
  `— <nome agente> (agente SAMS)` (formato esatto: scelta del builder, ma riconoscibile da
  un'espressione regolare).
- **Lettura automatica**: quando parte un task il cui branch ha una PR aperta, SAMS mette nel
  primo messaggio (come già fa con i commenti del task, `extraContext`) i commenti di quella
  PR scritti da **altri agenti** (riconosciuti dalla firma, autori fidati come oggi), più
  recenti per primi, al massimo ~10 commenti / ~6000 caratteri, con un'intestazione «Commenti
  degli altri agenti sulla PR #N». I commenti di persone restano letti come oggi con
  `gh_read_pr`.
- Vale per tutti i task, anche quelli che non nominano la PR.

## Lasciato al builder

Struttura interna del «modo risposta» nei cinque cicli, nomi dei file/moduli nuovi, formato
della firma, presentazione del fumetto, test (TDD obbligatorio: ogni regola sopra ha almeno un
test, compreso il caso Squadra diversa, tetto, attesa annullata, limite di 3, lettura sul
branch di chi chiede).

## Verifica in simulazione

Dopo merge e deploy: task a Sim-Collaudatore sugli errori di build della PR #3, con la frase
«se ti serve, chiedi a chi ha scritto i file»; controllare che chieda a Sim-Dev, che Sim-Dev
legga i file sul branch e che la risposta sia corretta; contare le richieste consumate.
