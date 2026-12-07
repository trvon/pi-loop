import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { reduceLoopState } from "../../src/loop-reducer.js";
import type { LoopPauseKind, WorkflowAdmissionRecord, WorkflowDefinition } from "../../src/types.js";
import { createWorkflowRun, transitionWorkflowRun } from "../../src/workflow-reducer.js";
import { reviseWorkflowRun } from "../../src/workflow-revision.js";
import { propertyOptions } from "./config.js";

const definition: WorkflowDefinition = {
  version: 1,
  initialState: "left",
  states: {
    left: { prompt: "left", on: { next: "right", finish: "done" } },
    right: { prompt: "right", on: { next: "left", finish: "done" } },
    done: { prompt: "done", terminal: "completed" },
  },
};

describe("workflow properties", () => {
  it("applies declared edges exactly once and keeps failed transitions immutable", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("next", "finish", "invalid"), { maxLength: 100 }),
        (outcomes) => {
          let run = createWorkflowRun(definition, 0);
          let appliedCount = 0;

          outcomes.forEach((outcome, index) => {
            const before = structuredClone(run);
            const source = run.currentState;
            const target = run.definition.states[source]?.on?.[outcome];
            const result = transitionWorkflowRun(run, { outcome }, index + 1);

            if (target && !run.definition.states[source]?.terminal) {
              expect(result.applied).toBe(true);
              if (!result.applied) return;
              appliedCount++;
              expect(result.run.currentState).toBe(target);
              expect(result.run.transitionSeq).toBe(appliedCount);
              expect(result.run.lastTransition).toMatchObject({
                from: source,
                to: target,
                outcome,
                sequence: appliedCount,
              });
              run = result.run;
            } else {
              expect(result.applied).toBe(false);
              expect(run).toEqual(before);
            }
          });

          expect(run.transitionSeq).toBe(appliedCount);
          expect(Object.values(run.attemptsByState).reduce((sum, count) => sum + count, 0)).toBe(
            appliedCount + 1,
          );
        },
      ),
      propertyOptions(),
    );
  });

  it("never advances a self-loop beyond its declared attempt bound", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 50 }),
        (maxAttempts, requestedTransitions) => {
          const bounded: WorkflowDefinition = {
            version: 1,
            initialState: "retry",
            states: {
              retry: { prompt: "Retry.", maxAttempts, on: { again: "retry", done: "done" } },
              done: { prompt: "Done.", terminal: "completed" },
            },
          };
          let run = createWorkflowRun(bounded, 0);
          let applied = 0;

          for (let index = 0; index < requestedTransitions; index++) {
            const before = structuredClone(run);
            const result = transitionWorkflowRun(run, { outcome: "again" }, index + 1);
            if (applied < maxAttempts - 1) {
              expect(result.applied).toBe(true);
              if (!result.applied) return;
              run = result.run;
              applied++;
            } else {
              expect(result).toMatchObject({ applied: false, failure: { code: "target_exhausted" } });
              expect(run).toEqual(before);
            }
          }

          expect(run.transitionSeq).toBe(applied);
          expect(run.attemptsByState.retry).toBe(applied + 1);
          expect(run.attemptsByState.retry).toBeLessThanOrEqual(maxAttempts);
        },
      ),
      propertyOptions(),
    );
  });

  it("revision success changes only definition audit fields and rejection is immutable", () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ._-]{0,40}$/).filter((prompt) => prompt.trim() !== "" && prompt !== "right"),
        fc.string({ minLength: 1, maxLength: 80 }).filter((reason) => reason.trim() !== ""),
        (prompt, reason) => {
          const actor = { sessionId: "property-session", runtimeId: "property-runtime" };
          const run = createWorkflowRun(definition, 0);
          const before = structuredClone(run);
          const result = reviseWorkflowRun(run, {
            expectedRevision: 1,
            expectedState: "left",
            expectedTransitionSeq: 0,
            reason,
            changes: [{ op: "revise_state", stateId: "right", prompt }],
            actor,
          }, 1);

          expect(result.applied).toBe(true);
          if (!result.applied) return;
          expect(result.run).toMatchObject({
            currentState: before.currentState,
            transitionSeq: before.transitionSeq,
            stateEnteredAt: before.stateEnteredAt,
            attemptsByState: before.attemptsByState,
            stateFireCounts: before.stateFireCounts,
            activeExecution: before.activeExecution,
            definitionRevision: 2,
            revisionHistory: [{ revision: 1, definition: before.definition }],
          });
          expect(result.run.definition.states.right?.prompt).toBe(prompt);
          expect(run).toEqual(before);

          const stale = reviseWorkflowRun(run, {
            expectedRevision: 2,
            expectedState: "left",
            expectedTransitionSeq: 0,
            reason,
            changes: [{ op: "revise_state", stateId: "right", prompt }],
            actor,
          }, 2);
          expect(stale).toMatchObject({ applied: false, failure: { code: "revision_conflict" } });
          expect(run).toEqual(before);
        },
      ),
      propertyOptions(),
    );
  });

  it("reissues beyond 32 versions without changing transition or lease authority", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ._-]{0,40}$/).filter((prompt) => prompt.trim() !== ""),
          { minLength: 33, maxLength: 40 },
        ),
        (prompts) => {
          const actor = { sessionId: "property-session", runtimeId: "property-runtime" };
          const taskDefinition: WorkflowDefinition = {
            version: 1,
            initialState: "work",
            states: {
              work: {
                prompt: "Original.",
                task: { subject: "Original", description: "Original work." },
                on: { done: "complete" },
              },
              complete: { prompt: "Complete.", terminal: "completed" },
            },
          };
          let run = createWorkflowRun(taskDefinition, 0, actor);

          prompts.forEach((prompt, index) => {
            const before = structuredClone(run);
            const result = reviseWorkflowRun(run, {
              expectedRevision: index + 1,
              expectedState: "work",
              expectedTransitionSeq: 0,
              reason: `Reissue ${index + 1}`,
              changes: [{
                op: "reissue_state",
                stateId: "work",
                prompt,
                task: { subject: `Work ${index + 1}`, description: prompt },
              }],
              actor,
            }, index + 1);

            expect(result.applied).toBe(true);
            if (!result.applied) return;
            expect(result.run).toMatchObject({
              currentState: "work",
              transitionSeq: 0,
              definitionRevision: index + 2,
              activeExecution: {
                id: `work:0:r${index + 2}`,
                lease: before.activeExecution?.lease,
              },
            });
            expect(result.run.revisionHistory.map((record) => record.revision)).toEqual(
              Array.from({ length: index + 1 }, (_, i) => i + 1),
            );
            expect(result.run.executionHistory).toHaveLength(index + 1);
            expect(result.run.executionHistory?.at(-1)).toMatchObject({
              id: before.activeExecution?.id,
              status: "cancelled",
              lease: undefined,
            });
            expect(run).toEqual(before);
            run = result.run;
          });
        },
      ),
      // Each run applies 33-40 revisions against a growing history (about 16 ms), so an
      // uncapped FC_NUM_RUNS=10000 campaign cannot finish inside the test timeout.
      propertyOptions(100, 500),
    );
  });

  it("rejects in-place active-state edits and fails closed on stale revision/sequence CAS", () => {
    type Step = "transition" | "add_and_redirect" | "revise_active" | "stale_revision" | "stale_sequence";
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Step>("transition", "add_and_redirect", "revise_active", "stale_revision", "stale_sequence"), { minLength: 1, maxLength: 30 }),
        (steps) => {
          const actor = { sessionId: "property-session", runtimeId: "property-runtime" };
          let run = createWorkflowRun(definition, 0, actor);
          let addedCount = 0;

          steps.forEach((step, index) => {
            const at = index + 1;
            const before = structuredClone(run);

            if (step === "transition") {
              const result = transitionWorkflowRun(run, { outcome: "next", actor }, at);
              const target = run.definition.states[run.currentState]?.on?.next;
              expect(result.applied).toBe(Boolean(target));
              if (result.applied) run = result.run;
              else expect(run).toEqual(before);
              return;
            }

            if (step === "revise_active") {
              // Active instructions are never mutated in place via revise_state.
              const rejected = reviseWorkflowRun(run, {
                expectedRevision: run.definitionRevision,
                expectedState: run.currentState,
                expectedTransitionSeq: run.transitionSeq,
                reason: "Attempt illegal in-place edit",
                changes: [{ op: "revise_state", stateId: run.currentState, prompt: `illegal ${at}` }],
                actor,
              }, at);
              expect(rejected.applied).toBe(false);
              expect(run).toEqual(before);
              return;
            }

            if (step === "stale_revision") {
              const stale = reviseWorkflowRun(run, {
                expectedRevision: run.definitionRevision - 1,
                expectedState: run.currentState,
                expectedTransitionSeq: run.transitionSeq,
                reason: "Stale revision CAS",
                changes: [{ op: "revise_state", stateId: run.currentState === "left" ? "right" : "left", prompt: `stale ${at}` }],
                actor,
              }, at);
              expect(stale).toMatchObject({ applied: false, failure: { code: "revision_conflict" } });
              expect(run).toEqual(before);
              return;
            }

            if (step === "stale_sequence") {
              const stale = reviseWorkflowRun(run, {
                expectedRevision: run.definitionRevision,
                expectedState: run.currentState,
                expectedTransitionSeq: run.transitionSeq - 1,
                reason: "Stale sequence CAS",
                changes: [{ op: "revise_state", stateId: run.currentState === "left" ? "right" : "left", prompt: `stale-seq ${at}` }],
                actor,
              }, at);
              expect(stale).toMatchObject({ applied: false, failure: { code: "run_conflict" } });
              expect(run).toEqual(before);
              return;
            }

            const newStateId = `step-${++addedCount}`;
            const previousNext = run.definition.states[run.currentState]?.on?.next ?? run.currentState;
            const revised = reviseWorkflowRun(run, {
              expectedRevision: run.definitionRevision,
              expectedState: run.currentState,
              expectedTransitionSeq: run.transitionSeq,
              reason: `Add ${newStateId}`,
              changes: [
                { op: "add_state", stateId: newStateId, state: { prompt: `work ${newStateId}`, on: { next: previousNext, finish: "done" } } },
                { op: "redirect_transition", from: run.currentState, outcome: "next", expectedTo: previousNext, to: newStateId },
              ],
              actor,
            }, at);
            expect(revised.applied, revised.applied ? undefined : revised.error).toBe(true);
            if (revised.applied) {
              expect(revised.run.definitionRevision).toBe(before.definitionRevision + 1);
              expect(revised.run.activeExecution).toEqual(before.activeExecution);
              expect(revised.run.revisionHistory).toHaveLength(before.revisionHistory.length + 1);
              expect(run).toEqual(before);
              run = revised.run;
            }
          });
        },
      ),
      propertyOptions(),
    );
  });

  it("gates paused-terminal transitions on valid admission records and rejects invalid ones state-preservingly", () => {
    const pausedDef: WorkflowDefinition = {
      version: 1,
      initialState: "work",
      states: {
        work: { prompt: "Do work.", on: { blocked: "blocked", done: "done" } },
        blocked: { prompt: "Paused on blocker.", terminal: "paused" },
        done: { prompt: "Done.", terminal: "completed" },
      },
    };
    const admissionCase = fc.oneof(
      fc.record({
        valid: fc.constant(true as const),
        record: fc.record<WorkflowAdmissionRecord>({
          claimClass: fc.constantFrom("environmental", "user_authority"),
          provider: fc.stringMatching(/^[a-z][a-z0-9_-]{0,15}$/),
          subject: fc.stringMatching(/^[a-z][a-z0-9_.:-]{0,24}$/),
          fact: fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/),
          expected: fc.oneof(fc.boolean(), fc.integer({ min: -100, max: 100 }), fc.constant(null), fc.string({ maxLength: 32 })),
          observations: fc.array(fc.stringMatching(/^[a-z0-9@._-]{1,20}$/), { minLength: 1, maxLength: 4 }),
          decidedAt: fc.integer({ min: 1, max: 1_000_000 }),
        }),
      }),
      fc.constantFrom<
        { valid: false; record: WorkflowAdmissionRecord | undefined }
      >(
        { valid: false, record: undefined },
        { valid: false, record: { claimClass: "environmental", provider: "", subject: "s", fact: "f", expected: true, observations: ["p@1"], decidedAt: 1 } },
        { valid: false, record: { claimClass: "environmental", provider: "p", subject: "s", fact: "f", expected: true, observations: [], decidedAt: 1 } },
        { valid: false, record: { claimClass: "environmental", provider: "p", subject: "s", fact: "f", expected: Number.NaN, observations: ["p@1"], decidedAt: 1 } },
      ),
    );

    fc.assert(
      fc.property(admissionCase, ({ valid, record }) => {
        const run = createWorkflowRun(pausedDef, 0);
        const before = structuredClone(run);
        const result = transitionWorkflowRun(run, { outcome: "blocked", evidence: "blocked", admission: record }, 10);
        expect(result.applied).toBe(valid);
        expect(run).toEqual(before);
        if (result.applied) {
          expect(result.terminal).toBe("paused");
          expect(result.run.currentState).toBe("blocked");
          expect(result.run.lastTransition?.admission).toEqual(record);
        }
      }),
      propertyOptions(),
    );
  });

  it("permits reissue_state on paused workflows only for administrative pauses", () => {
    const actor = { sessionId: "session-a", runtimeId: "runtime-a" };
    const taskDef: WorkflowDefinition = {
      version: 1,
      initialState: "work",
      states: {
        work: { prompt: "Original.", task: { subject: "Work", description: "Do work." }, on: { done: "done" } },
        done: { prompt: "Done.", terminal: "completed" },
      },
    };
    fc.assert(
      fc.property(
        fc.constantFrom<LoopPauseKind>("administrative", "controller_limit", "semantic_terminal", "orchestration_settlement"),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .-]{1,30}$/),
        (pauseKind, nextPrompt) => {
          let state = reduceLoopState(
            { nextId: 1, loopsById: {} },
            {
              type: "LOOP_CREATED",
              at: 1,
              source: "tool",
              payload: { prompt: "Work", trigger: { type: "dynamic" }, recurring: true, workflow: taskDef, actor, expiresAt: 100_000 },
            },
          ).state;
          state = reduceLoopState(state, {
            type: "LOOP_PAUSED",
            at: 2,
            source: "system",
            payload: { id: "1", kind: pauseKind, reason: `paused (${pauseKind})` },
          }).state;
          const before = structuredClone(state);
          const revised = reduceLoopState(state, {
            type: "LOOP_WORKFLOW_REVISED",
            at: 3,
            source: "tool",
            payload: {
              id: "1",
              expectedRevision: 1,
              expectedState: "work",
              expectedTransitionSeq: 0,
              reason: "Reissue paused instructions",
              changes: [{ op: "reissue_state", stateId: "work", prompt: nextPrompt }],
              actor,
            },
          });

          expect(state).toEqual(before);
          if (pauseKind === "administrative") {
            expect(revised.effects.some((effect) => effect.type === "PERSIST_LOOP")).toBe(true);
            expect(revised.state.loopsById["1"]?.workflow?.definitionRevision).toBe(2);
            expect(revised.state.loopsById["1"]?.workflow?.activeExecution?.id).toBe("work:0:r2");
          } else {
            expect(revised.state).toBe(state);
            expect(revised.effects).toEqual([{
              type: "WORKFLOW_REVISION_REJECTED",
              entityType: "loop",
              entityId: "1",
              payload: {
                error: expect.any(String),
                failure: { code: "workflow_paused", message: expect.any(String) },
              },
            }]);
          }
        },
      ),
      propertyOptions(),
    );
  });
});
