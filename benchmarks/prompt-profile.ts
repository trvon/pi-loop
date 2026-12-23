interface Result {
  scenario: string;
  attempt: number;
  observed: string;
  choice: string;
  outcome: string;
  elapsedMs: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

function percentile(sorted: number[], p: number) {
  return sorted[Math.ceil(sorted.length * p) - 1];
}

/** Keep inspections distinct from both direct matches and execution failures. */
export function promptProfile(rows: Result[], requested: string, expected: number) {
  const keys = new Set(rows.map(row => `${row.scenario}/${row.attempt}`));
  if (!expected || rows.length !== expected || keys.size !== expected || rows.some(row => row.observed !== requested)) {
    throw new Error("Incomplete, duplicate or mismatched trial evidence");
  }
  const times = rows.map(row => row.elapsedMs).sort((a, b) => a - b);
  const total = (key: "input" | "output" | "cacheRead" | "cacheWrite") =>
    rows.every(row => Number.isFinite(row[key])) ? rows.reduce((sum, row) => sum + (row[key] ?? 0), 0) : null;
  const inspections = new Set(["LoopList", "TaskList", "TaskGet", "MonitorList", "OrchestrationGet", "read", "LoopHelp"]);
  const outcomes: Record<string, number> = {};
  for (const row of rows) {
    const label = row.outcome === "other-choice" && inspections.has(row.choice) ? "inspect-first" : row.outcome;
    outcomes[label] = (outcomes[label] ?? 0) + 1;
  }
  return {
    requested, trials: rows.length, outcomes, medianMs: percentile(times, 0.5), p90Ms: percentile(times, 0.9),
    tokens: { input: total("input"), output: total("output"), cacheRead: total("cacheRead"), cacheWrite: total("cacheWrite") },
  };
}
