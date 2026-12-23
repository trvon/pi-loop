import { performance } from "node:perf_hooks";
import { reduceView } from "../src/monitor/view.js";
import { renderView } from "../src/ui/view-renderer.js";

// Same ordered records and repaint cadence across iterations. A missing view is
// reported, not a zero-cost render to compare against a functioning chart.
const keys = ["rss_mb", "cpu", "throughput", "latency"];
const records = Array.from({ length: 2048 }, (_, n) => JSON.stringify({
  metrics: Object.fromEntries(keys.map((key, i) => [key, (n * (i + 1)) % 101])),
}));
const declaration = JSON.stringify({ view: { components: keys.map(bind => ({ type: "line", bind })) } });
for (const mode of ["explicit", "inferred", "log"]) {
  const times: number[] = [];
  const source = mode === "log" ? records.map((_, i) => `processed batch ${i}`) : records;
  let rows = 0;
  let samples = 0;
  for (let run = 0; run < 14; run++) {
    let view = mode === "explicit" ? reduceView(undefined, [declaration], 0) : undefined;
    rows = 0;
    const start = performance.now();
    for (let i = 0; i < source.length; i += 64) {
      view = reduceView(view, source.slice(i, i + 64), i);
      if (view) rows += renderView(view, 64, true).length;
    }
    if (run >= 3) times.push(performance.now() - start);
    samples = view?.components.reduce((count, component) => count + component.samples.length, 0) ?? 0;
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ node: process.version, mode, records: source.length, samples, rows, runs: times.length, medianMs: times[5], p90Ms: times[9] }));
}
