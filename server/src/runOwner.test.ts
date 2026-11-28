import { describe, expect, it } from "vitest";
import { currentRunUser, runAsUser } from "./runOwner";

describe("runOwner", () => {
  it("fuori da un task non c'è nessuno", () => {
    expect(currentRunUser()).toBe("");
  });

  it("dentro un task è l'account di chi l'ha avviato, anche dopo un await", async () => {
    const seen = await runAsUser("u-anna", async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentRunUser();
    });
    expect(seen).toBe("u-anna");
    expect(currentRunUser()).toBe("");
  });

  it("due task in parallelo non si mescolano", async () => {
    const [a, b] = await Promise.all([
      runAsUser("u-a", async () => { await new Promise((r) => setTimeout(r, 5)); return currentRunUser(); }),
      runAsUser("u-b", async () => currentRunUser()),
    ]);
    expect([a, b]).toEqual(["u-a", "u-b"]);
  });
});
