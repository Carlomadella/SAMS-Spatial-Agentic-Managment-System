import type { Agent, AgentColor } from "../types";

// ---------------------------------------------------------------------------
// Pure helpers that turn live agent state into what the 3D furniture "shows":
//   • the studio desk monitor → the file the working agent is writing
//   • the media wall (TV)      → the queue of tasks waiting across all agents
// Kept pure (no three.js) so they can be unit-tested.
// ---------------------------------------------------------------------------

export interface QueueRow {
  agentId: string;
  agentName: string;
  color: AgentColor;
  title: string;
}

/**
 * The "up next" board for the media wall: every queued task across all agents,
 * in agent order, capped at `max` rows.
 */
export function queueBoard(agents: Agent[], max = 6): QueueRow[] {
  const rows: QueueRow[] = [];
  for (const a of agents) {
    for (const q of a.taskQueue ?? []) {
      rows.push({ agentId: a.id, agentName: a.name, color: a.color, title: q.title });
      if (rows.length >= max) return rows;
    }
  }
  return rows;
}
