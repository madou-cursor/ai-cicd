import { spawn } from "node:child_process";
import type { CommandStage, LogEntry, RunContext, StageResult } from "../types.js";
import type { EventEmitter } from "../events.js";
import { verdictFromExitCode } from "../verdict.js";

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

export async function runCommandStage(
  stage: CommandStage,
  ctx: RunContext,
  emit: EventEmitter,
): Promise<StageResult> {
  const logs: LogEntry[] = [];
  const startedAt = now();

  emit({ type: "stage:started", runId: ctx.runId, stageId: stage.id });
  logs.push(log(emit, ctx, stage.id, "info", `Running: ${stage.run}`));

  const output = await new Promise<{ exitCode: number; stdout: string; stderr: string }>(
    (resolve) => {
      const child = spawn(stage.run, {
        cwd: ctx.cwd,
        shell: true,
        env: process.env,
      });

      let stdout = "";
      let stderr = "";

      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        stdout += text;
        const entry = log(emit, ctx, stage.id, "stdout", text);
        logs.push(entry);
      });

      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        stderr += text;
        const entry = log(emit, ctx, stage.id, "stderr", text);
        logs.push(entry);
      });

      child.on("close", (code) => {
        resolve({
          exitCode: code ?? 1,
          stdout,
          stderr,
        });
      });

      child.on("error", (err) => {
        stderr += err.message;
        resolve({ exitCode: 1, stdout, stderr });
      });
    },
  );

  const combined = [output.stdout, output.stderr].filter(Boolean).join("\n");
  const verdict = verdictFromExitCode(output.exitCode, combined);
  const status = output.exitCode === 0 ? "passed" : "failed";

  const result: StageResult = {
    stageId: stage.id,
    status,
    exitCode: output.exitCode,
    output: combined,
    verdict,
    startedAt,
    finishedAt: now(),
    logs,
  };

  emit({
    type: "stage:finished",
    runId: ctx.runId,
    stageId: stage.id,
    result,
  });

  return result;
}
