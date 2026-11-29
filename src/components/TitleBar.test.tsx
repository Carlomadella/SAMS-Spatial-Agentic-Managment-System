import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TitleBar } from "./TitleBar";
import { useStore } from "../store/useStore";

describe("<TitleBar /> — il tour si rilancia dal «?» (collaudo 21/11, 6.1)", () => {
  beforeEach(() => {
    useStore.setState({ tourOpen: false });
  });

  it("il pulsante «Tour dell'interfaccia» apre il tour", () => {
    render(<TitleBar />);
    fireEvent.click(screen.getByRole("button", { name: "Tour dell'interfaccia" }));
    expect(useStore.getState().tourOpen).toBe(true);
  });
});
