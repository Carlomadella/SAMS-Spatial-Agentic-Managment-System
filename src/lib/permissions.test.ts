import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerPermissionRemote, changeNote, notePermissionEvent, refreshPendingPermissions, usePermissionRequests } from "./permissions";

beforeEach(() => usePermissionRequests.setState({ pending: {} }));
afterEach(() => vi.unstubAllGlobals());

describe("permessi — richieste dallo stream", () => {
  it("una richiesta compare e sparisce quando si chiude", () => {
    notePermissionEvent({ agentId: "a", agentName: "Blue", permissionRequest: { id: "r", group: "read", groupLabel: "Leggere", tool: "gh_read_file", detail: "gh_read_file: x", since: 1 } });
    expect(usePermissionRequests.getState().pending.a).toMatchObject({ agentName: "Blue", group: "read" });
    notePermissionEvent({ agentId: "a", permissionRequest: null });
    expect(usePermissionRequests.getState().pending.a).toBeUndefined();
  });

  it("gli eventi senza il campo non toccano nulla", () => {
    notePermissionEvent({ agentId: "a", agentName: "Blue", permissionRequest: { id: "r", group: "web", groupLabel: "Web", tool: "web_fetch", detail: "", since: 1 } });
    notePermissionEvent({ agentId: "a" });
    expect(usePermissionRequests.getState().pending.a?.group).toBe("web");
  });

  it("la risposta a una richiesta non cancella quella nuova arrivata intanto dallo stream", async () => {
    const req = (id: string) => ({ id, group: "read", groupLabel: "Leggere", tool: "gh_read_file", detail: id, since: 1 });
    notePermissionEvent({ agentId: "a", agentName: "Blue", permissionRequest: req("r1") });
    let respond!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((ok) => (respond = ok))));
    const answering = answerPermissionRemote("a", "r1", "once");
    // mentre la risposta è in viaggio: il server chiude r1 e l'agente chiede di nuovo
    notePermissionEvent({ agentId: "a", permissionRequest: null });
    notePermissionEvent({ agentId: "a", agentName: "Blue", permissionRequest: req("r2") });
    respond(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await answering;
    expect(usePermissionRequests.getState().pending.a?.id).toBe("r2");
  });

  it("l'elenco dal server arrivato in ritardo non cancella una richiesta più nuova dello stream", async () => {
    let respond!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((ok) => (respond = ok))));
    const refreshing = refreshPendingPermissions();
    // la richiesta arriva dallo stream dopo che il server ha già preparato l'elenco (vuoto)
    notePermissionEvent({ agentId: "a", agentName: "Blue", permissionRequest: { id: "r2", group: "read", groupLabel: "Leggere", tool: "gh_read_file", detail: "", since: 2 } });
    respond(new Response("[]", { status: 200 }));
    await refreshing;
    expect(usePermissionRequests.getState().pending.a?.id).toBe("r2");
  });

  it("l'elenco dal server vale per gli agenti senza eventi nel frattempo", async () => {
    notePermissionEvent({ agentId: "vecchio", agentName: "X", permissionRequest: { id: "r0", group: "web", groupLabel: "Web", tool: "web_fetch", detail: "", since: 1 } });
    const server = [{ id: "s1", agentId: "b", agentName: "Green", group: "write", groupLabel: "Scrivere", tool: "gh_write_files", detail: "", since: 3 }];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(server), { status: 200 })));
    await refreshPendingPermissions();
    const p = usePermissionRequests.getState().pending;
    expect(p.b?.id).toBe("s1");
    expect(p.vecchio).toBeUndefined();
  });

  it("dice chi ha cambiato un gruppo", () => {
    expect(changeNote(undefined)).toMatch(/default/);
    expect(changeNote({ group: "read", mode: "allow", updatedBy: "Carlo (owner)", updatedAt: 0 })).toMatch(/^Consentito — scelto da Carlo \(owner\)/);
  });
});
