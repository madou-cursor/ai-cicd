import { execSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type {
  PipelineDefinition,
  Stage,
  StageProfile,
  Runtime,
  Autonomy,
  OnFail,
  RepositoryDefinition,
  RepositoriesDocument,
  ResolvedRepository,
  RepoRef,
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

function parseRepository(raw: unknown, index: number): RepositoryDefinition {
  if (!raw || typeof raw !== "object") {
    throw new Error(`repositories[${index}] must be an object`);
  }
  const repo = raw as Record<string, unknown>;
  const runtime = parseRuntime(repo.runtime, `repositories[${index}].runtime`);
  const id = assertString(repo.id, `repositories[${index}].id`);
  const name = assertString(repo.name, `repositories[${index}].name`);

  if (runtime === "local") {
    const path = assertString(repo.path, `repositories[${index}].path`);
    if (!existsSync(path)) {
      throw new Error(`repositories[${index}].path does not exist: ${path}`);
    }
    return {
      id,
      name,
      runtime,
      path,
      url: typeof repo.url === "string" ? repo.url : undefined,
      startingRef:
        typeof repo.startingRef === "string" ? repo.startingRef : undefined,
    };
  }

  const url = assertString(repo.url, `repositories[${index}].url`);
  return {
    id,
    name,
    runtime,
    url,
    startingRef:
      typeof repo.startingRef === "string" ? repo.startingRef : "main",
  };
}

export function parseRepositoriesYaml(content: string): RepositoriesDocument {
  const raw = parseYaml(content);
  if (!raw || typeof raw !== "object") {
    throw new Error("Repositories YAML must be an object");
  }
  const doc = raw as Record<string, unknown>;
  const repositories = doc.repositories;
  if (!Array.isArray(repositories) || repositories.length === 0) {
    throw new Error("repositories.yaml must define at least one repository");
  }
  const parsed = repositories.map(parseRepository);
  const ids = new Set<string>();
  for (const repo of parsed) {
    if (ids.has(repo.id)) {
      throw new Error(`Duplicate repository id: ${repo.id}`);
    }
    ids.add(repo.id);
  }
  return { repositories: parsed };
}

export function loadRepositoriesFromFile(filePath: string): RepositoriesDocument {
  return parseRepositoriesYaml(readFileSync(filePath, "utf-8"));
}

function normalizeGitRemoteUrl(remote: string): string {
  const sshMatch = remote.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://${sshMatch[1]}/${sshMatch[2]}`;
  }
  const sshUrlMatch = remote.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshUrlMatch) {
    return `https://${sshUrlMatch[1]}/${sshUrlMatch[2]}`;
  }
  return remote.replace(/\.git$/, "");
}

function detectGitRepoRef(repoPath: string): RepoRef | null {
  try {
    const remote = execSync("git remote get-url origin", {
      cwd: repoPath,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
    if (!remote) return null;

    let startingRef = "main";
    try {
      startingRef = execSync("git rev-parse --abbrev-ref HEAD", {
        cwd: repoPath,
        encoding: "utf-8",
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
    } catch {
      // keep default branch
    }

    return {
      url: normalizeGitRemoteUrl(remote),
      startingRef,
    };
  } catch {
    return null;
  }
}

function resolveLocalRepos(repository: RepositoryDefinition): RepoRef[] | undefined {
  if (repository.url) {
    return [
      {
        url: repository.url,
        startingRef: repository.startingRef ?? "main",
      },
    ];
  }

  if (!repository.path) return undefined;

  const detected = detectGitRepoRef(repository.path);
  if (!detected) return undefined;

  if (repository.startingRef) {
    detected.startingRef = repository.startingRef;
  }
  return [detected];
}

export function resolveRepository(
  repository: RepositoryDefinition,
  serverRoot: string,
): ResolvedRepository {
  if (repository.runtime === "local") {
    if (!repository.path) {
      throw new Error(`Local repository ${repository.id} is missing path`);
    }
    const repos = resolveLocalRepos(repository);
    return {
      cwd: repository.path,
      ...(repos ? { repos } : {}),
      repository,
    };
  }

  if (!repository.url) {
    throw new Error(`Cloud repository ${repository.id} is missing url`);
  }

  return {
    cwd: serverRoot,
    repos: [
      {
        url: repository.url,
        startingRef: repository.startingRef ?? "main",
      },
    ],
    repository,
  };
}

export function pipelineHasCommandStages(pipeline: PipelineDefinition): boolean {
  return pipeline.stages.some((stage) => stage.type === "command");
}
