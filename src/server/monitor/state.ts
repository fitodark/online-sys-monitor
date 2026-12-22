import type { RawStatus } from "../probe.ts";
import type { SystemStatus } from "../systems/repo.ts";

export type IncidentAction = "none" | "open" | "close" | "switch" | "touch";

export type MonitorState = { status: SystemStatus; consecutiveFailures: number };

export type NextState = MonitorState & { incident: IncidentAction };

/**
 * The state machine of the engine, as a pure function. `consecutiveFailures` counts non-UP results
 * in a row. A healthy system (UNKNOWN or UP) only changes once that count reaches the threshold; a
 * failing one (DOWN or DEGRADED) follows the raw result at once, because it already crossed it.
 */
export function nextState(prev: MonitorState, raw: RawStatus, threshold: number): NextState {
  if (raw === "UP") return { status: "UP", consecutiveFailures: 0, incident: "close" };

  const consecutiveFailures = prev.consecutiveFailures + 1;
  if (prev.status === "DOWN" || prev.status === "DEGRADED") {
    return prev.status === raw
      ? { status: prev.status, consecutiveFailures, incident: "touch" }
      : { status: raw, consecutiveFailures, incident: "switch" };
  }
  // UNKNOWN, UP, or PAUSED (never probed, see recordCheck): treated as healthy.
  return consecutiveFailures >= threshold
    ? { status: raw, consecutiveFailures, incident: "open" }
    : { status: prev.status, consecutiveFailures, incident: "none" };
}
