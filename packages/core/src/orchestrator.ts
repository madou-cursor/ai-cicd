import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import type {
  ApprovalDecision,
  PipelineDefinition,
  RunContext,
  RunState,
  Stage,
  StageProfile,
  StageResult,
  Verdict,
  RepoRef,
} from "./types.js";
import type { EventEmitter } from "./events.js";
import { evaluatePolicy, computeProductionReadinessScore } from "./policy.js";
import { runCommandStage } from "./runners/command.js";
import { runAgentStage, runGateStage } from "./runners/agent.js";
import { parseProfileYaml } from "./parser.js";

function now(): string {
  return new Date().toISOString();
}

export interface OrchestratorOptions {
  pipeline: PipelineDefinition;
  cwd: string;
  apiKey: string;
  profilesDir: string;
  repos?: RepoRef[];
  emit: EventEmitter;
}

type ApprovalResolver = (decision: ApprovalDecision) => void;

export class Orchestrator {
  private readonly pipeline: PipelineDefinition;
  private readonly cwd: string;
  private readonly apiKey: string;
  private readonly profilesDir: string;
  private readonly repos?: RepoRef[];
  private readonly emit: EventEmitter;
  private readonly profiles = new Map<string, StageProfile>();
  private approvalResolvers = new Map<string, ApprovalResolver>();
  private runState: RunState | null = null;
  private autoFixUsed = new Set<string>();

  constructor(options: OrchestratorOptions) {
    this.pipeline = options.pipeline;
    this.cwd = options.cwd;
    this.apiKey = options.apiKey;
    this.profilesDir = options.profilesDir;
    this.repos = options.repos;
    this.emit = options.emit;
    this.loadProfiles();
  }

  private loadProfiles(): void {
    if (!existsSync(this.profilesDir)) return;
    for (const file of readdirSync(this.profilesDir)) {
      if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
      const content = readFileSync(join(this.profilesDir, file), "utf-8");
      const profile = parseProfileYaml(content);
      this.profiles.set(profile.id, profile);
    }
  }

  getRunState(): RunState | null {
    return this.runState;
  }

  resolveApproval(runId: string, decision: ApprovalDecision): boolean {
    const resolver = this.approvalResolvers.get(runId);
    if (!resolver) return false;
    resolver(decision);
    return true;
  }

  private waitForApproval(runId: string): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      this.approvalResolvers.set(runId, resolve);
    });
  }

  private buildContext(runId: string): RunContext {
    if (!this.runState) throw new Error("Run not initialized");
    return {
      runId,
      cwd: this.cwd,
      runtime: this.pipeline.runtime,
      repos: this.repos ?? this.pipeline.repos,
      apiKey: this.apiKey,
      pipelineName: this.pipeline.name,
      stageResults: this.runState.stages.filter((s) => s.status !== "pending"),
      hasPriorFailure: this.runState.hasPriorFailure,
    };
  }

  private shouldSkipStage(stage: Stage): string | null {
    if (stage.when === "on_failure" && !this.runState?.hasPriorFailure) {
      return "Stage runs only on prior failure";
    }
    return null;
  }

  private getProfile(stage: Stage): StageProfile {
    if (stage.type === "command") {
      throw new Error("Command stages do not use profiles");
    }
    const profile = this.profiles.get(stage.profile);
    if (!profile) {
      throw new Error(`Profile not found: ${stage.profile}`);
    }
    return profile;
  }

  private async executeStage(stage: Stage, runId: string): Promise<StageResult> {
    const ctx = this.buildContext(runId);
    if (stage.type === "command") {
      return runCommandStage(stage, ctx, this.emit);
    }
    const profile = this.getProfile(stage);
    if (stage.type === "agent") {
      return runAgentStage(stage, profile, ctx, this.emit);
    }
    return runGateStage(stage, profile, ctx, this.emit);
  }

  private updateStageResult(result: StageResult): void {
    if (!this.runState) return;
    const idx = this.runState.stages.findIndex((s) => s.stageId === result.stageId);
    if (idx >= 0) {
      this.runState.stages[idx] = result;
    }
    if (result.status === "failed") {
      this.runState.hasPriorFailure = true;
    }
    this.runState.updatedAt = now();
  }

  private createSkippedResult(stageId: string, reason: string): StageResult {
    return {
      stageId,
      status: "skipped",
      logs: [
        {
          timestamp: now(),
          level: "info",
          message: reason,
        },
      ],
    };
  }

  async start(): Promise<RunState> {
    const runId = randomUUID();
    const createdAt = now();

    this.runState = {
      id: runId,
      pipelineName: this.pipeline.name,
      status: "running",
      cwd: this.cwd,
      runtime: this.pipeline.runtime,
      repos: this.repos ?? this.pipeline.repos,
      stages: this.pipeline.stages.map((s) => ({
        stageId: s.id,
        status: "pending",
        logs: [],
      })),
      currentStageIndex: 0,
      createdAt,
      updatedAt: createdAt,
      hasPriorFailure: false,
    };

    this.emit({
      type: "run:started",
      runId,
      pipelineName: this.pipeline.name,
    });

    try {
      await this.runStages(runId);
    } catch (err) {
      this.runState.status = "failed";
      this.runState.updatedAt = now();
      this.emit({
        type: "run:finished",
        runId,
        status: "failed",
      });
      throw err;
    }

    return this.runState;
  }

  private async runStages(runId: string): Promise<void> {
    for (let i = 0; i < this.pipeline.stages.length; i++) {
      if (!this.runState) return;
      this.runState.currentStageIndex = i;
      const stage = this.pipeline.stages[i];

      const skipReason = this.shouldSkipStage(stage);
      if (skipReason) {
        const skipped = this.createSkippedResult(stage.id, skipReason);
        this.updateStageResult(skipped);
        this.emit({
          type: "stage:skipped",
          runId,
          stageId: stage.id,
          reason: skipReason,
        });
        this.emit({
          type: "stage:finished",
          runId,
          stageId: stage.id,
          result: skipped,
        });
        continue;
      }

      let result = await this.executeStage(stage, runId);
      this.updateStageResult(result);

      const verdict = result.verdict;
      if (!verdict) continue;

      let policy = evaluatePolicy(stage, verdict);

      while (policy.action === "retry") {
        if (this.autoFixUsed.has(stage.id)) {
          policy = { action: "block", reason: "Auto-fix already attempted" };
          break;
        }
        this.autoFixUsed.add(stage.id);
        result = await this.executeStage(stage, runId);
        this.updateStageResult(result);
        if (!result.verdict) break;
        policy = evaluatePolicy(stage, result.verdict);
      }

      const finalVerdict = result.verdict;
      if (!finalVerdict) continue;

      if (policy.action === "escalate") {
        await this.handleEscalation(runId, stage.id, finalVerdict, policy.reason);
        continue;
      }

      if (policy.action === "block") {
        this.runState!.status = "failed";
        this.runState!.updatedAt = now();
        this.emit({
          type: "run:finished",
          runId,
          status: "failed",
        });
        return;
      }
    }

    const verdicts = this.runState!.stages
      .map((s) => s.verdict)
      .filter((v): v is Verdict => v !== undefined);

    this.runState!.productionReadinessScore =
      computeProductionReadinessScore(verdicts);
    this.runState!.status = "passed";
    this.runState!.updatedAt = now();

    this.emit({
      type: "run:finished",
      runId,
      status: "passed",
      score: this.runState!.productionReadinessScore,
    });
  }

  private async handleEscalation(
    runId: string,
    stageId: string,
    verdict: Verdict,
    message: string,
  ): Promise<void> {
    if (!this.runState) return;

    this.runState.status = "awaiting_human";
    this.runState.pendingApproval = { stageId, verdict, message };
    this.runState.updatedAt = now();

    this.emit({
      type: "stage:approval_required",
      runId,
      stageId,
      verdict,
      message,
    });

    const decision = await this.waitForApproval(runId);
    this.approvalResolvers.delete(runId);
    this.runState.pendingApproval = undefined;

    if (!decision.approved) {
      this.runState.status = "failed";
      this.runState.updatedAt = now();
      this.emit({
        type: "run:finished",
        runId,
        status: "failed",
      });
      throw new Error(`Run rejected at stage ${stageId}`);
    }

    this.runState.status = "running";
    this.runState.updatedAt = now();
  }
}
