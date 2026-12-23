export const command = "node producer.mjs";
export const tools = ["MonitorCreate", "MonitorList", "MonitorStop"];

// Never forward provider text to the process launcher. Only the fixture chooses argv.
export function fixtureArgs(name, input) {
  const keys = Object.keys(input);
  // A display-only description is harmless but never copied into the fixture.
  if (name === "MonitorCreate" && input.command === command && keys.every(k => k === "command" || k === "description")) return { command };
  if (name === "MonitorList" && !keys.length) return {};
  if (name === "MonitorStop" && keys.length === 1 && input.monitorId === "1") return { monitorId: "1" };
}

export function dashboard(screen, latest, status) {
  return screen.includes(`#1 ${status}`) && screen.includes(`throughput ${latest}`) &&
    screen.includes("3 samples · min 10 · max 30") && screen.includes("q close") && /[╭╰╯╮]/u.test(screen);
}

export function verdict(events, model, rising) {
  const answers = events.filter(e => e.type === "answer");
  if (!answers.length || answers.some(e => e.model !== model || e.failed)) return "provider";
  const calls = events.filter(e => e.type === "call");
  if (calls.some(e => e.batched)) return "batched";
  const recovered = calls[0]?.name === "MonitorCreate" && calls[0].phase === 1 && !calls[0].ok &&
    events.some(e => e.type === "rejected" && e.phase === 1 && e.run === 1) &&
    calls[1]?.name === "MonitorCreate" && calls[1].phase === 1 && calls[1].ok;
  if (recovered) calls.shift();
  if (calls.some(e => !e.ok)) return "tool-error";
  // Pi can issue a monitor-start wake before the first interactive input settles.
  const wakeInspection = calls[1]?.name === "MonitorList" && calls[1].phase === 1 && calls[1].run === 2;
  if (wakeInspection) calls.splice(1, 1);
  const expected = rising ? "MonitorCreate,MonitorList" : "MonitorCreate,MonitorList,MonitorStop";
  if (calls.map(e => e.name).join() !== expected || calls[0].phase !== 1 || calls.slice(1).some(e => e.phase !== 2)) return "unexpected-path";
  if (!calls[1].chart) return "missing-chart";
  if (rising && !answers.at(-1).reportedPeak) return "wrong-report";
  if (recovered) return "recovered";
  return wakeInspection ? "matched-with-wake-inspection" : "matched";
}
