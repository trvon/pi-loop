import type { MonitorEntry, MonitorProgress } from "../types.js";

/** Consumers select capabilities here; process handles stay inside MonitorManager. */
export interface MonitorService {
  create(command: string, description?: string, timeout?: number): MonitorEntry;
  get(id: string): MonitorEntry | undefined;
  list(): readonly MonitorEntry[];
  linkWorkflow(link: NonNullable<MonitorEntry["workflowLink"]>): void;
  stop(id: string, reason?: "manual" | "timeout"): Promise<boolean>;
  updateProgress(id: string, progress: Omit<MonitorProgress, "source" | "updatedAt">): MonitorEntry | undefined;
  onComplete(id: string, callback: (monitor: MonitorEntry) => void): boolean;
  onTerminal(id: string, callback: (monitor: MonitorEntry) => void): boolean;
  setOnChange(callback: () => void): void;
  subscribe(refresh: () => void, close: () => void): () => void;
  shutdown(): Promise<void>;
}

export type MonitorControls = Pick<MonitorService, "create" | "list" | "stop" | "updateProgress">;
export type MonitorObserver = Pick<MonitorService, "get" | "onComplete" | "onTerminal">;
export type MonitorDashboard = Pick<MonitorService, "list" | "subscribe">;
export type MonitorListing = Pick<MonitorService, "list">;
export type MonitorLookup = Pick<MonitorService, "get">;
