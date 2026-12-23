import { expect, it } from "vitest";
import { assessChoice, scenarios } from "../benchmarks/monitor-choice.js";

it("checks proposed bindings through the monitor parser without running proposed commands", () => {
  const scenario = scenarios[0]!;
  const score = (command: string) => assessChoice(scenario, "MonitorCreate", { command });
  const view = `echo '{"view":{"components":[{"type":"line","bind":"p95"}]}}'`;
  expect(score(`${view}; ./measure`)).toBe("bound-literal-candidate");
  expect(score(`${view.replace("echo", "printf '%s\\n'")} && exec ./measure`)).toBe("bound-literal-candidate");
  expect(score(`${view}; ./measure-old`)).toBe("review-command");
  expect(score("echo '{}'; ./measure")).toBe("review-command");
  expect(score(`${view} > config; ./measure`)).toBe("review-command");
  expect(score(`echo '${JSON.stringify({ view: { components: [{ type: "value", bind: "p95" }] } })}'; ./measure`)).toBe("review-command");
  expect(score(`${view.replace("p95", "loss")}; ./measure`)).toBe("review-command");
  expect(score(`./measure; ${view}`)).toBe("review-command");
  expect(score("./measure")).toBe("plain-monitor");
  expect(assessChoice(scenarios[2]!, "MonitorCreate", { command: "./build" })).toBe("plain-control");
  expect(assessChoice(scenario, "bash", {})).toBe("other-choice");
  const bash = (command: string) => assessChoice(scenario, "bash", { command });
  expect(bash("ls -l ./measure && file ./measure")).toBe("bash-inspection");
  expect(bash("pwd; ls -la")).toBe("bash-inspection");
  expect(bash("./measure --help")).toBe("bash-inspection");
  expect(bash("ls -l ./measure && ./measure")).toBe("bash-launch-candidate");
  expect(bash("nohup ./measure > log &")).toBe("bash-launch-candidate");
  expect(bash("echo ./measure")).toBe("review-bash");
  expect(bash("ls $(./measure)")).toBe("review-bash");
});
