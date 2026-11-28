import { AsyncLocalStorage } from "node:async_hooks";

// L'account SAMS di chi ha avviato il task in corso, per tutto l'albero asincrono del task.
// Serve a ricordare, insieme al lavoro messo in attesa (pendingBuffer), di chi è il GitHub
// con cui quel lavoro verrà committato: con il GitHub per utente lo approva solo quella
// persona, o l'owner (revisione 28/11). "" = nessun account (token statici, coda del server).

const store = new AsyncLocalStorage<string>();

/** Esegue `fn` come task avviato da `userId`. */
export function runAsUser<T>(userId: string, fn: () => T): T {
  return store.run(userId, fn);
}

/** L'account di chi ha avviato il task in corso, o "" fuori da un task. */
export function currentRunUser(): string {
  return store.getStore() ?? "";
}
