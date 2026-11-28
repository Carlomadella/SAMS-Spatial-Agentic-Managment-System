import { describe, expect, it } from "vitest";
import { queueBoard } from "./sceneDisplays";
import type { Agent } from "../types";

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: "agent-blue",
    name: "Blu",
    color: "blue",
    model: "test",
    role: "Dev",
    instructions: "",
    status: "idle",
    position: [0, 0],
    target: null,
    task: null,
    taskQueue: [],
    energy: 100,
    mood: "happy",
    ...over,
  };
}

describe("queueBoard", () => {
  it("collects queued tasks across agents in order, capped", () => {
    const a = agent({ id: "agent-blue", name: "Blu", taskQueue: [{ title: "t1", branch: "b" }, { title: "t2", branch: "b" }] });
    const b = agent({ id: "agent-green", name: "Verde", color: "green", taskQueue: [{ title: "t3", branch: "b" }] });
    const rows = queueBoard([a, b]);
    expect(rows.map((r) => r.title)).toEqual(["t1", "t2", "t3"]);
    expect(rows[2]).toMatchObject({ agentName: "Verde", color: "green" });
  });

  it("respects the max cap", () => {
    const a = agent({ taskQueue: [1, 2, 3, 4].map((n) => ({ title: `t${n}`, branch: "b" })) });
    expect(queueBoard([a], 2)).toHaveLength(2);
  });

  it("returns an empty list when no queues", () => {
    expect(queueBoard([agent()])).toEqual([]);
  });
});
