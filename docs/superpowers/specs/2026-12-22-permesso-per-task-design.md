# Permesso «Approva per questo task»

## Intento
Oggi «Approva sempre» resta salvato per sempre sull'agente, e «Approva una volta» vale per una sola chiamata. Chi supervisiona un task vuole una via di mezzo: approvare una volta per tutte le scritture di *quel* task, senza toccare l'agente né i task futuri.

## Obiettivi
- Nuova risposta `task` al riquadro del permesso.
- Vale solo per il task in corso: il database non cambia; alla fine del task non resta nulla.
- Copre il gruppo «Scrivere ed eliminare file» **anche fuori dai percorsi permessi** («Solo in»), nel task in corso. I percorsi vietati da «Mai» e i file ambigui continuano a chiedere (decisione del 22/12, in esecuzione).

## Non-obiettivi
- Non copre i file della CI (`.github/workflows/`): restano sempre da approvare a parte.
- Non cambia «Approva una volta» né «Approva sempre».
- Non cambia chi può decidere (solo chi ha avviato il task o l'owner).

## Vincoli
- La copia dei permessi è caricata a inizio task (`server/src/server.ts`, riga ~1808) e il motore la legge (`server/src/agentTools.ts`, `permissionGate`).
- Una ripresa o un nuovo task ricarica i permessi dal database: la scelta non sopravvive, ed è voluto.

## Approcci
- **A (scelto):** una risposta in più, `task`. Il server non la salva: aggiorna la copia del task in corso e imposta un flag `taskWide` sullo stesso contesto, che lascia cadere la regola «Solo in» per il resto del task.
- B: tabella di grant per task nel database. Scartato: serve una migrazione e una storia che non serve.
- C: memoria solo nel browser. Scartato: la regola sparisce con la pagina.

## Come (in breve)
1. `server/src/server.ts` (riga ~1855): accettare `task` oltre a `once`, `always`, `deny`; nessun `setPermission` per `task`.
2. `server/src/permissions.ts`: aggiungere `task` al tipo `PermDecision`.
3. `server/src/agentTools.ts` (`permissionGate`): con `task`, impostare il gruppo su `allow` e `taskWide` nel contesto del task; i file di workflow continuano a chiedere; i divieti «Mai» e i file ambigui continuano a chiedere.
4. `src/components/AgentPermissions.tsx`: pulsante «Approva per questo task» (terzo, tra «una volta» e «sempre»).
5. Test: il gate con `task` copre le scritture successive nello stesso task, non tocca il database, non copre i file di workflow, non copre i percorsi vietati.

## Lasciato al costruttore
- Nome esatto del pulsante e dei messaggi di log.
- Se la lista dei percorsi approvati per task va mostrata nella scheda del task (oggi no).
