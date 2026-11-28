import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("../lib/backend", () => ({
  fetchFile: vi.fn(async () => ({ content: "riga 1\nriga 2" })),
}));

const { StagedFileDiff } = await import("./StagedFileDiff");

// Doc «Strumenti degli agenti» 28/11, D2.2: un file che l'agente vuole eliminare deve
// essere riconoscibile a colpo d'occhio prima di approvare.
describe("StagedFileDiff", () => {
  it("segna i file da eliminare", async () => {
    render(<StagedFileDiff file={{ path: "src/vecchio.ts", content: "", message: "m", delete: true }} />);
    expect(screen.getByText("da eliminare")).toBeTruthy();
    expect(await screen.findByText("−2")).toBeTruthy();
  });

  it("un file scritto non ha l'etichetta", () => {
    render(<StagedFileDiff file={{ path: "src/a.ts", content: "x", message: "m" }} />);
    expect(screen.queryByText("da eliminare")).toBeNull();
  });
});
