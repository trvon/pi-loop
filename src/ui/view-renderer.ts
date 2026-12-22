import type { Component, MonitorView } from "../monitor/view.js";

/** Sample order, not wall time: buffered output can arrive in one burst. */
function levels(component: Component, width: number, height: number) {
  const values = component.samples.map(sample => sample.value);
  const min = Math.min(...values, component.type === "bar" ? 0 : Infinity);
  const max = Math.max(...values, component.type === "bar" ? 0 : -Infinity);
  const scale = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const span = max / scale - min / scale;
  const count = Math.min(width, values.length);
  const level = (value: number) => span ? Math.round((height - 1) * (value / scale - min / scale) / span) : Math.floor(height / 2);
  const points = Array.from({ length: count }, (_, i) => {
    const start = Math.floor(i * values.length / count);
    const end = Math.floor((i + 1) * values.length / count);
    return level(Math.max(...values.slice(start, end)));
  });
  return { points, zero: level(0) };
}

export function summary(component: Component): string {
  const latest = component.samples.at(-1);
  return `${component.label} ${latest ? latest.value + component.unit : "…"}`;
}

export function chart(component: Component, width: number, height = 1): string[] {
  if (!component.samples.length || component.type === "value" || width < 1) return [];
  if (component.type === "progress") {
    const fraction = Math.max(0, Math.min(1, component.samples.at(-1)!.value / component.total!));
    const filled = Math.round(fraction * width);
    return ["█".repeat(filled) + "░".repeat(width - filled)];
  }
  const { points, zero } = levels(component, width, height === 1 ? 8 : height);
  if (height === 1) return [points.map(n => "▁▂▃▄▅▆▇█"[n]).join("")];
  return Array.from({ length: height }, (_, row) => {
    const y = height - row - 1;
    return points.map((point, i) => {
      if (component.type === "bar") {
        if (y === zero) return "─";
        return y >= Math.min(point, zero) && y <= Math.max(point, zero) ? "█" : " ";
      }
      const prior = points[i - 1] ?? point;
      if (point === y) return prior === point ? "─" : point > prior ? "╭" : "╰";
      if (prior === y) return point > prior ? "╯" : "╮";
      return y > Math.min(prior, point) && y < Math.max(prior, point) ? "│" : " ";
    }).join("");
  });
}

function mean(component: Component): number {
  return component.samples.reduce((sum, sample) => sum + sample.value / component.samples.length, 0);
}

function compact(n: number): string {
  return String(Number(n.toPrecision(5)));
}

/** Compare like units and bindings. A frozen baseline may outlive its process. */
export function compareViews(baseline: MonitorView, current: MonitorView): string[] {
  const rows: string[] = [];
  for (const item of current.components) {
    if (!item.samples.length || item.type === "progress") continue;
    const prior = baseline.components.find(c => c.bind === item.bind && c.unit === item.unit && c.type === item.type);
    if (!prior?.samples.length) continue;
    const a = mean(prior);
    const b = mean(item);
    const metric = item.type === "value" ? "latest" : `mean n=${prior.samples.length}/${item.samples.length}`;
    const delta = Number.isFinite(b - a) ? `${b > a ? "+" : ""}${compact(b - a)}` : "out of range";
    rows.push(`${item.label} · ${metric}`, `${compact(a)} → ${compact(b)}${item.unit ? ` ${item.unit}` : ""} (${delta})`);
  }
  return rows.length ? rows : ["No comparable metrics"];
}

export function renderView(view: MonitorView, width: number, expanded = false): string[] {
  return view.components.slice(0, expanded ? 8 : 2).flatMap((component, index) => {
    const rows = [summary(component)];
    if (expanded && component.section && component.section !== view.components[index - 1]?.section) rows.unshift(`── ${component.section}`);
    if (expanded && width >= 24 && component.samples.length && (component.type === "line" || component.type === "bar")) {
      const values = component.samples.map(sample => sample.value);
      rows.push(`${values.length} samples · min ${Math.min(...values)} · max ${Math.max(...values)}${values.length > width ? " · peak per column" : ""}`);
    }
    return [...rows, ...chart(component, width, expanded ? 5 : 1)];
  });
}
