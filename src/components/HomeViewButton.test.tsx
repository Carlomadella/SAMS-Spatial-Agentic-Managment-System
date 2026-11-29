import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { HomeViewButton } from "./HomeViewButton";
import { useStore } from "../store/useStore";

describe("<HomeViewButton /> (collaudo 21/11, punto 6.2)", () => {
  beforeEach(() => {
    useStore.setState({ homeViewTick: 0, cameraFollow: true, selectedAgentId: "agent-blue" });
  });

  it("chiede alla scena di tornare alla vista d'insieme", () => {
    render(<HomeViewButton />);
    fireEvent.click(screen.getByRole("button", { name: "Vista d'insieme" }));
    expect(useStore.getState().homeViewTick).toBe(1);
  });

  it("smette di seguire l'agente, che resta selezionato", () => {
    render(<HomeViewButton />);
    fireEvent.click(screen.getByRole("button", { name: "Vista d'insieme" }));
    expect(useStore.getState().cameraFollow).toBe(false);
    expect(useStore.getState().selectedAgentId).toBe("agent-blue");
  });
});
