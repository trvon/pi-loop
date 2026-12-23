import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decorate } from "../scripts/release-notes.mjs";

const notes = "## 0.8.9 (2026-12-23)\n\n## What's Changed\n* Monitor notices in #262\n\n## New Contributors\n* @DuanZGit made their first contribution in #262";
const footer = "---\nThis PR was generated with Release Please.";
const body = `Release\n---\n\n${notes}\n\n${footer}`;

it("keeps versioning policy and delegates change and first-contributor lists to GitHub", () => {
  const config = JSON.parse(readFileSync(new URL("../release-please-config.json", import.meta.url), "utf8"));
  expect(config.packages["."]).toMatchObject({ "release-type": "node", "changelog-type": "github", "bump-minor-pre-major": true, "bump-patch-for-minor-pre-major": true });
});

it.each([["12", "holiday season"], ["01", "Happy New Year"], ["07", "Thanks to everyone"]])("adds a single greeting inside the release boundary for month %s", (month, greeting) => {
  const input = body.replace("-12-", `-${month}-`);
  const result = decorate(input);
  expect(result).toContain(input.split("\n\n---")[0]);
  expect(result.split("\n---\n")[1]).toContain(greeting);
  expect(result.endsWith(footer)).toBe(true);
  expect(decorate(result)).toBe(result);
  expect(result.match(/@DuanZGit/g)).toHaveLength(1);
});

it("preserves manual thanks, rejects malformed release bodies and handles CRLF", () => {
  const manual = body.replace(footer, `### Thanks\n\nWelcome!\n\n${footer}`);
  expect(decorate(manual)).toBe(manual);
  expect(() => decorate(notes)).toThrow();
  expect(() => decorate(body.replace("2026-12-23", "unknown"))).toThrow();
  expect(decorate(body.replaceAll("\n", "\r\n"))).toBe(decorate(body).replaceAll("\n", "\r\n"));
});
