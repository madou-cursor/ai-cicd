export type Autonomy = "auto" | "confirm" | "manual";
export type OnFail = "block" | "escalate";
export type Runtime = "local" | "cloud";
export type StageType = "command" | "agent" | "gate";
export type VerdictDecision = "pass" | "fail" | "needs_human";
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
  decision: VerdictDecision;
  confidence: number;
  summary: string;
  evidence: string[];
  suggestedFixes?: string[];
}

export interface RepoRef {
  url: string;
  startingRef?: string;
}

export interface RepositoryDefinition {
  id: string;
  name: string;
  runtime: Runtime;
  path?: string;
  url?: string;
  startingRef?: string;
}

export interface RepositoriesDocument {
  repositories: RepositoryDefinition[];
}

export interface ResolvedRepository {
  cwd: string;
  repos?: RepoRef[];
  repository: RepositoryDefinition;
}

export interface StageProfile {
  id: string;
  promptTemplate: string;
  model?: string;
  runtime?: Runtime;
  autonomy?: Autonomy;
  confidenceThreshold?: number;
  verdictSchema?: string;
}

interface StageBase {
  id: string;
  when?: "always" | "on_failure";
  onFail?: OnFail;
  autonomy?: Autonomy;
  confidenceThreshold?: number;
  autoFix?: boolean;
  runtime?: Runtime;
}

export interface CommandStage extends StageBase {
  type: "command";
  run: string;
}

export interface AgentStage extends StageBase {
  type: "agent";
  profile: string;
}

export interface GateStage extends StageBase {
  type: "gate";
  profile: string;
}

export type Stage = CommandStage | AgentStage | GateStage;

export interface PipelineDefinition {
  name: string;
  runtime: Runtime;
  repos?: RepoRef[];
  stages: Stage[];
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

export interface PendingApproval {
  stageId: string;
  verdict: Verdict;
  message: string;
}

export interface RunState {
  id: string;
  pipelineName: string;
  status: RunStatus;
  cwd: string;
  runtime: Runtime;
  repos?: RepoRef[];
  stages: StageResult[];
  currentStageIndex: number;
  productionReadinessScore?: number;
  createdAt: string;
  updatedAt: string;
  pendingApproval?: PendingApproval;
  hasPriorFailure: boolean;
}

export interface RunContext {
  runId: string;
  cwd: string;
  runtime: Runtime;
  repos?: RepoRef[];
  apiKey: string;
  pipelineName: string;
  stageResults: StageResult[];
  hasPriorFailure: boolean;
}

export interface PolicyDecision {
  action: "advance" | "block" | "escalate" | "retry";
  reason: string;
}

export interface ApprovalDecision {
  approved: boolean;
  comment?: string;
}
