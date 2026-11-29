import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { LeftArea } from "./LeftArea";
import { useStore } from "../store/useStore";

describe("<LeftArea /> — una sola barra di navigazione sul telefono (collaudo 21/11, 6.5)", () => {
  beforeEach(() => {
    useStore.setState({ leftOpen: false, activity: "explorer" });
  });

  it("computer: la colonna di icone c'è sempre, anche a pannello chiuso", () => {
    render(<LeftArea isMobile={false} />);
    expect(screen.getByRole("button", { name: "Cerca" })).toBeTruthy();
  });

  it("telefono a pannello chiuso: niente colonna di icone (c'è già la barra in basso)", () => {
    render(<LeftArea isMobile />);
    expect(screen.queryByRole("button", { name: "Cerca" })).toBeNull();
  });

  it("telefono a pannello aperto: le quattro viste sono nel pannello", () => {
    useStore.setState({ leftOpen: true });
    render(<LeftArea isMobile />);
    for (const name of ["Esplora risorse", "Cerca", "Controllo sorgente", "CAD spaziale"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });
});
