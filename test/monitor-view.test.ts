import { expect, it } from "vitest";
import { reduceView } from "../src/monitor/view.js";
import { layoutProgressPanel } from "../src/ui/progress-panel.js";
import { compareViews, renderView } from "../src/ui/view-renderer.js";

const declare = (type: string) => JSON.stringify({ view: { title: "Trial", components: [{ type, bind: "loss", total: 4 }] } });
const samples = [1, 4, 2].map(loss => JSON.stringify({ metrics: { loss } }));

it("infers up to eight numeric trends, preserves snapshots and respects explicit selection", () => {
  const first = reduceView(undefined, ['{"metrics":{"batch":1,"rows_per_sec":43,"tag":"x"}}'], 1)!;
  expect(first.components.map(c => c.bind)).toEqual(["batch", "rows_per_sec"]);
  const extra = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`rate${i}`, i]));
  const next = reduceView(first, [JSON.stringify({ metrics: { ...extra, rows_per_sec: 0 } })], 2)!;
  expect(next.components).toHaveLength(8);
  expect(next.components[1]?.samples.map(s => s.value)).toEqual([43, 0]);
  expect(first.components[1]?.samples).toHaveLength(1);
  const explicit = reduceView(next, [declare("bar"), '{"metrics":{"loss":-2,"batch":2}}'], 3)!;
  expect(explicit.components.map(c => [c.type, c.bind])).toEqual([["bar", "loss"]]);
});

it("produces the same history for burst and single-record delivery across phase replacements", () => {
  const lines = [...samples, declare("value"), ...samples, declare("line"),
    ...Array.from({ length: 1050 }, (_, loss) => JSON.stringify({ metrics: { loss } }))];
  const burst = reduceView(undefined, lines, 1);
  const singles = lines.reduce<ReturnType<typeof reduceView>>((prior, line) => reduceView(prior, [line], 1), undefined);
  expect(burst).toEqual(singles);
  expect(burst?.components[0]?.samples[0]?.value).toBe(538);
});

it("does not infer from unrelated JSON, non-finite numbers, unsafe names or malformed lines", () => {
  expect(reduceView(undefined, ['{"rate":1}', '{"metrics":{"rate":1e999,"bad\\u001b":2,"n":null,"x":false}}', '{"metrics":'], 1)).toBeUndefined();
});

it("replaces a phase atomically, ignoring malformed declarations and unknown measurements", () => {
  const view = reduceView(undefined, [declare("line"), ...samples], 1)!;
  expect(reduceView(view, [declare("script"), '{"metrics":', '{"metrics":{"other":1}}'], 2)).toBe(view);
  const next = reduceView(view, [declare("progress"), ...samples], 3)!;
  expect(renderView(next, 6)).toEqual(["loss 2", "███░░░"]);
  expect(renderView(view, 6)).toEqual(["loss 2", "▁█▃"]);
  expect(reduceView(next, ['{"view":{"components":[]}}'], 4)).toBeUndefined();
});

it("groups expanded metrics and compares retained means only for compatible series", () => {
  const view = (unit: string, values: number[]) => reduceView(undefined, [
    JSON.stringify({ view: { components: [{ type: "line", bind: "time", section: "Latency", unit }] } }),
    ...values.map(time => JSON.stringify({ metrics: { time } })),
  ], 1)!;
  const before = view("ms", [1, 3]);
  const after = view("ms", [3, 5]);
  expect(renderView(after, 48, true)).toContain("── Latency");
  expect(compareViews(before, after).join(" ")).toContain("2 → 4 ms (+2)");
  expect(compareViews(before, view("s", [1]))).toEqual(["No comparable metrics"]);
  expect(compareViews(before, view("ms", []))).toEqual(["No comparable metrics"]);
});

it("places a bounded chart in the live panel without showing protocol text", () => {
  const view = reduceView(undefined, [declare("bar"), ...samples], 42)!;
  const monitor = { id: "3", command: "test", status: "running" as const, startedAt: 0, timeout: 0, outputBuffer: samples, outputLines: 3, view };
  const lines = layoutProgressPanel({ loops: [], tasks: [], monitors: [monitor], now: 42 }, 32, 18);
  const text = lines.map(row => row.map(segment => segment.text).join("")).join("\n");
  expect(text).toContain("Trial");
  expect(text).toContain("loss 2");
  expect(text).toContain("▃█▅");
  expect(text).not.toContain("metrics");
  expect(renderView(view, 2, true).slice(1).every(row => row.length <= 2)).toBe(true);
});
