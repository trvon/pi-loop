// MonitorCreate command: node examples/monitor-trial.mjs [new-trial.jsonl]
// Replay a trusted recording: node examples/monitor-trial.mjs --replay new-trial.jsonl
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { setImmediate } from "node:timers/promises";

const [path, recording] = process.argv.slice(2);
if (path === "--replay") {
  const lines = readFileSync(recording, "utf8").trim().split("\n");
  for (const line of lines) {
    const { view, metrics } = JSON.parse(line);
    if (view) view.title = "Replay: sort benchmark";
    console.log(JSON.stringify({ view, metrics }));
  }
} else {
  const file = path ? openSync(path, "wx", 0o600) : undefined;
  function emit(event) {
    const line = JSON.stringify(event);
    console.log(line);
    if (file !== undefined) writeSync(file, `${line}\n`);
  }
  try {
    const total = 50;
    emit({ view: { title: "Sort benchmark", components: [
      { type: "line", bind: "duration", label: "Sort", unit: "ms" },
      { type: "bar", bind: "heap", label: "Heap used", unit: "MiB" },
      { type: "progress", bind: "trial", total },
    ] } });
    for (let trial = 1; trial <= total; trial++) {
      const input = Float64Array.from({ length: 500000 }, () => Math.random());
      const start = performance.now();
      input.sort();
      const duration = Math.round((performance.now() - start) * 100) / 100;
      emit({ metrics: { trial, duration, heap: Math.round(process.memoryUsage().heapUsed / 1048576) } });
      await setImmediate();
    }
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
