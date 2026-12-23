import { expect, it } from "vitest";
import { createNativeSession } from "../benchmarks/native-session.js";
import { promptProfile } from "../benchmarks/prompt-profile.js";
import { promptCases, scorePrompt } from "../benchmarks/prompt-surface.js";
import { wakeCases } from "../benchmarks/prompt-wakes.js";
import budget from "./fixtures/tool-context-budget.json";

it("profiles complete trials only, separating inspection from direct matches", () => {
  const row = { scenario: "task", attempt: 1, observed: "fixture", choice: "TaskGet", outcome: "other-choice", elapsedMs: 10, output: 12 };
  const second = { ...row, attempt: 2, outcome: "matched", elapsedMs: 30 };
  expect(promptProfile([row, second], "fixture", 2)).toMatchObject({
    outcomes: { "inspect-first": 1, matched: 1 }, medianMs: 10, p90Ms: 30, tokens: { input: null, output: 24 },
  });
  expect(() => promptProfile([row, row], "fixture", 2)).toThrow();
  expect(() => promptProfile([row], "fixture", 2)).toThrow();
  expect(() => promptProfile([row], "other", 1)).toThrow();
});

it.each(["full", "compact"])("covers every budgeted tool with a schema-checked %s prompt case", async profile => {
  const fixture = await createNativeSession({ contextProfile: profile === "compact" ? "compact" : undefined, allowTools: [] });
  try {
    const tools = fixture.session.getAllTools();
    expect(promptCases.map(c => c.expected).sort()).toEqual(Object.keys(budget.baseline).sort());
    const wakes = await wakeCases();
    expect(wakes).toHaveLength(7);
    for (const event of wakes) expect(event.prompt).toContain("#7");
    for (const entry of [...promptCases, ...wakes]) {
      const schema = tools.find(t => t.name === entry.expected)?.parameters;
      expect(scorePrompt(entry, entry.expected, entry.example, schema), entry.id).toBe("matched");
      expect(scorePrompt(entry, "bash", entry.example, schema)).toBe("other-choice");
      expect(scorePrompt(entry, entry.expected, { ...entry.example, bogus: true }, schema)).not.toBe("matched");
      for (const key of Object.keys(entry.fields)) {
        expect(scorePrompt(entry, entry.expected, { ...entry.example, [key]: "wrong" }, schema)).not.toBe("matched");
      }
    }
    expect(fixture.calls).toEqual([]);
  } finally {
    await fixture.close();
  }
});
