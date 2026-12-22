type Sample = Readonly<{ at: number; value: number }>;
export interface Component {
  readonly type: "line" | "bar" | "value" | "progress";
  readonly bind: string;
  readonly label: string;
  readonly section?: string;
  readonly unit: string;
  readonly total?: number;
  readonly samples: readonly Sample[];
}
export interface MonitorView {
  readonly title: string;
  readonly inferred?: true;
  readonly components: readonly Component[];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{N} ._/%°:+()-]{0,48}$/u.test(value);
}

function validKey(key: unknown): key is string {
  return typeof key === "string" && /^[a-zA-Z][\w.-]{0,31}$/.test(key);
}

function infer(view: MonitorView | undefined, metrics: Record<string, unknown>): MonitorView | undefined {
  if (view && (!view.inferred || view.components.length >= 8)) return view;
  const added: Component[] = [];
  for (const bind of Object.keys(metrics)) {
    if (!validKey(bind) || !Number.isFinite(metrics[bind]) || view?.components.some(c => c.bind === bind)) continue;
    added.push({ type: "line", bind, label: bind, unit: "", samples: [] });
    if (added.length + (view?.components.length ?? 0) === 8) break;
  }
  return added.length ? { inferred: true, title: "", components: [...(view?.components ?? []), ...added] } : view;
}

function declaration(input: unknown): MonitorView | undefined {
  if (!object(input) || !Array.isArray(input.components) || input.components.length > 8) return;
  const title = input.title ?? "";
  if (!label(title)) return;
  const components: Component[] = [];
  for (const item of input.components) {
    if (!object(item)) return;
    const { type, bind, unit = "", section = "", total } = item;
    if (type !== "line" && type !== "bar" && type !== "value" && type !== "progress") return;
    if (!validKey(bind)) return;
    const name = item.label ?? bind;
    if (!label(name) || !label(section) || !label(unit) || unit.length > 10) return;
    if (type === "progress" && !(typeof total === "number" && Number.isFinite(total) && total > 0)) return;
    components.push({ type, bind, label: name, section, unit, total: type === "progress" ? Number(total) : undefined, samples: [] });
  }
  return { title, components };
}

/** A valid declaration starts a new phase. Invalid records never erase a working view. */
export function reduceView(previous: MonitorView | undefined, lines: readonly string[], at: number): MonitorView | undefined {
  return reduceTelemetry(previous, lines, at) ?? undefined;
}

// null is an explicit clear, distinct from a monitor awaiting its first sample.
export function reduceTelemetry(previous: MonitorView | null | undefined, lines: readonly string[], at: number): MonitorView | null | undefined {
  let view = previous;
  // Copy each changed history once per output chunk, never mutate a prior snapshot.
  const drafts = new Map<Component, Sample[]>();
  for (const line of lines) {
    if (!line.includes('"view"') && !line.includes('"metrics"')) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!object(record)) continue;
    if (Object.hasOwn(record, "view")) {
      const next = declaration(record.view);
      if (!next) continue;
      drafts.clear();
      view = next.components.length ? next : null;
    }
    const metrics = record.metrics;
    if (view === null || !object(metrics)) continue;
    view = infer(view, metrics);
    if (!view) continue;
    for (const component of view.components) {
      const value = metrics[component.bind];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      const samples = drafts.get(component) ?? component.samples.slice();
      if (component.type === "value" || component.type === "progress") samples.length = 0;
      if (samples.length === 512) samples.shift();
      samples.push({ at, value });
      drafts.set(component, samples);
    }
  }
  if (!view || !drafts.size) return view;
  const components = view.components.map(component => {
    const samples = drafts.get(component);
    return samples ? { ...component, samples } : component;
  });
  return { ...view, components };
}
