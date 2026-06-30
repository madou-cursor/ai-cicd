import type { Verdict, VerdictDecision } from "./types.js";

const VERDICT_BLOCK_RE =
  /```(?:json)?\s*(\{[\s\S]*?"decision"[\s\S]*?\})\s*```/i;

function clampConfidence(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function isValidDecision(value: unknown): value is VerdictDecision {
  return value === "pass" || value === "fail" || value === "needs_human";
}

function normalizeVerdict(raw: Record<string, unknown>): Verdict {
  const decision = raw.decision;
  if (!isValidDecision(decision)) {
    throw new Error(`Invalid verdict decision: ${String(decision)}`);
  }
  return {
    decision,
    confidence: clampConfidence(Number(raw.confidence ?? 0)),
    summary: String(raw.summary ?? ""),
    evidence: Array.isArray(raw.evidence)
      ? raw.evidence.map(String)
      : [],
    suggestedFixes: Array.isArray(raw.suggestedFixes)
      ? raw.suggestedFixes.map(String)
      : undefined,
  };
}

export function parseVerdictFromText(text: string): Verdict | null {
  const fenced = text.match(VERDICT_BLOCK_RE);
  const candidates = fenced ? [fenced[1]] : [];
  const braceStart = text.indexOf("{");
  if (braceStart >= 0) {
    candidates.push(text.slice(braceStart));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (isValidDecision(parsed.decision)) {
        return normalizeVerdict(parsed);
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function verdictFromExitCode(
  exitCode: number,
  output: string,
): Verdict {
  if (exitCode === 0) {
    return {
      decision: "pass",
      confidence: 1,
      summary: "Command completed successfully",
      evidence: output.trim() ? [output.slice(-2000)] : [],
    };
  }
  return {
    decision: "fail",
    confidence: 1,
    summary: `Command failed with exit code ${exitCode}`,
    evidence: output.trim() ? [output.slice(-2000)] : [],
  };
}

export function defaultGateVerdict(
  summary: string,
  evidence: string[],
): Verdict {
  return {
    decision: "needs_human",
    confidence: 0.5,
    summary,
    evidence,
  };
}
