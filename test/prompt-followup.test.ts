import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createNativeSession } from "../benchmarks/native-session.js";
import { continueAfterLookup, followups } from "../benchmarks/prompt-followup.js";

it("only simulates scenario-specific inspections, never a launch, a mixed batch or a fourth turn", () => {
  const profile = followups.find(s => s.id === "profile")!;
  const lookup = { id: "a", name: "bash", arguments: { command: "ls -l ./profile" } };
  const launch = { ...lookup, id: "b", arguments: { command: "ls -l ./profile && ./profile" } };
  const replies = new Map<string, string>();
  expect(continueAfterLookup(profile, [lookup, launch], replies, 1)).toBe(false);
  expect(continueAfterLookup(profile, [launch], replies, 1)).toBe(false);
  expect(continueAfterLookup(profile, [lookup], replies, 1)).toBe(true);
  expect(continueAfterLookup(profile, [lookup], replies, 2)).toBe(false);
  expect(continueAfterLookup(profile, [{ ...lookup, id: "c" }], replies, 3)).toBe(false);
  expect([...replies.keys()]).toEqual(["a"]);
});

it("only supplies a batch when every inspection is recognized and uniquely identified", () => {
  const task = followups.find(s => s.id === "TaskUpdate")!;
  const read = { id: "a", name: "TaskGet", arguments: { id: "14" } };
  const list = { id: "b", name: "LoopList", arguments: {} };
  const replies = new Map<string, string>();
  expect(continueAfterLookup(task, [read, read], replies, 1)).toBe(false);
  expect(continueAfterLookup(task, [list, { ...read, arguments: { id: "15" } }], replies, 1)).toBe(false);
  expect(replies.size).toBe(0);
  expect(continueAfterLookup(task, [read, list], replies, 1)).toBe(true);
  expect(replies.size).toBe(2);
});

it("projects a synthetic observation to the next provider request without executing the tool", async () => {
  const replies = new Map<string, string>();
  const results: unknown[] = [];
  const fixture = await createNativeSession({
    simulatedLookups: replies,
    onRequest(context) {
      for (const message of context.messages) if (message.role === "toolResult") results.push(message);
    },
  });
  try {
    fixture.session.subscribe(event => {
      if (event.type !== "message_end" || event.message.role !== "assistant") return;
      for (const block of event.message.content) if (block.type === "toolCall") replies.set(block.id, "synthetic observation");
    });
    const result = await fixture.call("bash", { command: "touch forbidden-file" });
    expect(result.isError).toBe(true);
    expect(existsSync(join(fixture.workspace, "forbidden-file"))).toBe(false);
    expect(results).toContainEqual(expect.objectContaining({ isError: false, content: [{ type: "text", text: "synthetic observation" }] }));
  } finally {
    await fixture.close();
  }
});
