import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type LoopReducerEvent,
  type LoopReducerState,
  reduceLoopState,
} from "../../src/loop-reducer.js";
import { propertyOptions } from "./config.js";

type LoopCommand = {
  type: "fire" | "pause" | "resume" | "update";
  value: string;
};

const loopCommand = fc.record({
  type: fc.constantFrom<LoopCommand["type"]>("fire", "pause", "resume", "update"),
  value: fc.string({ maxLength: 40 }),
});

function eventFor(command: LoopCommand, at: number): LoopReducerEvent {
  switch (command.type) {
    case "fire":
      return { type: "LOOP_FIRED", at, source: "system", payload: { id: "1" } };
    case "pause":
      return { type: "LOOP_PAUSED", at, source: "system", payload: { id: "1", kind: "administrative" } };
    case "resume":
      return { type: "LOOP_RESUMED", at, source: "system", payload: { id: "1" } };
    case "update":
      return {
        type: "LOOP_DYNAMIC_UPDATED",
        at,
        source: "system",
        payload: { id: "1", prompt: command.value, dynamic: { state: command.value } },
      };
  }
}

function initialLoopState(prompt: string): LoopReducerState {
  return reduceLoopState(
    { nextId: 1, loopsById: {} },
    {
      type: "LOOP_CREATED",
      at: 0,
      source: "system",
      payload: {
        prompt,
        trigger: { type: "dynamic" },
        recurring: true,
        expiresAt: 604_800_000,
      },
    },
  ).state;
}

describe("loop reducer properties", () => {
  it("is deterministic, immutable, and preserves lifecycle invariants", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        fc.array(loopCommand, { maxLength: 100 }),
        (prompt, commands) => {
          let state = initialLoopState(prompt);
          let expectedFireCount = 0;
          let expectedStatus: "active" | "paused" = "active";
          let expectedPrompt = prompt;
          let expectedDynamicState: string | undefined;

          commands.forEach((command, index) => {
            const event = eventFor(command, index + 1);
            const snapshot = structuredClone(state);
            const first = reduceLoopState(state, event);
            const second = reduceLoopState(state, event);

            expect(state).toEqual(snapshot);
            expect(first).toEqual(second);
            expect(first.effects).toHaveLength(1);
            expect(first.effects[0]).toMatchObject({ type: "PERSIST_LOOP", entityId: "1" });
            state = first.state;
            if (command.type === "fire") expectedFireCount++;
            if (command.type === "pause") expectedStatus = "paused";
            if (command.type === "resume") expectedStatus = "active";
            if (command.type === "update") {
              expectedPrompt = command.value;
              expectedDynamicState = command.value;
            }
          });

          expect(Object.keys(state.loopsById)).toEqual(["1"]);
          expect(state.nextId).toBe(2);
          expect(state.loopsById["1"]?.fireCount).toBe(expectedFireCount);
          expect(state.loopsById["1"]?.status).toBe(expectedStatus);
          expect(state.loopsById["1"]?.prompt).toBe(expectedPrompt);
          expect(state.loopsById["1"]?.dynamic?.state).toBe(expectedDynamicState);
        },
      ),
      propertyOptions(),
    );
  });

  it("isolates multiple loops and emits DELETE_LOOP on delete, expire, max-fires, and backlog-empty", () => {
    type MultiOp = {
      target: number;
      kind: "fire" | "pause" | "resume" | "update" | "delete" | "expire" | "max_fires" | "backlog_empty";
      value: string;
    };
    const multiOp = fc.record({
      target: fc.integer({ min: 1, max: 3 }),
      kind: fc.constantFrom<MultiOp["kind"]>(
        "fire",
        "pause",
        "resume",
        "update",
        "delete",
        "expire",
        "max_fires",
        "backlog_empty",
      ),
      value: fc.string({ maxLength: 30 }),
    });

    fc.assert(
      fc.property(fc.array(multiOp, { minLength: 1, maxLength: 40 }), (ops) => {
        let state: LoopReducerState = { nextId: 1, loopsById: {} };
        const alive = new Set<string>();
        for (let i = 1; i <= 3; i++) {
          const created = reduceLoopState(state, {
            type: "LOOP_CREATED",
            at: i,
            source: "system",
            payload: {
              prompt: `loop-${i}`,
              trigger: { type: "dynamic" },
              recurring: true,
              expiresAt: 604_800_000,
            },
          });
          expect(created.effects).toHaveLength(1);
          expect(created.effects[0]).toMatchObject({ type: "PERSIST_LOOP", entityId: String(i) });
          state = created.state;
          alive.add(String(i));
        }

        ops.forEach((op, index) => {
          const id = String(op.target);
          const at = 10 + index;
          const before = structuredClone(state);
          let event: LoopReducerEvent;
          switch (op.kind) {
            case "fire":
              event = { type: "LOOP_FIRED", at, source: "system", payload: { id } };
              break;
            case "pause":
              event = { type: "LOOP_PAUSED", at, source: "system", payload: { id, kind: "administrative" } };
              break;
            case "resume":
              event = { type: "LOOP_RESUMED", at, source: "system", payload: { id } };
              break;
            case "update":
              event = { type: "LOOP_DYNAMIC_UPDATED", at, source: "system", payload: { id, prompt: op.value, dynamic: { state: op.value } } };
              break;
            case "delete":
              event = { type: "LOOP_DELETED", at, source: "tool", payload: { id } };
              break;
            case "expire":
              event = { type: "LOOP_EXPIRED", at, source: "scheduler", payload: { id, reason: "expires_at" } };
              break;
            case "max_fires":
              event = { type: "LOOP_MAX_FIRES_REACHED", at, source: "scheduler", payload: { id } };
              break;
            case "backlog_empty":
              event = { type: "LOOP_BACKLOG_EMPTY", at, source: "system", payload: { id } };
              break;
          }

          const result = reduceLoopState(state, event);
          expect(state).toEqual(before);

          if (!alive.has(id)) {
            expect(result.state).toBe(state);
            expect(result.effects).toEqual([]);
            return;
          }

          // Every untouched sibling loop remains identical.
          for (const sibling of alive) {
            if (sibling !== id) {
              expect(result.state.loopsById[sibling]).toEqual(before.loopsById[sibling]);
            }
          }

          const isRemoval = op.kind === "delete" || op.kind === "expire" || op.kind === "max_fires" || op.kind === "backlog_empty";
          if (isRemoval) {
            expect(result.effects).toEqual([{ type: "DELETE_LOOP", entityType: "loop", entityId: id, payload: { id } }]);
            expect(result.state.loopsById[id]).toBeUndefined();
            alive.delete(id);
          } else {
            expect(result.effects).toHaveLength(1);
            expect(result.effects[0]).toMatchObject({ type: "PERSIST_LOOP", entityId: id });
            if (op.kind === "update") {
              expect(result.state.loopsById[id]?.prompt).toBe(op.value);
              expect(result.state.loopsById[id]?.dynamic?.state).toBe(op.value);
            }
          }
          state = result.state;
        });

        expect(Object.keys(state.loopsById).sort()).toEqual([...alive].sort());
      }),
      propertyOptions(),
    );
  });

  it("treats generated missing IDs as identity no-ops", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 1_000 }), (missingId) => {
        const state = initialLoopState("goal");
        const result = reduceLoopState(state, {
          type: "LOOP_FIRED",
          at: 1,
          source: "system",
          payload: { id: String(missingId) },
        });

        expect(result.state).toBe(state);
        expect(result.effects).toEqual([]);
      }),
      propertyOptions(),
    );
  });
});
