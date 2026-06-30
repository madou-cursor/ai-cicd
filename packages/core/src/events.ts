import type { LogEntry, StageResult, RunStatus, Verdict } from "./types.js";

export type OrchestratorEvent =
  | { type: "run:started"; runId: string; pipelineName: string }
  | {
      type: "run:finished";
      runId: string;
      status: RunStatus;
      score?: number;
    }
  | {
      type: "stage:started";
      runId: string;
      stageId: string;
      sdkRunId?: string;
      agentId?: string;
    }
  | { type: "stage:log"; runId: string; stageId: string; log: LogEntry }
  | {
      type: "stage:finished";
      runId: string;
      stageId: string;
      result: StageResult;
    }
  | {
      type: "stage:approval_required";
      runId: string;
      stageId: string;
      verdict: Verdict;
      message: string;
    }
  | { type: "stage:skipped"; runId: string; stageId: string; reason: string };

export type EventEmitter = (event: OrchestratorEvent) => void;
