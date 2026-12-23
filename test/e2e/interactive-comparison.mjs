import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inventory, prompts } from "./interactive-cases.mjs";

const cases = ["declining", "rising", ...Object.keys(prompts)];
const matches = new Set(["matched", "matched-with-preflight", "matched-with-wake-inspection"]);

function summarize(rows) {
  const times = rows.map(row => row.elapsedMs).sort((a, b) => a - b);
  const total = key => rows.every(row => Number.isFinite(row.tokens?.[key]))
    ? rows.reduce((sum, row) => sum + row.tokens[key], 0) : null;
  return {
    matched: rows.filter(row => matches.has(row.outcome)).length,
    direct: rows.filter(row => row.outcome === "matched").length,
    medianMs: times[Math.ceil(times.length / 2) - 1],
    input: total("input"), output: total("output"), cacheRead: total("cacheRead"), cacheWrite: total("cacheWrite"),
  };
}

// One file per model and attempt. Refuse partial runs rather than silently dropping failures.
export function compare(rows) {
  const model = rows[0]?.model;
  if (!model || rows.length !== cases.length * 2) throw new Error("Expected six complete pairs");
  const baseline = rows.some(row => row.profile === "contextual") ? "contextual" : "restricted";
  const byKey = new Map();
  for (const row of rows) {
    const key = `${row.scenario}/${row.profile}`;
    if (row.smoke !== false || row.model !== model || !cases.includes(row.scenario) || ![baseline, "full"].includes(row.profile) ||
      byKey.has(key) || row.tools !== inventory(row.scenario, row.profile).length || !Number.isFinite(row.elapsedMs) || !row.outcome) {
      throw new Error("Duplicate, mismatched or invalid comparison evidence");
    }
    byKey.set(key, row);
  }
  const arm = profile => summarize(cases.map(name => byKey.get(`${name}/${profile}`)));
  const outcomes = Object.fromEntries(cases.map(name => [name, [baseline, "full"].map(profile => byKey.get(`${name}/${profile}`).outcome)]));
  return { model, [baseline]: arm(baseline), full: arm("full"), outcomes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const path of process.argv.slice(2)) {
    const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    console.log(JSON.stringify(compare(rows)));
  }
}
