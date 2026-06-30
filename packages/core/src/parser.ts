import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type {
  PipelineDefinition,
  Stage,
  StageProfile,
  Runtime,
  Autonomy,
  OnFail,
} from "./types.js";

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function parseRuntime(value: unknown, field: string): Runtime {
  if (value !== "local" && value !== "cloud") {
    throw new Error(`${field} must be "local" or "cloud"`);
  }
  return value;
}

function parseAutonomy(value: unknown): Autonomy | undefined {
  if (value === undefined) return undefined;
  if (value === "auto" || value === "confirm" || value === "manual") {
    return value;
  }
  throw new Error(`autonomy must be auto, confirm, or manual`);
}

function parseOnFail(value: unknown): OnFail | undefined {
  if (value === undefined) return undefined;
  if (value === "block" || value === "escalate") return value;
  throw new Error(`onFail must be block or escalate`);
}

function parseStage(raw: unknown): Stage {
  if (!raw || typeof raw !== "object") {
    throw new Error("Each stage must be an object");
  }
  const stage = raw as Record<string, unknown>;
  const id = assertString(stage.id, "stage.id");
  const type = assertString(stage.type, "stage.type");

  const base = {
    id,
    when: stage.when === "on_failure" ? ("on_failure" as const) : ("always" as const),
    onFail: parseOnFail(stage.onFail),
    autonomy: parseAutonomy(stage.autonomy),
    confidenceThreshold:
      typeof stage.confidenceThreshold === "number"
        ? stage.confidenceThreshold
        : undefined,
    autoFix: stage.autoFix === true,
    runtime:
      stage.runtime !== undefined
        ? parseRuntime(stage.runtime, "stage.runtime")
        : undefined,
  };

  if (type === "command") {
    return { ...base, type: "command", run: assertString(stage.run, "stage.run") };
  }
  if (type === "agent") {
    return {
      ...base,
      type: "agent",
      profile: assertString(stage.profile, "stage.profile"),
    };
  }
  if (type === "gate") {
    return {
      ...base,
      type: "gate",
      profile: assertString(stage.profile, "stage.profile"),
    };
  }
  throw new Error(`Unknown stage type: ${type}`);
}

export function parsePipelineYaml(content: string): PipelineDefinition {
  const raw = parseYaml(content);
  if (!raw || typeof raw !== "object") {
    throw new Error("Pipeline YAML must be an object");
  }
  const doc = raw as Record<string, unknown>;
  const stages = doc.stages;
  if (!Array.isArray(stages) || stages.length === 0) {
    throw new Error("Pipeline must define at least one stage");
  }
  return {
    name: assertString(doc.name, "name"),
    runtime: parseRuntime(doc.runtime, "runtime"),
    repos: Array.isArray(doc.repos)
      ? doc.repos.map((r, i) => {
          if (!r || typeof r !== "object") {
            throw new Error(`repos[${i}] must be an object`);
          }
          const repo = r as Record<string, unknown>;
          return {
            url: assertString(repo.url, `repos[${i}].url`),
            startingRef:
              typeof repo.startingRef === "string"
                ? repo.startingRef
                : undefined,
          };
        })
      : undefined,
    stages: stages.map(parseStage),
  };
}

export function loadPipelineFromFile(filePath: string): PipelineDefinition {
  return parsePipelineYaml(readFileSync(filePath, "utf-8"));
}

export function parseProfileYaml(content: string): StageProfile {
  const raw = parseYaml(content);
  if (!raw || typeof raw !== "object") {
    throw new Error("Profile YAML must be an object");
  }
  const doc = raw as Record<string, unknown>;
  return {
    id: assertString(doc.id, "id"),
    promptTemplate: assertString(doc.promptTemplate, "promptTemplate"),
    model: typeof doc.model === "string" ? doc.model : undefined,
    runtime:
      doc.runtime !== undefined
        ? parseRuntime(doc.runtime, "runtime")
        : undefined,
    autonomy: parseAutonomy(doc.autonomy),
    confidenceThreshold:
      typeof doc.confidenceThreshold === "number"
        ? doc.confidenceThreshold
        : undefined,
    verdictSchema:
      typeof doc.verdictSchema === "string" ? doc.verdictSchema : undefined,
  };
}

export function loadProfileFromFile(filePath: string): StageProfile {
  return parseProfileYaml(readFileSync(filePath, "utf-8"));
}
