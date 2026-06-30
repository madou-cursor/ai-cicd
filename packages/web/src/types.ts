export type RunStatus =
  | "pending"
  | "running"
  | "awaiting_human"
  | "passed"
  | "failed"
  | "cancelled";

export type StageStatus =
  | "pending"
  | "running"
  | "passed"
  | "failed"
  | "skipped"
  | "awaiting_human";

export interface Verdict {
  decision: "pass" | "fail" | "needs_human";
  confidence: number;
  summary: string;
  evidence: string[];
  suggestedFixes?: string[];
}

export interface LogEntry {
  timestamp: string;
  level: "info" | "error" | "stdout" | "stderr" | "agent";
  message: string;
}

export interface StageResult {
  stageId: string;
  status: StageStatus;
  exitCode?: number;
  output?: string;
  verdict?: Verdict;
  sdkRunId?: string;
  agentId?: string;
  startedAt?: string;
  finishedAt?: string;
  logs: LogEntry[];
}

export interface RunState {
  id: string;
  pipelineName: string;
  status: RunStatus;
  cwd: string;
  runtime: "local" | "cloud";
  stages: StageResult[];
  currentStageIndex: number;
  productionReadinessScore?: number;
  createdAt: string;
  updatedAt: string;
  pendingApproval?: {
    stageId: string;
    verdict: Verdict;
    message: string;
  };
}

export interface PipelineInfo {
  name: string;
  file: string;
}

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
