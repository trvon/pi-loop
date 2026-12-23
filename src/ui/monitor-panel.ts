import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { MonitorDashboard } from "../monitor/index.js";
import type { MonitorView } from "../monitor/view.js";
import { clipPanelText, plainPanelText } from "./progress-panel.js";
import { compareViews, renderView } from "./view-renderer.js";

export async function showMonitors(ui: ExtensionUIContext, service: MonitorDashboard, id?: string): Promise<void> {
  const initial = service.list();
  const selected = id ? initial.find(m => m.id === id) : initial.find(m => m.status === "running") ?? initial.at(-1);
  if (!selected) return ui.notify(id ? `Monitor #${id} not found.` : "No monitors in this session.", "info");
  let current = selected.id;
  let baseline: { id: string; view: MonitorView } | undefined;
  let offset = 0;
  let unsubscribe: (() => void) | undefined;
  try {
    await ui.custom<void>((tui, _theme, _keys, done) => {
      unsubscribe = service.subscribe(() => tui.requestRender(), () => done());
      return {
        invalidate() {},
        handleInput(input: string) {
          if (input === "q" || input === "\x1b") return done();
          if (input === "\t") {
            const monitors = service.list();
            const index = monitors.findIndex(m => m.id === current);
            current = monitors[(index + 1) % monitors.length]?.id ?? current;
            offset = 0;
          }
          if (input === "c") {
            const view = service.list().find(m => m.id === current)?.view;
            baseline = baseline || !view ? undefined : { id: current, view };
            offset = 0;
          }
          if (input === "j") offset++;
          if (input === "k") offset = Math.max(0, offset - 1);
          tui.requestRender();
        },
        render(width: number) {
          const monitor = service.list().find(m => m.id === current);
          const header = monitor ? `#${current} ${monitor.status} · ${monitor.view?.title || monitor.description || monitor.command}` : "Monitor expired";
          const rows = monitor?.view ? renderView(monitor.view, width, true) : (monitor?.outputBuffer ?? []).map(plainPanelText);
          if (baseline) {
            const comparison = monitor?.view ? compareViews(baseline.view, monitor.view) : ["No view"];
            rows.unshift(`Baseline #${baseline.id} → #${current}`, ...comparison);
          }
          const height = Math.max(1, Math.min(18, tui.terminal.rows - 6));
          offset = Math.min(offset, Math.max(0, rows.length - height));
          const help = width < 43 ? "q close · Tab · c · j/k" : `q close · Tab next · c ${baseline ? "clear" : "pin"} · j/k scroll`;
          return [plainPanelText(header), ...rows.slice(offset, offset + height), help].map(row => clipPanelText(row, width));
        },
      };
    });
  } finally {
    unsubscribe?.();
  }
}
