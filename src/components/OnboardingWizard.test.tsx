import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { OnboardingWizard } from "./OnboardingWizard";
import { useStore } from "../store/useStore";

/** Apre il secondo passo ("Come iniziare") e ne restituisce il testo. */
function secondStep(): string {
  render(<OnboardingWizard />);
  fireEvent.click(screen.getByText("Avanti"));
  return screen.getByRole("dialog").textContent ?? "";
}

describe("<OnboardingWizard /> — passi giusti per chi entra", () => {
  beforeEach(() => {
    localStorage.clear();
    useStore.setState({ viewerRole: "owner", backendOnline: true, runtimeReady: false, settingsOpen: false, toolsReady: null, githubAccount: null });
  });

  it("non promette un provider gratuito né parla di porte", () => {
    const text = secondStep();
    expect(text).not.toMatch(/gratuit/i);
    expect(text).not.toContain("8787");
  });

  it("owner con il motore da configurare: lo manda al Motore AI", () => {
    const text = secondStep();
    expect(text).toContain("Motore AI");
    fireEvent.click(screen.getByText("Apri impostazioni"));
    expect(useStore.getState().settingsOpen).toBe(true);
  });

  it("viewer: niente impostazioni da aprire né task da assegnare", () => {
    useStore.setState({ viewerRole: "viewer" });
    const text = secondStep();
    expect(text).not.toContain("Assegna");
    expect(text).toContain("proprietario");
    expect(screen.queryByText("Apri impostazioni")).toBeNull();
    fireEvent.click(screen.getByText("Inizia"));
    expect(useStore.getState().settingsOpen).toBe(false);
  });

  it("runtime pronto: niente passo di configurazione", () => {
    useStore.setState({ runtimeReady: true });
    const text = secondStep();
    expect(text).not.toContain("Motore AI");
    expect(text).toContain("Assegna il primo task");
    expect(screen.getByText("Inizia")).toBeTruthy();
  });

  it("runtime che non risponde: lo dice, senza comandi da terminale", () => {
    useStore.setState({ backendOnline: false });
    const text = secondStep();
    expect(text).toMatch(/non risponde/);
  });

  it("motore pronto ma GitHub dell'utente da collegare: passo «Collega GitHub» e apre Il tuo GitHub", () => {
    useStore.setState({
      runtimeReady: true,
      viewerRole: "editor",
      githubAccount: { enabled: true, signedIn: true, connected: false, login: "", repo: "", baseBranch: "" },
    });
    const text = secondStep();
    expect(text).toContain("Collega GitHub");
    expect(text).toContain("Il tuo GitHub");
    fireEvent.click(screen.getByText("Apri impostazioni"));
    expect(useStore.getState().settingsOpen).toBe(true);
    expect(useStore.getState().settingsSection).toBe("github");
  });

  it("strumenti pronti: nessun passo GitHub", () => {
    useStore.setState({ runtimeReady: true, toolsReady: true });
    expect(secondStep()).not.toContain("Collega GitHub");
  });
});

describe("<OnboardingWizard /> — un solo flusso con il tour facoltativo (collaudo 21/11, 6.1)", () => {
  beforeEach(() => {
    localStorage.clear();
    useStore.setState({ viewerRole: "owner", backendOnline: true, runtimeReady: true, settingsOpen: false, toolsReady: null, githubAccount: null, tourOpen: false });
  });

  it("alla fine chiede se fare il giro: «Sì» chiude il benvenuto e apre il tour", () => {
    secondStep();
    expect(screen.getByText(/giro dell'interfaccia/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Sì, fammi fare il giro/ }));
    expect(useStore.getState().tourOpen).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(localStorage.getItem("sams.welcomed")).toBe("1");
  });

  it("«Inizia» chiude il benvenuto senza far partire il tour", () => {
    secondStep();
    fireEvent.click(screen.getByText("Inizia"));
    expect(useStore.getState().tourOpen).toBe(false);
  });
});
