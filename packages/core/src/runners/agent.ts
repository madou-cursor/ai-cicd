import { Agent, CursorAgentError } from "@cursor/sdk";
import type {
  AgentStage,
  GateStage,
  LogEntry,
  RunContext,
  StageProfile,
  StageResult,
  Verdict,
} from "../types.js";
import type { EventEmitter } from "../events.js";
import {
  defaultGateVerdict,
  parseVerdictFromText,
  verdictFromExitCode,
} from "../verdict.js";

function now(): string {
  return new Date().toISOString();
}

function log(
  emit: EventEmitter,
  ctx: RunContext,
  stageId: string,
  level: LogEntry["level"],
  message: string,
): LogEntry {
  const entry: LogEntry = { timestamp: now(), level, message };
  emit({ type: "stage:log", runId: ctx.runId, stageId, log: entry });
  return entry;
}

function renderPrompt(template: string, ctx: RunContext, stageId: string): string {
  const priorResults = ctx.stageResults
    .map(
      (r) =>
        `- ${r.stageId}: ${r.status}${r.verdict ? ` (${r.verdict.decision}, confidence ${r.verdict.confidence})` : ""}`,
    )
    .join("\n");

  return template
    .replace(/\{\{cwd\}\}/g, ctx.cwd)
    .replace(/\{\{pipeline\}\}/g, ctx.pipelineName)
    .replace(/\{\{stageId\}\}/g, stageId)
    .replace(/\{\{priorResults\}\}/g, priorResults || "None");
}

function extractAssistantText(result: { result?: string | null }): string {
  return result.result ?? "";
}

function streamEventToText(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const e = event as Record<string, unknown>;
  if (e.type !== "assistant") return null;
  const message = e.message as Record<string, unknown> | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return null;
  return content
    .filter((b) => b && typeof b === "object" && (b as { type?: string }).type === "text")
    .map((b) => String((b as { text?: string }).text ?? ""))
    .join("");
}

async function runSdkStage(
  stage: AgentStage | GateStage,
  profile: StageProfile,
  ctx: RunContext,
  emit: EventEmitter,
  isGate: boolean,
): Promise<StageResult> {
  const logs: LogEntry[] = [];
  const startedAt = now();
  const runtime = stage.runtime ?? profile.runtime ?? ctx.runtime;
  const model = stage.type === "agent" ? profile.model : profile.model;
  const modelId = model ?? "composer-2.5";

  const prompt = renderPrompt(profile.promptTemplate, ctx, stage.id);
  let agentId: string | undefined;
  let sdkRunId: string | undefined;
  let assistantText = "";

  emit({ type: "stage:started", runId: ctx.runId, stageId: stage.id });
  logs.push(
    log(
      emit,
      ctx,
      stage.id,
      "info",
      `Starting ${isGate ? "gate" : "agent"} stage (${runtime}) with model ${modelId}`,
    ),
  );

  try {
    const agent = await Agent.create({
      apiKey: ctx.apiKey,
      model: { id: modelId },
      ...(runtime === "cloud"
        ? {
            cloud: {
              repos: ctx.repos ?? [],
              skipReviewerRequest: true,
            },
          }
        : { local: { cwd: ctx.cwd } }),
    });

    try {
      agentId = agent.agentId;
      const run = await agent.send(prompt);
      sdkRunId = run.id;

      emit({
        type: "stage:started",
        runId: ctx.runId,
        stageId: stage.id,
        sdkRunId: run.id,
        agentId: agent.agentId,
      });

      logs.push(
        log(
          emit,
          ctx,
          stage.id,
          "info",
          `SDK run ${run.id} agent ${agent.agentId}`,
        ),
      );

      for await (const event of run.stream()) {
        const text = streamEventToText(event);
        if (text) {
          assistantText += text;
          logs.push(log(emit, ctx, stage.id, "agent", text));
        }
      }

      const result = await run.wait();
      if (!assistantText && result.result) {
        assistantText = extractAssistantText(result);
      }

      if (result.status === "error") {
        const failVerdict: Verdict = {
          decision: "fail",
          confidence: 1,
          summary: "Agent run completed with error status",
          evidence: [assistantText.slice(-2000) || "No output captured"],
        };
        const stageResult: StageResult = {
          stageId: stage.id,
          status: "failed",
          verdict: failVerdict,
          sdkRunId,
          agentId,
          output: assistantText,
          startedAt,
          finishedAt: now(),
          logs,
        };
        emit({
          type: "stage:finished",
          runId: ctx.runId,
          stageId: stage.id,
          result: stageResult,
        });
        return stageResult;
      }

      let verdict = parseVerdictFromText(assistantText);
      if (!verdict) {
        verdict = isGate
          ? defaultGateVerdict(
              "Gate agent did not return structured verdict JSON",
              [assistantText.slice(-2000)],
            )
          : verdictFromExitCode(0, assistantText);
      }

      const status =
        verdict.decision === "fail"
          ? "failed"
          : verdict.decision === "needs_human"
            ? "awaiting_human"
            : "passed";

      const stageResult: StageResult = {
        stageId: stage.id,
        status,
        verdict,
        sdkRunId,
        agentId,
        output: assistantText,
        startedAt,
        finishedAt: now(),
        logs,
      };

      emit({
        type: "stage:finished",
        runId: ctx.runId,
        stageId: stage.id,
        result: stageResult,
      });

      return stageResult;
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  } catch (err) {
    const message =
      err instanceof CursorAgentError
        ? `SDK startup failed: ${err.message} (retryable=${err.isRetryable})`
        : err instanceof Error
          ? err.message
          : String(err);

    logs.push(log(emit, ctx, stage.id, "error", message));

    const stageResult: StageResult = {
      stageId: stage.id,
      status: "failed",
      verdict: {
        decision: "fail",
        confidence: 1,
        summary: message,
        evidence: [],
      },
      sdkRunId,
      agentId,
      startedAt,
      finishedAt: now(),
      logs,
    };

    emit({
      type: "stage:finished",
      runId: ctx.runId,
      stageId: stage.id,
      result: stageResult,
    });

    return stageResult;
  }
}

export async function runAgentStage(
  stage: AgentStage,
  profile: StageProfile,
  ctx: RunContext,
  emit: EventEmitter,
): Promise<StageResult> {
  return runSdkStage(stage, profile, ctx, emit, false);
}

export async function runGateStage(
  stage: GateStage,
  profile: StageProfile,
  ctx: RunContext,
  emit: EventEmitter,
): Promise<StageResult> {
  return runSdkStage(stage, profile, ctx, emit, true);
}
