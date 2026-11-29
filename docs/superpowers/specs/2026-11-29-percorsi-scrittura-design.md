# Percorsi di scrittura per agente — design

29/11/2026. Collaudo del 21/11, punto 3B: la parte rimasta («può scrivere solo in certe cartelle, solo file di test»).

## Perché

Al collaudo del 21/11 green-agent, creato dal preimpostato «Tester» con la regola «scrivi solo file di test», ha modificato il README. Le regole scritte nelle istruzioni sono una richiesta al modello, non una garanzia. I permessi per gruppo (#54, #64) dicono **se** un agente può scrivere, ma non **dove**. Serve che sia il server a far rispettare il dove, scelto dall'utente agente per agente. Niente regole legate al ruolo: decide chi usa SAMS.

## Obiettivi

- Per ogni agente, due elenchi di percorsi:
  - **Solo in questi percorsi** (vuoto = ovunque);
  - **Mai in questi percorsi**.
- I percorsi si scrivono a mano (una riga ciascuno), si aggiungono con pulsanti pronti, oppure **si scelgono dalla lista completa dei file e delle cartelle della repo** (scelta dell'utente).
- Quando l'agente vuole scrivere o eliminare un file fuori dai percorsi permessi, o in un percorso vietato, **chiede prima** (scelta dell'utente): arriva la solita richiesta di permesso, che si concede una volta o si nega.
- Vale subito, anche per un task già in corso.

## Fuori dagli obiettivi

- Limiti sulla **lettura** dei file.
- Segnalare nel pannello «Da approvare» i file fuori percorso (opzione C del doc del 21/11): si può aggiungere dopo.
- Limiti diversi per branch o per repo: l'elenco vale per l'agente, su qualunque repo lavori.

## Da evitare (sarebbe un fallimento anche se funziona)

- Che un percorso scritto male faccia passare tutto: nel dubbio si chiede.
- Che un elenco vuoto o non leggibile dal database blocchi o apra tutto in silenzio: se la lettura fallisce si chiede per ogni scrittura, come già fanno i permessi («mai tutto consentito»).
- Domande doppie: con l'approvazione obbligatoria attiva i file vanno già in «Da approvare», quindi non si chiede di nuovo (stessa regola dei file della CI).

## Approcci considerati

1. **Elenco libero con scorciatoie (scelto dall'utente).** Una riga per percorso, con `*` e `**`, più pulsanti con elenchi pronti e la scelta dalla repo. Copre ogni linguaggio e ogni caso. Chi non conosce gli asterischi usa i pulsanti o la lista.
2. **Solo scelte fisse** (Ovunque / Solo test / Solo documentazione). Più semplice, ma non permette di dire «solo `src/api/`» e deve indovinare le convenzioni di ogni linguaggio. Scartato.

## Come funziona (deciso)

### Formato dei percorsi

Ogni riga è uno di questi:

- `cartella/`: tutto quello che c'è dentro, a ogni livello (`docs/` copre `docs/a.md` e `docs/x/y.md`);
- un percorso con `*` o `**`: `*` = qualunque nome dentro un livello, `**` = qualunque numero di cartelle, anche zero (`**/*.md` copre `README.md` e `docs/a.md`);
- un percorso esatto: `README.md`, `src/app.ts`.

I percorsi si confrontano dopo la stessa normalizzazione del commit (`safeTreePath`: niente segmenti vuoti né `.`), con maiuscole e minuscole distinte, come git. Le righe vuote e gli spazi ai lati si ignorano. Massimo 50 righe per elenco, 200 caratteri per riga.

### Regola

Un file è **fuori percorso** se:
- corrisponde ad almeno una riga di «Mai», **oppure**
- «Solo in» non è vuoto e il file non corrisponde a nessuna sua riga.

«Mai» vince su «Solo in».

### Dove si controlla

In `permissionGate` (`server/src/agentTools.ts`), per il gruppo «Scrivere ed eliminare file» (`gh_write_file`, `gh_write_files`, `gh_delete_files`), usando i percorsi già estratti da `pathsOfWrite`:

- gruppo **Spento**: invariato (rifiutato);
- gruppo **Consentito** o **Chiedi prima**, senza approvazione obbligatoria, con almeno un file fuori percorso: si chiede, con etichetta «Fuori dai percorsi permessi» e nel dettaglio i file fuori percorso;
- con approvazione obbligatoria attiva: non si chiede (i file vanno in «Da approvare»);
- **«Approva sempre»** su una richiesta fuori percorso: mette il gruppo su Consentito ma **non** toglie i limiti; il prossimo file fuori percorso chiede di nuovo (come i file della CI).

### Dove si salva

Nuova tabella sul server, SQLite e MySQL/TiDB, accanto a `agent_permissions`: per agente, i due elenchi, chi li ha cambiati e quando. All'avvio del task si leggono insieme ai permessi. Una modifica vale subito anche per il task in corso (come `noteLiveMode`). Quando si elimina l'agente si cancellano anche i suoi percorsi (come `deleteVersions`).

### API

- `GET /api/permissions/:agentId` restituisce anche `writeScope: { allow, deny, updatedBy, updatedAt }`;
- `POST /api/permissions/:agentId/scope` (owner ed editor, registrando chi) salva i due elenchi, dopo la validazione (righe, lunghezza, niente `..`).

### Interfaccia

Nella scheda dell'agente, nel riquadro dei permessi, sotto «Scrivere ed eliminare file»:

```
Scrivere ed eliminare file   [Consentito | Chiedi prima | Spento]
  Solo in questi percorsi (vuoto = ovunque)
  ┌──────────────────────────────┐
  │ docs/                        │
  └──────────────────────────────┘
  Mai in questi percorsi
  ┌──────────────────────────────┐
  │ README.md                    │
  └──────────────────────────────┘
  [Solo file di test] [Solo documentazione] [Scegli dalla repo…]
  Cambiato da Carlo, 29/11 21:40                         [Salva]
```

- **Scegli dalla repo…** apre una finestra con l'elenco completo di file e cartelle della repo (lo stesso albero di «Esplora risorse», `/api/repo/tree`), con una casella di ricerca e una casella da spuntare per riga. In alto si sceglie a quale elenco aggiungere («Solo in» / «Mai»). Una cartella si aggiunge come `cartella/`. Se l'albero è troncato (repo molto grande) lo dice. Se la repo non è raggiungibile lo dice, e il campo resta scrivibile a mano.
- **Solo file di test** riempie «Solo in» con: `**/*.test.*`, `**/*.spec.*`, `**/test/**`, `**/tests/**`, `**/__tests__/**`.
- **Solo documentazione** riempie «Solo in» con: `docs/`, `**/*.md`.
- Chi ha la sola lettura vede gli elenchi ma non può cambiarli (come i permessi).

### Istruzioni all'agente

Nel prompt di sistema, se ci sono limiti: una riga «Puoi scrivere solo in: …; mai in: …. Fuori da questi percorsi devi chiedere il permesso». Così l'agente evita richieste inutili.

### Preimpostati

Creando un agente da «Autore di test» o da «Documentatore», la finestra «Nuovo agente» propone il limite corrispondente (modificabile). Si salva sul server appena l'agente è creato, se il runtime è collegato. Gli altri preimpostati partono senza limiti.

## Lasciato a chi costruisce

- Nomi di file, funzioni e tabella; la forma esatta dell'etichetta e del dettaglio della richiesta.
- L'aspetto della finestra «Scegli dalla repo…», purché rispetti quanto sopra.
- Se il confronto dei percorsi usa una libreria o una funzione scritta qui (preferita: funzione propria piccola e testata, niente dipendenze nuove).
