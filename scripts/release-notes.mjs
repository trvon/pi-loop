import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Release Please publishes the text between the two standalone separators, not the PR footer.
export function decorate(body) {
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(newline);
  const start = lines.indexOf("---");
  const end = lines.lastIndexOf("---");
  const notes = lines.slice(start + 1, end).join("\n").trim();
  const date = /^## .+ \(\d{4}-(0[1-9]|1[012])-\d{2}\)$/m.exec(notes);
  if (start < 0 || end <= start || !date) throw new Error("Unexpected Release Please notes format; PR unchanged");
  if (/^#{2,3} Thanks\s*$/im.test(notes)) return body;
  const thanks = "Thanks to everyone who used pi-loop, reported a bug, or contributed to this release!";
  const greeting = date[1] === "12" ? `${thanks} Wishing you all a wonderful holiday season and a happy New Year!`
    : date[1] === "01" ? `Happy New Year! ${thanks}` : thanks;
  lines.splice(end, 0, "### Thanks", "", greeting, "");
  return lines.join(newline);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_REPOSITORY: repo, RELEASE_PR: number } = process.env;
  if (!repo || !/^\d+$/.test(number)) throw new Error("Expected a repository and release PR number");
  const path = `repos/${repo}/pulls/${number}`;
  const pr = JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8" }));
  if (pr.state !== "open" || pr.head.repo.full_name !== repo || !pr.head.ref.startsWith("release-please--")) {
    throw new Error("Not an open release branch in this repository");
  }
  const body = decorate(pr.body);
  if (body !== pr.body) {
    execFileSync("gh", ["api", "--method", "PATCH", path, "--input", "-", "--silent"], { input: JSON.stringify({ body }) });
  }
}
