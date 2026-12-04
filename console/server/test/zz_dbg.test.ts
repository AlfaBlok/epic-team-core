import { it } from "vitest";
import fs from "node:fs";
import { parseAsks } from "../src/inbox/asks.js";
import { askGateProblem } from "../src/inbox/askGate.js";
it("dbg", () => {
  const line = fs.readFileSync("/tmp/claude-1000/a95.txt", "utf8").trim();
  const [a] = parseAsks(`## Waiting on\n${line}`);
  console.log(JSON.stringify({ q: a.question.slice(-200), options: a.options, ask: a.ask }));
  console.log(askGateProblem(a));
});
