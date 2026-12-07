import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "@earendil-works/pi-coding-agent";
import type { PanelLine } from "../ui/progress-panel.js";

/** Plain-text tool result in the shape pi's registerTool expects. */
type ToolDisplayKind = "loop" | "workflow" | "orchestration" | "task" | "monitor";
export type ToolDisplayTone = "success" | "warning" | "error" | "info";

export interface ToolDisplayDetails {
  kind: ToolDisplayKind;
  action: string;
  tone: ToolDisplayTone;
  code?: string;
  summary: string;
  expanded?: string[];
  expandable?: boolean;
  /** Toned lines shown under the summary even while collapsed; UI-only, never model-facing. */
  preview?: PanelLine[];
}

export function displayRows(rows: string[], limit = 8): string[] {
  const lines = rows.flatMap((row) => row.split("\n"));
  if (lines.length <= limit) return lines;
  return [...lines.slice(0, limit), `… ${lines.length - limit} more`];
}

function truncateToolContent(content: string): string {
  const result = truncateHead(content, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  if (!result.truncated) return content;
  const fullOutputPath = join(tmpdir(), `pi-loop-tool-${randomUUID()}.log`);
  writeFileSync(fullOutputPath, content, { encoding: "utf8", mode: 0o600 });
  return `${result.content}\n\n[Output truncated: ${result.outputLines} of ${result.totalLines} lines (${formatSize(result.outputBytes)} of ${formatSize(result.totalBytes)}). Full output: ${fullOutputPath}]`;
}

export function textResult(msg: string, details?: ToolDisplayDetails) {
  const display = details
    ? { ...details, expandable: details.expandable ?? Boolean(details.expanded?.length) }
    : undefined;
  return { content: [{ type: "text" as const, text: truncateToolContent(msg) }], details: display };
}
