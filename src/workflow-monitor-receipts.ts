import type { DatabaseSync } from "node:sqlite";
import { withReadOnlySqlite } from "./sqlite-storage-backend.js";
import type {
  MonitorEntry,
  WorkflowMonitorReceipt,
  WorkflowMonitorReceiptQuery,
  WorkflowMonitorTerminalStatus,
} from "./types.js";

export const MAX_WORKFLOW_MONITOR_RECEIPTS_PER_SCOPE = 256;
export const WORKFLOW_MONITOR_RECEIPT_TABLES = ["workflow_monitor_receipts"] as const;
export const WORKFLOW_MONITOR_RECEIPT_INDEXES = ["idx_workflow_monitor_receipts_lookup"] as const;

const TERMINAL_STATUSES = new Set<WorkflowMonitorTerminalStatus>(["completed", "stopped", "error"]);
const STOP_REASONS = new Set<NonNullable<MonitorEntry["stopReason"]>>(["manual", "timeout"]);
const SIGNAL_PATTERN = /^SIG[A-Z0-9_]{1,28}$/;

export function isWorkflowMonitorTerminalStatus(status: unknown): status is WorkflowMonitorTerminalStatus {
  return typeof status === "string" && TERMINAL_STATUSES.has(status as WorkflowMonitorTerminalStatus);
}

export function sanitizeWorkflowMonitorStopReason(stopReason: unknown): MonitorEntry["stopReason"] | undefined {
  return typeof stopReason === "string" && STOP_REASONS.has(stopReason as NonNullable<MonitorEntry["stopReason"]>)
    ? (stopReason as MonitorEntry["stopReason"])
    : undefined;
}

export function sanitizeWorkflowMonitorSignal(signal: unknown): string | undefined {
  return typeof signal === "string" && SIGNAL_PATTERN.test(signal) ? signal : undefined;
}

export function initWorkflowMonitorReceiptSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_monitor_receipts (
      scope_key TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      workflow_created_at INTEGER NOT NULL,
      state_id TEXT NOT NULL,
      transition_seq INTEGER NOT NULL,
      execution_id TEXT,
      monitor_id TEXT NOT NULL,
      attached_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('completed', 'stopped', 'error')),
      exit_code INTEGER,
      signal TEXT CHECK (signal IS NULL OR length(signal) <= 32),
      stop_reason TEXT CHECK (stop_reason IS NULL OR stop_reason IN ('manual', 'timeout')),
      observed_at INTEGER NOT NULL,
      PRIMARY KEY (scope_key, workflow_id, workflow_created_at, state_id, transition_seq, monitor_id, attached_at)
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_monitor_receipts_lookup
      ON workflow_monitor_receipts (scope_key, workflow_id, workflow_created_at, observed_at DESC);
  `);
}

export function insertWorkflowMonitorReceipt(db: DatabaseSync, receipt: WorkflowMonitorReceipt): boolean {
  const result = db.prepare(`
    INSERT OR IGNORE INTO workflow_monitor_receipts (
      scope_key, workflow_id, workflow_created_at, state_id, transition_seq,
      execution_id, monitor_id, attached_at, status, exit_code, signal, stop_reason, observed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    receipt.scopeKey,
    receipt.workflowId,
    receipt.workflowCreatedAt,
    receipt.stateId,
    receipt.transitionSeq,
    receipt.executionId ?? null,
    receipt.monitorId,
    receipt.attachedAt,
    receipt.status,
    receipt.exitCode ?? null,
    receipt.signal ?? null,
    receipt.stopReason ?? null,
    receipt.observedAt,
  );

  if (Number(result.changes) > 0) {
    // Enforce bounded per-scope retention inside the same transaction.
    db.prepare(`
      DELETE FROM workflow_monitor_receipts
      WHERE scope_key = ?
        AND rowid NOT IN (
          SELECT rowid FROM workflow_monitor_receipts
          WHERE scope_key = ?
          ORDER BY observed_at DESC, rowid DESC
          LIMIT ?
        )
    `).run(receipt.scopeKey, receipt.scopeKey, MAX_WORKFLOW_MONITOR_RECEIPTS_PER_SCOPE);
    return true;
  }
  return false;
}

interface ReceiptRow {
  scope_key: string;
  workflow_id: string;
  workflow_created_at: number;
  state_id: string;
  transition_seq: number;
  execution_id: string | null;
  monitor_id: string;
  attached_at: number;
  status: string;
  exit_code: number | null;
  signal: string | null;
  stop_reason: string | null;
  observed_at: number;
}

function rowToReceipt(row: ReceiptRow): WorkflowMonitorReceipt {
  if (!isWorkflowMonitorTerminalStatus(row.status)) {
    throw new Error(`Malformed workflow monitor receipt status: ${row.status}`);
  }
  const stopReason = row.stop_reason !== null ? sanitizeWorkflowMonitorStopReason(row.stop_reason) : undefined;
  if (row.stop_reason !== null && !stopReason) {
    throw new Error(`Malformed workflow monitor receipt stopReason: ${row.stop_reason}`);
  }
  const signal = row.signal !== null ? sanitizeWorkflowMonitorSignal(row.signal) : undefined;
  return {
    scopeKey: row.scope_key,
    workflowId: row.workflow_id,
    workflowCreatedAt: Number(row.workflow_created_at),
    stateId: row.state_id,
    transitionSeq: Number(row.transition_seq),
    ...(row.execution_id !== null ? { executionId: row.execution_id } : {}),
    monitorId: row.monitor_id,
    attachedAt: Number(row.attached_at),
    status: row.status,
    ...(row.exit_code !== null ? { exitCode: Number(row.exit_code) } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    observedAt: Number(row.observed_at),
  };
}

export function findWorkflowMonitorReceipt(
  db: DatabaseSync,
  scopeKey: string,
  query: WorkflowMonitorReceiptQuery,
): WorkflowMonitorReceipt | undefined {
  if (!Number.isSafeInteger(query.attachedAt)) return undefined;
  const row = db.prepare(`
    SELECT scope_key, workflow_id, workflow_created_at, state_id, transition_seq,
           execution_id, monitor_id, attached_at, status, exit_code, signal, stop_reason, observed_at
    FROM workflow_monitor_receipts
    WHERE scope_key = ?
      AND workflow_id = ?
      AND workflow_created_at = ?
      AND state_id = ?
      AND transition_seq = ?
      AND monitor_id = ?
      AND attached_at = ?
      AND (
        (? IS NULL AND execution_id IS NULL)
        OR execution_id = ?
      )
    LIMIT 1
  `).get(
    scopeKey,
    query.workflowId,
    query.workflowCreatedAt,
    query.stateId,
    query.transitionSeq,
    query.monitorId,
    query.attachedAt,
    query.executionId ?? null,
    query.executionId ?? null,
  ) as ReceiptRow | undefined;

  return row ? rowToReceipt(row) : undefined;
}

export function listWorkflowMonitorReceiptsForScope(
  db: DatabaseSync,
  scopeKey: string,
  filter?: { workflowId?: string; workflowCreatedAt?: number },
): WorkflowMonitorReceipt[] {
  const rows = db.prepare(`
    SELECT scope_key, workflow_id, workflow_created_at, state_id, transition_seq,
           execution_id, monitor_id, attached_at, status, exit_code, signal, stop_reason, observed_at
    FROM workflow_monitor_receipts
    WHERE scope_key = ?
      AND (? IS NULL OR workflow_id = ?)
      AND (? IS NULL OR workflow_created_at = ?)
    ORDER BY observed_at DESC, rowid DESC
  `).all(
    scopeKey,
    filter?.workflowId ?? null,
    filter?.workflowId ?? null,
    filter?.workflowCreatedAt ?? null,
    filter?.workflowCreatedAt ?? null,
  ) as unknown as ReceiptRow[];
  return rows.map(rowToReceipt);
}

export function deleteWorkflowMonitorReceiptsForWorkflow(
  db: DatabaseSync,
  scopeKey: string,
  workflowId: string,
  workflowCreatedAt: number,
): number {
  const res = db.prepare(`
    DELETE FROM workflow_monitor_receipts
    WHERE scope_key = ? AND workflow_id = ? AND workflow_created_at = ?
  `).run(scopeKey, workflowId, workflowCreatedAt);
  return Number(res.changes);
}

export function deleteWorkflowMonitorReceiptsForScope(
  db: DatabaseSync,
  scopeKey: string,
  workflowId?: string,
): number {
  const res = workflowId === undefined
    ? db.prepare("DELETE FROM workflow_monitor_receipts WHERE scope_key = ?").run(scopeKey)
    : db.prepare("DELETE FROM workflow_monitor_receipts WHERE scope_key = ? AND workflow_id = ?").run(scopeKey, workflowId);
  return Number(res.changes);
}

export interface WorkflowMonitorReceiptListFilter {
  workflowId?: string;
  workflowCreatedAt?: number;
}

const RECEIPT_READ_ONLY_OPTIONS = {
  extraTables: WORKFLOW_MONITOR_RECEIPT_TABLES,
  extraIndexes: WORKFLOW_MONITOR_RECEIPT_INDEXES,
} as const;

/**
 * Supported read-only exact-identity lookup for a workflow monitor terminal
 * receipt from a SQLite-backed LoopStore path (e.g. from `resolveLoopStorePath`).
 * Never creates or mutates files, never triggers migrations or imports, and
 * returns `undefined` when the SQLite file or receipt table does not exist.
 */
export function readWorkflowMonitorReceipt(
  storePath: string,
  query: WorkflowMonitorReceiptQuery,
): WorkflowMonitorReceipt | undefined {
  return withReadOnlySqlite(storePath, RECEIPT_READ_ONLY_OPTIONS, (db, scopeKey, existingTables) => {
    if (!existingTables.has("workflow_monitor_receipts")) return undefined;
    return findWorkflowMonitorReceipt(db, scopeKey, query);
  });
}

/**
 * Supported read-only list of workflow monitor terminal receipts for the scope
 * addressed by `storePath` (newest first). Never creates or mutates files, and
 * returns `[]` when the SQLite file or receipt table does not exist.
 */
export function listWorkflowMonitorReceipts(
  storePath: string,
  filter?: WorkflowMonitorReceiptListFilter,
): WorkflowMonitorReceipt[] {
  return withReadOnlySqlite(storePath, RECEIPT_READ_ONLY_OPTIONS, (db, scopeKey, existingTables) => {
    if (!existingTables.has("workflow_monitor_receipts")) return [];
    return listWorkflowMonitorReceiptsForScope(db, scopeKey, filter);
  }) ?? [];
}
