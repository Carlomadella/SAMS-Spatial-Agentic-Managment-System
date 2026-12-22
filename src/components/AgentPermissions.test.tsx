import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PermissionPrompt } from "./AgentPermissions";
import { answerPermissionRemote, usePermissionRequests, type PermissionRequest } from "../lib/permissions";

vi.mock("../lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/permissions")>()),
  answerPermissionRemote: vi.fn(() => Promise.resolve()),
}));

const req: PermissionRequest = {
  id: "r1", agentId: "a", agentName: "Blue", group: "write", groupLabel: "Scrivere ed eliminare file",
  tool: "gh_write_file", detail: 'gh_write_file {"path":"README.md"}', since: 1,
};

afterEach(() => {
  usePermissionRequests.setState({ pending: {} });
  vi.clearAllMocks();
});

describe("PermissionPrompt — approva per questo task", () => {
  it("mostra il pulsante «Approva per questo task» e manda la risposta task", async () => {
    usePermissionRequests.setState({ pending: { a: req } });
    render(<PermissionPrompt agentId="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Approva per questo task" }));
    await waitFor(() => expect(answerPermissionRemote).toHaveBeenCalledWith("a", "r1", "task"));
  });
});
