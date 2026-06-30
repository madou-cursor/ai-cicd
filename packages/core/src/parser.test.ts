import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePipelineYaml, parseProfileYaml } from "./parser.js";
import { parseVerdictFromText, verdictFromExitCode } from "./verdict.js";
import { evaluatePolicy } from "./policy.js";

describe("parser", () => {
  it("parses a minimal pipeline", () => {
    const pipeline = parsePipelineYaml(`
name: test-pipeline
runtime: local
stages:
  - id: build
    type: command
    run: npm run build
`);
    assert.equal(pipeline.name, "test-pipeline");
    assert.equal(pipeline.stages.length, 1);
    assert.equal(pipeline.stages[0].type, "command");
  });
});

describe("verdict", () => {
  it("parses fenced JSON verdict", () => {
    const verdict = parseVerdictFromText(`
Some analysis here.
\`\`\`json
{"decision":"pass","confidence":0.9,"summary":"ok","evidence":["tests passed"]}
\`\`\`
`);
    assert.ok(verdict);
    assert.equal(verdict!.decision, "pass");
    assert.equal(verdict!.confidence, 0.9);
  });

  it("creates verdict from exit code", () => {
    const pass = verdictFromExitCode(0, "ok");
    assert.equal(pass.decision, "pass");
    const fail = verdictFromExitCode(1, "error");
    assert.equal(fail.decision, "fail");
  });
});

describe("policy", () => {
  it("escalates on low confidence", () => {
    const decision = evaluatePolicy(
      {
        id: "test",
        type: "command",
        run: "echo",
        confidenceThreshold: 0.9,
      },
      {
        decision: "pass",
        confidence: 0.5,
        summary: "",
        evidence: [],
      },
    );
    assert.equal(decision.action, "escalate");
  });
});

describe("profile parser", () => {
  it("parses a stage profile", () => {
    const profile = parseProfileYaml(`
id: my-profile
promptTemplate: "Do something"
model: composer-2.5
`);
    assert.equal(profile.id, "my-profile");
  });
});
