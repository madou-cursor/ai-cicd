import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";
import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import {
  Orchestrator,
  loadPipelineFromFile,
  loadRepositoriesFromFile,
  resolveRepository,
  pipelineHasCommandStages,
  type OrchestratorEvent,
  type RunState,
  type RepositoryDefinition,
  type RepoRef,
} from "@ai-cicd/core";
import { RunStore } from "./db.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "../../..");
const PIPELINES_DIR = join(ROOT, "pipelines");
const PROFILES_DIR = join(ROOT, "profiles");
const REPOSITORIES_FILE = join(ROOT, "repositories.yaml");
const DB_PATH = join(ROOT, "data", "runs.db");
const PORT = Number(process.env.PORT ?? 3847);

const activeOrchestrators = new Map<string, Orchestrator>();
const wsClients = new Set<{ send: (data: string) => void }>();

function broadcast(event: OrchestratorEvent): void {
  const payload = JSON.stringify(event);
  for (const client of wsClients) {
    client.send(payload);
  }
}

function listPipelines(): Array<{ name: string; file: string; runtime: string }> {
  return readdirSync(PIPELINES_DIR)
    .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
    .map((file) => {
      const pipeline = loadPipelineFromFile(join(PIPELINES_DIR, file));
      return { name: pipeline.name, file, runtime: pipeline.runtime };
    });
}

function loadRepositories(): RepositoryDefinition[] {
  const doc = loadRepositoriesFromFile(REPOSITORIES_FILE);
  return doc.repositories;
}

function findRepository(id: string): RepositoryDefinition {
  const repo = loadRepositories().find((r) => r.id === id);
  if (!repo) {
    throw new Error(`Repository not found: ${id}`);
  }
  return repo;
}

function validateRepositoryForPipeline(
  repository: RepositoryDefinition,
  pipelineFile: string,
): void {
  const pipeline = loadPipelineFromFile(join(PIPELINES_DIR, pipelineFile));
  if (
    repository.runtime === "cloud" &&
    pipelineHasCommandStages(pipeline)
  ) {
    throw new Error(
      "Cloud repositories cannot run pipelines with command stages. Select a local repository checkout.",
    );
  }
}

async function startRun(
  store: RunStore,
  pipelineFile: string,
  cwd: string,
  repos?: RepoRef[],
): Promise<RunState> {
  const apiKey = process.env.CURSOR_API_KEY;
  if (!apiKey) {
    throw new Error("CURSOR_API_KEY environment variable is required");
  }

  const pipeline = loadPipelineFromFile(join(PIPELINES_DIR, pipelineFile));
  const orchestrator = new Orchestrator({
    pipeline,
    cwd,
    apiKey,
    profilesDir: PROFILES_DIR,
    repos,
    emit: (event) => {
      if (event.type === "run:started") {
        activeOrchestrators.set(event.runId, orchestrator);
      }
      if (event.type === "run:finished") {
        activeOrchestrators.delete(event.runId);
      }
      const state = orchestrator.getRunState();
      if (state) store.saveRun(state);
      store.saveEvent(event.runId, event);
      broadcast(event);
    },
  });

  try {
    const state = await orchestrator.start();
    store.saveRun(state);
    return state;
  } catch (err) {
    const state = orchestrator.getRunState();
    if (state) {
      activeOrchestrators.delete(state.id);
      store.saveRun(state);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const store = new RunStore(DB_PATH);
  const app = Fastify({ logger: true });

  await app.register(cors, { origin: true });
  await app.register(websocket);

  const webDist = join(ROOT, "packages/web/dist");
  await app.register(fastifyStatic, {
    root: webDist,
    prefix: "/",
  });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/pipelines", async () => listPipelines());

  app.get("/api/repositories", async () => loadRepositories());

  app.get("/api/runs", async () => store.listRuns());

  app.get<{ Params: { id: string } }>("/api/runs/:id", async (req, reply) => {
    const run = store.getRun(req.params.id);
    if (!run) {
      return reply.code(404).send({ error: "Run not found" });
    }
    return run;
  });

  app.get<{ Params: { id: string } }>(
    "/api/runs/:id/events",
    async (req) => store.getEvents(req.params.id),
  );

  app.post<{
    Body: { pipelineFile: string; repositoryId: string };
  }>("/api/runs", async (req, reply) => {
    const { pipelineFile, repositoryId } = req.body ?? {};
    if (!pipelineFile) {
      return reply.code(400).send({ error: "pipelineFile is required" });
    }
    if (!repositoryId) {
      return reply.code(400).send({ error: "repositoryId is required" });
    }
    try {
      const repository = findRepository(repositoryId);
      validateRepositoryForPipeline(repository, pipelineFile);
      const resolved = resolveRepository(repository, ROOT);
      const state = await startRun(
        store,
        pipelineFile,
        resolved.cwd,
        resolved.repos,
      );
      return state;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(500).send({ error: message });
    }
  });

  app.post<{
    Params: { id: string; stageId: string };
    Body: { approved: boolean; comment?: string };
  }>("/api/runs/:id/approvals/:stageId", async (req, reply) => {
    const orchestrator = activeOrchestrators.get(req.params.id);
    if (!orchestrator) {
      return reply.code(404).send({ error: "Active run not found" });
    }
    const resolved = orchestrator.resolveApproval(req.params.id, {
      approved: req.body.approved,
      comment: req.body.comment,
    });
    if (!resolved) {
      return reply.code(400).send({ error: "No pending approval for this run" });
    }
    return { ok: true };
  });

  app.register(async (fastify) => {
    fastify.get("/ws", { websocket: true }, (socket) => {
      const client = {
        send: (data: string) => {
          if (socket.readyState === 1) socket.send(data);
        },
      };
      wsClients.add(client);
      socket.on("close", () => wsClients.delete(client));
    });
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api") || req.url.startsWith("/ws")) {
      return reply.code(404).send({ error: "Not found" });
    }
    return reply.sendFile("index.html");
  });

  await app.listen({ port: PORT, host: "0.0.0.0" });
  console.log(`AI-CICD server listening on http://localhost:${PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
