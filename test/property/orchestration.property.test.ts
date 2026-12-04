import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { OrchestrationEvent } from "../../src/orchestration-reducer.js";
import { applyOrchestrationEvent, createOrchestrationState, getOrchestrationCapacity, getOrchestrationCounts, MAX_CONGESTION_RETRIES_PER_ITEM, MAX_ORCHESTRATION_CONCURRENCY, validatePersistedOrchestration } from "../../src/orchestration-reducer.js";
import type { OrchestrationState } from "../../src/types.js";
import { propertyOptions } from "./config.js";

const owner = { sessionId: "session", runtimeId: "runtime", generation: 1 };

function applyChecked(state: OrchestrationState, event: OrchestrationEvent): OrchestrationState {
  const snapshot = structuredClone(state);
  const first = applyOrchestrationEvent(state, event);
  const second = applyOrchestrationEvent(state, event);
  expect(state).toEqual(snapshot);
  expect(first).toEqual(second);
  return first.applied ? first.state : state;
}

describe("orchestration reducer properties", () => {
  it("is deterministic, immutable, bounded, and never retries uncertain work", () => {
    type Action = "dispatch" | "completed" | "failed" | "uncertain";
    const action = fc.oneof(
      { weight: 5, arbitrary: fc.constant<Action>("dispatch") },
      { weight: 3, arbitrary: fc.constant<Action>("completed") },
      { weight: 2, arbitrary: fc.constant<Action>("failed") },
      { weight: 1, arbitrary: fc.constant<Action>("uncertain") },
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 3 }),
        fc.array(action, { minLength: 1, maxLength: 40 }),
        (workCount, concurrency, maxAttempts, actions) => {
          let state = createOrchestrationState({
            goal: "property batch",
            work: Array.from({ length: workCount }, (_, index) => ({ prompt: `work ${index + 1}` })),
            concurrency,
            maxAttempts,
          }, owner, 0);
          let at = 1;
          const uncertainAttempts = new Map<string, number>();

          for (const step of actions) {
            const expected = { revision: state.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation };
            if (step === "dispatch") {
              const item = state.work.find((candidate) => candidate.status === "pending");
              if (item) {
                const countsBefore = getOrchestrationCounts(state);
                const hasUncertain = state.work.some((candidate) => candidate.status === "uncertain");
                const dispatchId = `dispatch-${at}`;
                const requested = applyOrchestrationEvent(state, {
                  type: "dispatch_requested",
                  at: at++,
                  expected,
                  workId: item.id,
                  dispatchId,
                });
                const shouldApply = state.status === "active" && !hasUncertain && countsBefore.active < concurrency;
                expect(requested.applied).toBe(shouldApply);
                if (!requested.applied && hasUncertain) {
                  expect(requested.reason).toBe(
                    state.status === "active" ? "termination_unconfirmed" : "controller_not_active",
                  );
                }
                if (requested.applied) {
                  state = requested.state;
                  const agentId = `agent-${at}`;
                  state = applyChecked(state, {
                    type: "dispatch_bound",
                    at: at++,
                    expected: { revision: state.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation },
                    workId: item.id,
                    dispatchId,
                    agentId,
                  });
                }
              }
            } else {
              const activeItem = state.work.find((candidate) => candidate.status === "active");
              const dispatch = activeItem?.dispatches.at(-1);
              if (activeItem && dispatch) {
                if (step === "uncertain") {
                  state = applyChecked(state, {
                    type: "dispatch_uncertain",
                    at: at++,
                    expected,
                    workId: activeItem.id,
                    dispatchId: dispatch.dispatchId,
                    error: "ambiguous",
                  });
                  uncertainAttempts.set(activeItem.id, state.work.find((candidate) => candidate.id === activeItem.id)!.attemptCount);
                } else if (dispatch.agentId) {
                  state = applyChecked(state, {
                    type: "dispatch_settled",
                    at: at++,
                    expected,
                    agentId: dispatch.agentId,
                    outcome: step,
                    result: step === "completed" ? "done" : undefined,
                    error: step === "failed" ? "failed" : undefined,
                  });
                }
              }
            }

            const counts = getOrchestrationCounts(state);
            expect(counts.active).toBeLessThanOrEqual(concurrency);
            expect(state.work.every((candidate) => candidate.attemptCount <= maxAttempts)).toBe(true);
            for (const [id, recordedAttempts] of uncertainAttempts) {
              const item = state.work.find((candidate) => candidate.id === id)!;
              expect(item.status).toBe("uncertain");
              expect(item.attemptCount).toBe(recordedAttempts);
            }
          }
        },
      ),
      propertyOptions(),
    );
  });

  it("never reopens or consumes cancelled multi-dispatch work under late event permutations", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 4 }), fc.array(fc.constantFrom("completed", "failed", "consume", "dispatch"), { maxLength: 20 }), (count, events) => {
      let state = createOrchestrationState({ goal: "cancel", work: Array.from({ length: count }, () => ({ prompt: "work" })), concurrency: count, maxAttempts: 3 }, owner, 0);
      const expected = () => ({ revision: state.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation });
      for (let i = 1; i <= count; i++) {
        state = applyChecked(state, { type: "dispatch_requested", at: i, expected: expected(), workId: String(i), dispatchId: `d${i}` });
        state = applyChecked(state, { type: "dispatch_bound", at: i, expected: expected(), workId: String(i), dispatchId: `d${i}`, agentId: `a${i}` });
      }
      expect(getOrchestrationCounts(state).active).toBe(count);
      state = applyChecked(state, { type: "cancelled", at: 10, expected: expected() });
      const cancelled = structuredClone(state);
      for (const event of events) {
        state = applyChecked(state, event === "consume"
          ? { type: "consume_recorded", at: 11, expected: expected(), agentId: "a1", consumed: true }
          : event === "dispatch"
            ? { type: "dispatch_requested", at: 11, expected: expected(), workId: "1", dispatchId: "retry" }
            : { type: "dispatch_settled", at: 11, expected: expected(), agentId: "a1", outcome: event as "completed" | "failed" });
        expect(state).toEqual(cancelled);
      }
      expect(state.work.every((item) => item.attemptCount === 1 && item.dispatches[0]?.consumeStatus === "unavailable")).toBe(true);
    }), propertyOptions());
  });

  it("keeps aimd dispatch inside the ACK window, counts every signal once, never cuts for task failures, and bounds free congestion retries", () => {
    type Step = "fill" | "complete" | "empty" | "task_error" | "overload" | "overload_idle" | "timeout" | "spawn_failed" | "spawn_refused";
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 32 }),
      fc.integer({ min: 1, max: 3 }),
      fc.array(fc.constantFrom<Step>("fill", "complete", "empty", "task_error", "overload", "overload_idle", "timeout", "spawn_failed", "spawn_refused"), { minLength: 1, maxLength: 60 }),
      (workCount, maxAttempts, steps) => {
        let state = createOrchestrationState({
          goal: "aimd property",
          work: Array.from({ length: workCount }, (_, index) => ({ prompt: `work ${index + 1}` })),
          concurrency: 2,
          maxAttempts,
          pacing: "aimd",
        }, owner, 0);
        // Unverified work cannot be ACKed by evidence, so growth stops at the fixed maximum.
        expect(state.concurrency).toBe(Math.min(workCount, MAX_ORCHESTRATION_CONCURRENCY));
        const expected = () => ({ revision: state.revision, ownerRuntimeId: owner.runtimeId, generation: owner.generation });
        let at = 1;
        let signals = 0;
        for (const step of steps) {
          if (state.status !== "active") break;
          if (step === "fill") {
            for (const item of state.work.filter((candidate) => candidate.status === "pending")) {
              const before = getOrchestrationCounts(state).active;
              const capacity = getOrchestrationCapacity(state);
              const dispatchId = `d${at}`;
              const requested = applyOrchestrationEvent(state, { type: "dispatch_requested", at: at++, expected: expected(), workId: item.id, dispatchId });
              expect(requested.applied).toBe(before < capacity);
              if (!requested.applied) break;
              state = requested.state;
              state = applyChecked(state, { type: "dispatch_bound", at: at++, expected: expected(), workId: item.id, dispatchId, agentId: `a${dispatchId}` });
            }
            continue;
          }
          const active = state.work.find((candidate) => candidate.status === "active");
          const dispatch = active?.dispatches.at(-1);
          if (!active || !dispatch?.agentId) continue;
          const windowBefore = state.window!;
          state = step === "spawn_failed" || step === "spawn_refused"
            ? applyChecked(state, { type: "dispatch_spawn_failed", at: at++, expected: expected(), workId: active.id, dispatchId: dispatch.dispatchId, error: step === "spawn_refused" ? "Unknown agent: x" : "spawn", ...(step === "spawn_refused" ? { permanent: true } : {}) })
            : applyChecked(state, {
                type: "dispatch_settled",
                at: at++,
                expected: expected(),
                agentId: dispatch.agentId,
                outcome: step === "complete" || step === "empty" ? "completed" : "failed",
                result: step === "complete" ? "done" : step === "empty" ? " " : undefined,
                error: step === "overload" || step === "overload_idle" ? "503 overloaded" : step === "timeout" ? "timed out" : step === "task_error" ? "assertion failed" : undefined,
                usage: step === "overload_idle" ? { toolUses: 0 } : step === "overload" ? { toolUses: 2 } : undefined,
              });
          signals += 1;
          const window = state.window!;
          if (step === "empty" || step === "task_error" || step === "spawn_refused") {
            expect(window.cwnd).toBe(windowBefore.cwnd);
            expect(window.ssthresh).toBe(windowBefore.ssthresh);
          }
          if (step === "timeout") expect(window.cwnd).toBe(1);
          expect(window.cwnd).toBeGreaterThanOrEqual(1);
          expect(window.cwnd).toBeLessThanOrEqual(state.concurrency);
          expect(window.acks + window.losses + window.taskLosses).toBe(signals);
          const freeRetries = state.work.map((candidate) => candidate.congestionRetries ?? 0);
          expect(freeRetries.every((count) => count <= MAX_CONGESTION_RETRIES_PER_ITEM)).toBe(true);
          expect(freeRetries.reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(workCount);
          expect(state.work.every((candidate) => candidate.attemptCount - (candidate.congestionRetries ?? 0) <= maxAttempts)).toBe(true);
          expect(validatePersistedOrchestration(structuredClone(state))).toEqual(state);
        }
      },
    ), propertyOptions());
  });

  it("holds capacity while verifying, settles each verification once, and never makes verifying work uncertain", () => {
    type Step = "fill" | "complete" | "pass" | "fail" | "adopt" | "cancel";
    const stepArb = fc.oneof(
      { weight: 4, arbitrary: fc.constant<Step>("fill") },
      { weight: 4, arbitrary: fc.constant<Step>("complete") },
      { weight: 3, arbitrary: fc.constant<Step>("pass") },
      { weight: 3, arbitrary: fc.constant<Step>("fail") },
      { weight: 2, arbitrary: fc.constant<Step>("adopt") },
      { weight: 1, arbitrary: fc.constant<Step>("cancel") },
    );
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 10 }),
      fc.integer({ min: 1, max: 3 }),
      fc.array(stepArb, { minLength: 1, maxLength: 50 }),
      (workCount, maxAttempts, steps) => {
        let state = createOrchestrationState({
          goal: "verify property",
          work: Array.from({ length: workCount }, (_, index) => ({ prompt: `work ${index + 1}`, verify: `check ${index + 1}` })),
          maxAttempts,
          pacing: "aimd",
        }, owner, 0);
        let actor = { ...owner };
        const expected = () => ({ revision: state.revision, ownerRuntimeId: actor.runtimeId, generation: actor.generation });
        let at = 1;
        for (const step of steps) {
          if (step === "fill") {
            for (const item of state.work.filter((candidate) => candidate.status === "pending")) {
              const capacity = getOrchestrationCapacity(state);
              const activeBefore = getOrchestrationCounts(state).active;
              const dispatchId = `d${at}`;
              const requested = applyOrchestrationEvent(state, { type: "dispatch_requested", at: at++, expected: expected(), workId: item.id, dispatchId });
              expect(requested.applied).toBe(state.status === "active" && activeBefore < capacity);
              if (!requested.applied) break;
              state = requested.state;
              state = applyChecked(state, { type: "dispatch_bound", at: at++, expected: expected(), workId: item.id, dispatchId, agentId: `a${dispatchId}` });
            }
          } else if (step === "complete") {
            const live = state.work.map((item) => item.dispatches.at(-1)).find((d) => d && (d.status === "queued" || d.status === "running"));
            if (live?.agentId) state = applyChecked(state, { type: "dispatch_awaiting_verify", at: at++, expected: expected(), agentId: live.agentId, result: "done" });
          } else if (step === "pass" || step === "fail") {
            const verifying = state.work.map((item) => item.dispatches.at(-1)).find((d) => d?.status === "verifying");
            if (!verifying?.agentId) continue;
            const before = structuredClone(state);
            state = applyChecked(state, { type: "dispatch_verified", at: at++, expected: expected(), agentId: verifying.agentId, verify: { passed: step === "pass", exitCode: step === "pass" ? 0 : 1, durationMs: 1 } });
            const again = applyOrchestrationEvent(state, { type: "dispatch_verified", at: at++, expected: expected(), agentId: verifying.agentId, verify: { passed: true, exitCode: 0, durationMs: 1 } });
            expect(again.applied).toBe(false);
            expect(before.work.flatMap((item) => item.dispatches).filter((d) => d.status === "verifying").length - 1)
              .toBe(state.work.flatMap((item) => item.dispatches).filter((d) => d.status === "verifying").length);
          } else if (step === "adopt") {
            const next = { sessionId: owner.sessionId, runtimeId: `runtime-${at}`, generation: actor.generation + 1 };
            const adopted = applyOrchestrationEvent(state, { type: "owner_adopted", at: state.owner.leaseExpiresAt + 1, expectedRevision: state.revision, owner: next });
            if (adopted.applied) {
              const verifyingBefore = state.work.filter((item) => item.dispatches.at(-1)?.status === "verifying").map((item) => item.id);
              state = adopted.state;
              actor = next;
              for (const id of verifyingBefore) expect(state.work.find((item) => item.id === id)?.dispatches.at(-1)?.status).toBe("verifying");
            }
          } else if (state.status !== "cancelled") {
            state = applyChecked(state, { type: "cancelled", at: at++, expected: expected() });
            expect(state.work.flatMap((item) => item.dispatches).some((d) => d.status === "verifying")).toBe(false);
          }
          expect(getOrchestrationCounts(state).active).toBeLessThanOrEqual(getOrchestrationCapacity(state));
          const verifyingItems = state.work.filter((item) => item.dispatches.at(-1)?.status === "verifying");
          expect(verifyingItems.every((item) => item.status === "active")).toBe(true);
          expect(validatePersistedOrchestration(structuredClone(state))).toEqual(state);
        }
      },
    ), propertyOptions());
  });

  it("rejects arbitrary stale revisions without mutation", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 10_000 }), (staleRevision) => {
        const state = createOrchestrationState({ goal: "batch", work: [{ prompt: "work" }] }, owner, 0);
        const result = applyOrchestrationEvent(state, {
          type: "dispatch_requested",
          at: 1,
          expected: { revision: staleRevision, ownerRuntimeId: owner.runtimeId, generation: owner.generation },
          workId: "1",
          dispatchId: "dispatch",
        });
        expect(result).toEqual({ applied: false, state, reason: "stale_revision" });
      }),
      propertyOptions(),
    );
  });
});
