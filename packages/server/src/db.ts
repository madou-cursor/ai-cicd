import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  OrchestratorEvent,
  RepoRef,
  RunState,
  StageResult,
  Verdict,
} from "@ai-cicd/core";

export class RunStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        pipeline_name TEXT NOT NULL,
        status TEXT NOT NULL,
        cwd TEXT NOT NULL,
        runtime TEXT NOT NULL,
        repos TEXT,
        current_stage_index INTEGER NOT NULL DEFAULT 0,
        production_readiness_score REAL,
        has_prior_failure INTEGER NOT NULL DEFAULT 0,
        pending_approval TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stage_results (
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

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id)
      );
    `);

    // Idempotent column upgrade for databases created before the `repos`
    // column existed. SQLite throws `duplicate column name` if it already
    // exists, which we swallow.
    try {
      this.db.exec(`ALTER TABLE runs ADD COLUMN repos TEXT`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name/i.test(message)) {
        throw err;
      }
    }
  }

  saveRun(state: RunState): void {
    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO runs (
        id, pipeline_name, status, cwd, runtime, repos, current_stage_index,
        production_readiness_score, has_prior_failure, pending_approval,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insert.run(
      state.id,
      state.pipelineName,
      state.status,
      state.cwd,
      state.runtime,
      state.repos ? JSON.stringify(state.repos) : null,
      state.currentStageIndex,
      state.productionReadinessScore ?? null,
      state.hasPriorFailure ? 1 : 0,
      state.pendingApproval ? JSON.stringify(state.pendingApproval) : null,
      state.createdAt,
      state.updatedAt,
    );

    const stageStmt = this.db.prepare(`
      INSERT OR REPLACE INTO stage_results (
        run_id, stage_id, status, exit_code, output, verdict,
        sdk_run_id, agent_id, started_at, finished_at, logs
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const stage of state.stages) {
      stageStmt.run(
        state.id,
        stage.stageId,
        stage.status,
        stage.exitCode ?? null,
        stage.output ?? null,
        stage.verdict ? JSON.stringify(stage.verdict) : null,
        stage.sdkRunId ?? null,
        stage.agentId ?? null,
        stage.startedAt ?? null,
        stage.finishedAt ?? null,
        JSON.stringify(stage.logs),
      );
    }
  }

  getRun(runId: string): RunState | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE id = ?`)
      .get(runId) as Record<string, unknown> | undefined;

    if (!row) return null;

    const stages = this.db
      .prepare(`SELECT * FROM stage_results WHERE run_id = ? ORDER BY rowid`)
      .all(runId) as Array<Record<string, unknown>>;

    return {
      id: String(row.id),
      pipelineName: String(row.pipeline_name),
      status: row.status as RunState["status"],
      cwd: String(row.cwd),
      runtime: row.runtime as RunState["runtime"],
      repos: row.repos
        ? (JSON.parse(String(row.repos)) as RepoRef[])
        : undefined,
      currentStageIndex: Number(row.current_stage_index),
      productionReadinessScore:
        row.production_readiness_score !== null
          ? Number(row.production_readiness_score)
          : undefined,
      hasPriorFailure: Boolean(row.has_prior_failure),
      pendingApproval: row.pending_approval
        ? (JSON.parse(String(row.pending_approval)) as RunState["pendingApproval"])
        : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      stages: stages.map((s) => ({
        stageId: String(s.stage_id),
        status: s.status as StageResult["status"],
        exitCode: s.exit_code !== null ? Number(s.exit_code) : undefined,
        output: s.output ? String(s.output) : undefined,
        verdict: s.verdict
          ? (JSON.parse(String(s.verdict)) as Verdict)
          : undefined,
        sdkRunId: s.sdk_run_id ? String(s.sdk_run_id) : undefined,
        agentId: s.agent_id ? String(s.agent_id) : undefined,
        startedAt: s.started_at ? String(s.started_at) : undefined,
        finishedAt: s.finished_at ? String(s.finished_at) : undefined,
        logs: JSON.parse(String(s.logs)),
      })),
    };
  }

  listRuns(): RunState[] {
    const rows = this.db
      .prepare(`SELECT id FROM runs ORDER BY created_at DESC LIMIT 50`)
      .all() as Array<{ id: string }>;
    return rows
      .map((r) => this.getRun(r.id))
      .filter((r): r is RunState => r !== null);
  }

  saveEvent(runId: string, event: OrchestratorEvent): void {
    this.db
      .prepare(
        `INSERT INTO events (run_id, type, payload, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(runId, event.type, JSON.stringify(event), new Date().toISOString());
  }

  getEvents(runId: string): OrchestratorEvent[] {
    const rows = this.db
      .prepare(`SELECT payload FROM events WHERE run_id = ? ORDER BY id`)
      .all(runId) as Array<{ payload: string }>;
    return rows.map((r) => JSON.parse(r.payload) as OrchestratorEvent);
  }
}
