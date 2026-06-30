import type { Stage, Verdict, PolicyDecision } from "./types.js";

export function evaluatePolicy(
  stage: Stage,
  verdict: Verdict,
): PolicyDecision {
  const threshold = stage.confidenceThreshold ?? 0.8;
  const autonomy = stage.autonomy ?? "auto";

  if (autonomy === "manual") {
    return {
      action: "escalate",
      reason: "Stage requires manual approval",
    };
  }

  if (autonomy === "confirm") {
    return {
      action: "escalate",
      reason: "Stage requires human confirmation",
    };
  }

  if (verdict.decision === "needs_human") {
    return {
      action: "escalate",
      reason: "Agent requested human review",
    };
  }

  if (verdict.decision === "fail") {
    if (stage.autoFix) {
      return { action: "retry", reason: "Auto-fix enabled for failed stage" };
    }
    if (stage.onFail === "escalate") {
      return {
        action: "escalate",
        reason: "Stage failed and onFail is escalate",
      };
    }
    return { action: "block", reason: "Stage failed" };
  }

  if (verdict.confidence < threshold) {
    return {
      action: "escalate",
      reason: `Confidence ${verdict.confidence.toFixed(2)} below threshold ${threshold}`,
    };
  }

  return { action: "advance", reason: "Stage passed policy checks" };
}

export function computeProductionReadinessScore(
  verdicts: Verdict[],
): number {
  if (verdicts.length === 0) return 0;
  const weights = verdicts.map((v) => {
    if (v.decision === "pass") return v.confidence;
    if (v.decision === "needs_human") return v.confidence * 0.5;
    return 0;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  return Math.round((total / verdicts.length) * 100) / 100;
}
