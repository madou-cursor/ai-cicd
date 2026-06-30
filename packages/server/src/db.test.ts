import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RunState } from "@ai-cicd/core";
import { RunStore } from "./db.js";

const tmpRoots: string[] = [];

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "runstore-test-"));
  tmpRoots.push(dir);
  return join(dir, "runs.db");
}

after(() => {
  for (const dir of tmpRoots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeCloudRun(id = "cloud-run-1"): RunState {
  const ts = "2026-01-01T00:00:00.000Z";
  return {
    id,
    pipelineName: "cloud-pipeline",
    status: "running",
    cwd: "/server/root",
    runtime: "cloud",
    repos: [{ url: "https://github.com/example/repo", startingRef: "main" }],
    stages: [
      {
        stageId: "build",
        status: "running",
        logs: [{ timestamp: ts, level: "info", message: "start" }],
      },
    ],
    currentStageIndex: 0,
    createdAt: ts,
    updatedAt: ts,
    hasPriorFailure: false,
  };
}

function makeLocalRun(id = "local-run-1"): RunState {
  const ts = "2026-01-02T00:00:00.000Z";
  return {
    id,
    pipelineName: "local-pipeline",
    status: "passed",
    cwd: "/repos/example",
    runtime: "local",
    stages: [
      {
        stageId: "build",
        status: "passed",
        logs: [],
      },
    ],
    currentStageIndex: 1,
    createdAt: ts,
    updatedAt: ts,
    hasPriorFailure: false,
  };
}

describe("RunStore", () => {
  it("round-trips repos for cloud runs", () => {
    const store = new RunStore(makeDbPath());
    const state = makeCloudRun();

    store.saveRun(state);
    const loaded = store.getRun(state.id);

    assert.ok(loaded, "expected run to be loaded");
    assert.deepEqual(loaded?.repos, state.repos);
    assert.equal(loaded?.runtime, "cloud");
    assert.equal(loaded?.cwd, state.cwd);
  });

  it("leaves repos undefined for local runs", () => {
    const store = new RunStore(makeDbPath());
    const state = makeLocalRun();

    store.saveRun(state);
    const loaded = store.getRun(state.id);

    assert.ok(loaded);
    assert.equal(loaded?.repos, undefined);
  });

  it("listRuns preserves repos", () => {
    const store = new RunStore(makeDbPath());
    const cloud = makeCloudRun("cloud-a");
    const local = makeLocalRun("local-b");

    store.saveRun(cloud);
    store.saveRun(local);

    const all = store.listRuns();
    const cloudLoaded = all.find((r) => r.id === cloud.id);
    const localLoaded = all.find((r) => r.id === local.id);

    assert.ok(cloudLoaded);
    assert.ok(localLoaded);
    assert.deepEqual(cloudLoaded?.repos, cloud.repos);
    assert.equal(localLoaded?.repos, undefined);
  });

  it("migrates existing databases that lack the repos column", () => {
    const dbPath = makeDbPath();

    // Simulate a pre-migration DB: create the `runs` table without the
    // `repos` column, insert a row, then re-open via RunStore.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        pipeline_name TEXT NOT NULL,
        status TEXT NOT NULL,
        cwd TEXT NOT NULL,
        runtime TEXT NOT NULL,
        current_stage_index INTEGER NOT NULL DEFAULT 0,
        production_readiness_score REAL,
        has_prior_failure INTEGER NOT NULL DEFAULT 0,
        pending_approval TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE stage_results (
        run_id TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        output TEXT,
        verdict TEXT,
        sdk_run_id TEXT,
        agent_id TEXT,
        started_at TEXT,
        finished_at TEXT,
        logs TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (run_id, stage_id),
        FOREIGN KEY (run_id) REFERENCES runs(id)
      );
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id)
      );
    `);
    legacy.prepare(
      `INSERT INTO runs (
        id, pipeline_name, status, cwd, runtime, current_stage_index,
        production_readiness_score, has_prior_failure, pending_approval,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "legacy-run",
      "legacy-pipeline",
      "passed",
      "/legacy/cwd",
      "cloud",
      0,
      null,
      0,
      null,
      "2026-01-03T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
    );
    legacy.close();

    // RunStore constructor migrates the schema (adds the `repos` column).
    const store = new RunStore(dbPath);

    // Existing row is readable and has no repos (column added as NULL).
    const legacyLoaded = store.getRun("legacy-run");
    assert.ok(legacyLoaded, "expected legacy run to be loaded after migration");
    assert.equal(legacyLoaded?.repos, undefined);
    assert.equal(legacyLoaded?.cwd, "/legacy/cwd");

    // Writing a new cloud run now persists repos correctly.
    const cloud = makeCloudRun("post-migration");
    store.saveRun(cloud);
    const cloudLoaded = store.getRun(cloud.id);
    assert.deepEqual(cloudLoaded?.repos, cloud.repos);

    // Re-opening the DB again should be a no-op (migration is idempotent).
    const reopened = new RunStore(dbPath);
    const stillThere = reopened.getRun(cloud.id);
    assert.deepEqual(stillThere?.repos, cloud.repos);
  });
});
