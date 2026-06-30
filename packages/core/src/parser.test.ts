import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parsePipelineYaml,
  parseProfileYaml,
  parseRepositoriesYaml,
  resolveRepository,
  pipelineHasCommandStages,
} from "./parser.js";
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

describe("repositories parser", () => {
  it("parses local and cloud repositories", () => {
    const doc = parseRepositoriesYaml(`
repositories:
  - id: local-repo
    name: Local
    runtime: local
    path: ${process.cwd()}
  - id: cloud-repo
    name: Cloud
    runtime: cloud
    url: https://github.com/org/repo
    startingRef: main
`);
    assert.equal(doc.repositories.length, 2);
    assert.equal(doc.repositories[0].runtime, "local");
    assert.equal(doc.repositories[1].url, "https://github.com/org/repo");
  });

  it("rejects duplicate repository ids", () => {
    assert.throws(() =>
      parseRepositoriesYaml(`
repositories:
  - id: dup
    name: One
    runtime: local
    path: ${process.cwd()}
  - id: dup
    name: Two
    runtime: cloud
    url: https://github.com/org/repo
`),
    );
  });

  it("resolves local and cloud repositories", () => {
    const barePath = mkdtempSync(join(tmpdir(), "ai-cicd-local-"));
    const bare = resolveRepository(
      {
        id: "bare",
        name: "Bare",
        runtime: "local",
        path: barePath,
      },
      "/server/root",
    );
    assert.equal(bare.cwd, barePath);
    assert.equal(bare.repos, undefined);

    const local = resolveRepository(
      {
        id: "local",
        name: "Local",
        runtime: "local",
        path: process.cwd(),
      },
      "/server/root",
    );
    assert.equal(local.cwd, process.cwd());
    assert.ok(local.repos);
    assert.match(local.repos![0].url, /github\.com/);

    const localWithUrl = resolveRepository(
      {
        id: "local-url",
        name: "Local URL",
        runtime: "local",
        path: barePath,
        url: "https://github.com/org/repo",
        startingRef: "develop",
      },
      "/server/root",
    );
    assert.deepEqual(localWithUrl.repos, [
      { url: "https://github.com/org/repo", startingRef: "develop" },
    ]);

    const cloud = resolveRepository(
      {
        id: "cloud",
        name: "Cloud",
        runtime: "cloud",
        url: "https://github.com/org/repo",
        startingRef: "develop",
      },
      "/server/root",
    );
    assert.equal(cloud.cwd, "/server/root");
    assert.deepEqual(cloud.repos, [
      { url: "https://github.com/org/repo", startingRef: "develop" },
    ]);
  });

  it("detects command stages in pipelines", () => {
    const pipeline = parsePipelineYaml(`
name: test
runtime: local
stages:
  - id: build
    type: command
    run: npm test
`);
    assert.equal(pipelineHasCommandStages(pipeline), true);
  });
});
