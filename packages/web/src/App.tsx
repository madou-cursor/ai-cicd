import { useCallback, useEffect, useState } from "react";
import type {
  OrchestratorEvent,
  PipelineInfo,
  RunState,
  StageResult,
} from "./types";

const API = "/api";

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error((err as { message?: string }).message ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

function statusClass(status: string): string {
  return `status-badge status-${status}`;
}

function stageDotClass(status: string): string {
  return `stage-dot ${status}`;
}

function ConfidenceBar({ value }: { value: number }) {
  return (
    <div className="confidence-bar">
      <div
        className="confidence-fill"
        style={{ width: `${Math.round(value * 100)}%` }}
      />
    </div>
  );
}

function LogPanel({ logs }: { logs: StageResult["logs"] }) {
  return (
    <div className="log-panel">
      {logs.length === 0 ? (
        <div className="log-line log-info">No logs yet.</div>
      ) : (
        logs.map((log, i) => (
          <div key={i} className={`log-line log-${log.level}`}>
            [{new Date(log.timestamp).toLocaleTimeString()}] {log.message}
          </div>
        ))
      )}
    </div>
  );
}

function VerdictCard({ verdict }: { verdict: StageResult["verdict"] }) {
  if (!verdict) return null;
  return (
    <div className={`card verdict-card ${verdict.decision}`}>
      <h3>Verdict: {verdict.decision.replace("_", " ")}</h3>
      <p>{verdict.summary}</p>
      <ConfidenceBar value={verdict.confidence} />
      <p className="meta">Confidence: {(verdict.confidence * 100).toFixed(0)}%</p>
      {verdict.evidence.length > 0 && (
        <ul>
          {verdict.evidence.slice(0, 3).map((e, i) => (
            <li key={i} className="meta">
              {e.slice(0, 200)}
              {e.length > 200 ? "…" : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PipelineDAG({
  stages,
  selectedStageId,
  onSelect,
}: {
  stages: StageResult[];
  selectedStageId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="pipeline-dag">
      {stages.map((stage, i) => (
        <div key={stage.stageId}>
          {i > 0 && <div className="dag-connector" />}
          <div className="dag-node">
            <div
              className={`stage-node ${selectedStageId === stage.stageId ? "selected" : ""}`}
              onClick={() => onSelect(stage.stageId)}
            >
              <div className={stageDotClass(stage.status)} />
              <div className="stage-info">
                <div className="name">{stage.stageId}</div>
                <div className="type">
                  <span className={statusClass(stage.status)}>{stage.status}</span>
                </div>
              </div>
              {stage.verdict && (
                <div className="meta">
                  {(stage.verdict.confidence * 100).toFixed(0)}%
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const [pipelines, setPipelines] = useState<PipelineInfo[]>([]);
  const [runs, setRuns] = useState<RunState[]>([]);
  const [activeRun, setActiveRun] = useState<RunState | null>(null);
  const [selectedPipeline, setSelectedPipeline] = useState<string | null>(null);
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPipelines = useCallback(async () => {
    const data = await fetchJson<PipelineInfo[]>(`${API}/pipelines`);
    setPipelines(data);
    if (data.length > 0 && !selectedPipeline) {
      setSelectedPipeline(data[0].file);
    }
  }, [selectedPipeline]);

  const loadRuns = useCallback(async () => {
    const data = await fetchJson<RunState[]>(`${API}/runs`);
    setRuns(data);
  }, []);

  const loadRun = useCallback(async (id: string) => {
    const data = await fetchJson<RunState>(`${API}/runs/${id}`);
    setActiveRun(data);
    if (data.stages.length > 0 && !selectedStageId) {
      setSelectedStageId(data.stages[0].stageId);
    }
  }, [selectedStageId]);

  useEffect(() => {
    loadPipelines().catch((e) => setError(String(e)));
    loadRuns().catch((e) => setError(String(e)));
  }, [loadPipelines, loadRuns]);

  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

    ws.onmessage = (msg) => {
      const event = JSON.parse(msg.data) as OrchestratorEvent;

      if (event.type === "stage:log" && activeRun?.id === event.runId) {
        setActiveRun((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            stages: prev.stages.map((s) =>
              s.stageId === event.stageId
                ? { ...s, logs: [...s.logs, event.log] }
                : s,
            ),
          };
        });
      }

      if (
        (event.type === "stage:finished" ||
          event.type === "run:finished" ||
          event.type === "stage:approval_required" ||
          event.type === "run:started") &&
        (activeRun?.id === event.runId || event.type === "run:started")
      ) {
        loadRun(event.runId).catch(() => {});
        loadRuns().catch(() => {});
      }
    };

    return () => ws.close();
  }, [activeRun?.id, loadRun, loadRuns]);

  const startRun = async () => {
    if (!selectedPipeline) return;
    setLoading(true);
    setError(null);
    try {
      const run = await fetchJson<RunState>(`${API}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pipelineFile: selectedPipeline }),
      });
      setActiveRun(run);
      setSelectedStageId(run.stages[0]?.stageId ?? null);
      await loadRuns();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const submitApproval = async (approved: boolean) => {
    if (!activeRun?.pendingApproval) return;
    await fetchJson(`${API}/runs/${activeRun.id}/approvals/${activeRun.pendingApproval.stageId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved }),
    });
    await loadRun(activeRun.id);
  };

  const selectedStage = activeRun?.stages.find((s) => s.stageId === selectedStageId);

  return (
    <div className="app">
      <header className="header">
        <h1>
          <span>AI</span>-CICD
        </h1>
        <button
          className="btn btn-primary"
          onClick={startRun}
          disabled={loading || !selectedPipeline}
        >
          {loading ? "Starting…" : "Run Pipeline"}
        </button>
      </header>

      <div className="main">
        <aside className="sidebar">
          <div className="card">
            <h2>Pipelines</h2>
            <ul className="pipeline-list">
              {pipelines.map((p) => (
                <li
                  key={p.file}
                  className={`pipeline-item ${selectedPipeline === p.file ? "active" : ""}`}
                  onClick={() => setSelectedPipeline(p.file)}
                >
                  {p.name}
                </li>
              ))}
            </ul>
          </div>

          <div className="card">
            <h2>Recent Runs</h2>
            <ul className="run-list">
              {runs.map((r) => (
                <li
                  key={r.id}
                  className={`run-item ${activeRun?.id === r.id ? "active" : ""}`}
                  onClick={() => {
                    setActiveRun(r);
                    setSelectedStageId(r.stages[0]?.stageId ?? null);
                  }}
                >
                  <div>{r.pipelineName}</div>
                  <span className={statusClass(r.status)}>{r.status}</span>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <main className="content">
          {error && (
            <div className="card" style={{ borderColor: "var(--error)" }}>
              {error}
            </div>
          )}

          {!activeRun ? (
            <div className="empty-state">
              <p>Select a pipeline and click Run Pipeline to start.</p>
            </div>
          ) : (
            <>
              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <h2>{activeRun.pipelineName}</h2>
                    <p className="meta">
                      Run {activeRun.id.slice(0, 8)} · {activeRun.runtime} ·{" "}
                      <span className={statusClass(activeRun.status)}>
                        {activeRun.status}
                      </span>
                    </p>
                  </div>
                  {activeRun.productionReadinessScore !== undefined && (
                    <div style={{ textAlign: "right" }}>
                      <div className="meta">Production readiness</div>
                      <div className="score-display">
                        {(activeRun.productionReadinessScore * 100).toFixed(0)}%
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {activeRun.pendingApproval && (
                <div className="approval-banner">
                  <strong>Human approval required</strong> —{" "}
                  {activeRun.pendingApproval.message}
                  <p className="meta">{activeRun.pendingApproval.verdict.summary}</p>
                  <div className="approval-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() => submitApproval(true)}
                    >
                      Approve
                    </button>
                    <button
                      className="btn btn-danger"
                      onClick={() => submitApproval(false)}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}

              <div className="card">
                <h2>Pipeline</h2>
                <PipelineDAG
                  stages={activeRun.stages}
                  selectedStageId={selectedStageId}
                  onSelect={setSelectedStageId}
                />
              </div>

              {selectedStage && (
                <div className="grid-2">
                  <div className="card">
                    <h2>Stage: {selectedStage.stageId}</h2>
                    <p className="meta">
                      Status:{" "}
                      <span className={statusClass(selectedStage.status)}>
                        {selectedStage.status}
                      </span>
                    </p>
                    {selectedStage.sdkRunId && (
                      <p className="meta">SDK run: {selectedStage.sdkRunId}</p>
                    )}
                    <VerdictCard verdict={selectedStage.verdict} />
                  </div>
                  <div className="card">
                    <h2>Live Logs</h2>
                    <LogPanel logs={selectedStage.logs} />
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
