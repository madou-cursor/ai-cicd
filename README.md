# AI-Native CI/CD Platform

An AI-native CI/CD platform that gives you confidence code is ready for production. Pipelines combine deterministic shell steps with Cursor SDK agents, an autonomy gate engine, and a live dashboard.

## Prerequisites

- Node.js 22.13+
- `CURSOR_API_KEY` — from [Cursor Dashboard → Integrations](https://cursor.com/dashboard/integrations)

## Quick start

```bash
# Install dependencies
npm install

# Set your API key
export CURSOR_API_KEY="cursor_..."

# Build all packages
npm run build

# Start server + dashboard (dev mode)
npm run dev
```

Open http://localhost:3847 (production build serves the dashboard from the server) or http://localhost:5173 during `npm run dev` (Vite dev server with API proxy).

## Architecture

```
pipelines/*.yaml       →  Pipeline definitions (customizable stages)
profiles/*.yaml        →  Stage profiles (agent prompts + policies)
repositories.yaml      →  Curated repository registry for pipeline runs
packages/core          →  Orchestrator, SDK runners, gate engine
packages/server        →  Fastify API + WebSocket + SQLite
packages/web           →  React dashboard (live pipeline view)
```

### Stage types

| Type | Description |
|------|-------------|
| `command` | Shell step (build, lint, test) |
| `agent` | Cursor SDK agent (triage, auto-fix, review) |
| `gate` | AI judge that emits a structured verdict |

### Autonomy policy

After each stage, the gate engine evaluates the verdict:

- **auto** — advance if confidence ≥ threshold
- **confirm** / **manual** — always escalate to human
- **onFail: escalate** — human approval on failure
- **autoFix** — retry stage once via fix agent

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/pipelines` | List available pipelines (includes `runtime`) |
| `GET` | `/api/repositories` | List repositories from `repositories.yaml` |
| `GET` | `/api/runs` | List recent runs |
| `GET` | `/api/runs/:id` | Get run state |
| `POST` | `/api/runs` | Start a run `{ pipelineFile, repositoryId }` |
| `POST` | `/api/runs/:id/approvals/:stageId` | Approve/reject `{ approved, comment? }` |
| `WS` | `/ws` | Live orchestrator events |

## Repositories

Register repositories in [`repositories.yaml`](repositories.yaml):

```yaml
repositories:
  - id: ai-cicd-local
    name: ai-cicd (local checkout)
    runtime: local
    path: /path/to/checkout
  - id: ai-cicd-github
    name: madou-cursor/ai-cicd
    runtime: cloud
    url: https://github.com/madou-cursor/ai-cicd
    startingRef: main
```

- **local** repositories set the working directory for `command` and local agent stages.
- **cloud** repositories provide `repos[]` to cloud agent stages via the Cursor SDK.
- Pipelines with `command` stages require a **local** repository (cloud-only repos are rejected).

Select a repository in the dashboard before clicking **Run Pipeline**.

## Example pipeline

See [`pipelines/ship-confidence.pipeline.yaml`](pipelines/ship-confidence.pipeline.yaml):

1. `install` — `npm ci`
2. `lint` — `npm run lint` (escalates on failure)
3. `test` — `npm test`
4. `triage` — agent auto-fix (only on prior failure)
5. `risk-review` — cloud security review (requires human confirm)
6. `production-readiness` — final gate with 85% confidence threshold

## Customizing stages

Create a new `pipelines/my-pipeline.pipeline.yaml`:

```yaml
name: my-pipeline
runtime: local
stages:
  - id: build
    type: command
    run: npm run build
  - id: review
    type: agent
    profile: my-profile
    autonomy: auto
    confidenceThreshold: 0.8
```

Add a matching profile in `profiles/my-profile.yaml` with a `promptTemplate` that ends with a JSON verdict block.

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `CURSOR_API_KEY` | Yes | Cursor API key for agent stages |
| `PORT` | No | Server port (default: 3847) |

## Development

```bash
npm run typecheck   # Type-check all packages
npm run build       # Build core, server, web
npm run dev         # Concurrent server + Vite dev
```
