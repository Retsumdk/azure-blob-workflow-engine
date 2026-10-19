# azure-blob-workflow-engine

[![CI](https://github.com/Retsumdk/azure-blob-workflow-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/Retsumdk/azure-blob-workflow-engine/actions/workflows/ci.yml)

A dependency-ordered workflow engine for file-based data pipelines, built on top of a blob store. Tasks run as dependency waves, every task output is persisted as a blob (`runs/<runId>/<taskId>.bin`), downstream tasks read their inputs from those blobs, and failing tasks are retried and their dependents skipped. Ships with a real Azure Blob Storage client (SharedKey + SAS auth), a local filesystem store, and an in-memory store — with zero runtime dependencies.

## The problem

File-based pipelines (ETL jobs, report generation, media processing) tend to grow out of ad-hoc scripts. The failure modes are well known:

- **No dependency ordering.** Task B runs before task A finished writing its output file, and the pipeline fails intermittently.
- **No retries.** A transient blob-store hiccup kills the whole run, even though retrying the one failed step would fix it.
- **No skip semantics.** When step 3 of 10 fails, the script either keeps running with garbage inputs or dies without telling you which downstream work was never done.
- **Tight coupling to storage.** The pipeline works locally but needs a rewrite to run against real object storage.
- **Heavy orchestrators.** Airflow-class tools solve this, but they want a scheduler, a metadata database, and an operator ecosystem — overkill for a single-process data job.

`azure-blob-workflow-engine` is the middle ground: a small, typed engine where the blob store is the coordination layer, so runs are restart-friendly and every intermediate artifact is inspectable.

## How it works

1. **Validate** — the workflow definition is checked for duplicate task ids, unknown dependencies, self-dependencies, and cycles (`validateDag`).
2. **Levelize** — tasks are grouped into dependency levels with a topological sort; independent tasks run concurrently (bounded by `concurrency`).
3. **Execute** — each task's handler receives its params and the outputs of its upstream tasks (loaded from the blob store). Failures retry up to `maxRetries` times.
4. **Persist** — every successful task's output lands at `runs/<runId>/<taskId>.bin`, so downstream tasks (and humans) can inspect any intermediate artifact.
5. **Skip** — tasks downstream of a failure are marked `skipped` with the reason; independent tasks still run.
6. **Report** — the run returns a structured report: per-task status/attempts/duration/blob key, plus the first failure if the run failed.

```
         ┌──────────┐
         │  extract │  (echo "alpha\nbeta\ngamma\n")
         └────┬─────┘
        ┌─────┴─────┐
        │   shout   │  (transform: uppercase)
        └─────┬─────┘
   ┌──────────┼──────────┐
┌──▼───┐  ┌───▼────────┐ │
│ingest│  │ summarize  │ │   (write blob)  (count → stats)
└──────┘  └────────────┘ │
             ┌───────────▼┐
             │  combine   │  (join: shout | summarize)
             └────────────┘
```

## Install

Zero runtime dependencies; Node >= 18.17 or Bun >= 1.1.

```bash
# From GitHub (runs the TypeScript build via `prepare`)
npm install github:Retsumdk/azure-blob-workflow-engine

# Or clone and build locally
git clone https://github.com/Retsumdk/azure-blob-workflow-engine.git
cd azure-blob-workflow-engine
bun install
bun run build
```

> `bun` note: Bun blocks git-dependency lifecycle scripts by default. If you install with `bun add github:Retsumdk/azure-blob-workflow-engine`, run `bun pm trust azure-blob-workflow-engine` afterwards (or use npm, which runs `prepare` automatically).

## Quick start

The repository ships a runnable demo pipeline:

```bash
bun run demo
```

```text
demo: 4-task fan-out/fan-in pipeline on an in-memory blob store
demo: workflow demo-pipeline run demo -> succeeded in 2ms
demo: summarize task: "17 bytes, 3 lines, 3 words"
demo: expected status "succeeded" and a summary counting 3 lines / 3 words
```

Run a JSON-defined workflow against the local filesystem:

```bash
bun dist/cli.js run --workflow examples/text-pipeline.json --store file:///tmp/pipeline-data --run-id run-42
```

```text
text-pipeline: succeeded in 3ms (run run-42, 3 tasks)
  ✓ extract (1 attempt, 0ms, runs/run-42/extract.bin)
  ✓ shout (1 attempt, 1ms, runs/run-42/shout.bin)
  ✓ ingest (1 attempt, 0ms, runs/run-42/ingest.bin)
```

```bash
cat /tmp/pipeline-data/out/shout.txt   # ALPHA / BETA / GAMMA
```

## Built-in handlers

| Handler    | Params                                       | Behaviour                                                        |
| ---------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `echo`     | `text: string`                               | Returns `text` as UTF-8 bytes.                                    |
| `noop`     | —                                            | Returns empty bytes (useful for wiring dependencies).             |
| `read`     | `key: string`                                | Reads `key` from the blob store.                                  |
| `write`    | `key: string`, `contentType?: string`        | Concatenates all inputs and writes them to `key`.                 |
| `copy`     | `from: string`, `to: string`                 | Copies a blob, preserving content type.                           |
| `transform`| `op: uppercase \| lowercase \| trim \| strip-empty-lines` | Transforms the single input.              |
| `lines`    | `minLength?: number`, `skipEmpty?: boolean`  | Filters input lines by minimum length.                            |
| `replace`  | `find: string`, `replace?: string`, `literal?: boolean` | Literal or regex replace on the single input. |
| `count`    | —                                            | Returns `{ summary, bytes, chars, lines, words }` (JSON artifact).|
| `join`     | `separator?: string`                         | Concatenates inputs with a separator between them.                |

## Workflow definition

```json
{
  "name": "my-pipeline",
  "tasks": [
    { "id": "extract", "handler": "echo", "params": { "text": "a\nb\n" } },
    { "id": "shape", "handler": "transform", "dependsOn": ["extract"], "params": { "op": "uppercase" } },
    { "id": "ingest", "handler": "write", "dependsOn": ["shape"], "params": { "key": "out/shape.txt" } }
  ]
}
```

- `id` (required) — unique task id.
- `handler` (required) — a handler name available in the engine's registry.
- `dependsOn` — upstream task ids; their outputs arrive as `ctx.inputs` keyed by task id.
- `params` — handler-specific parameters.
- `maxAttempts` — *reserved for future per-task override*; retries are configured engine-wide via `maxRetries`.

### CLI options

```text
abwe run --workflow <file.json> [options]
  --store <uri>        memory:// | file://<root> | azure://<account>/<container>?key=...|sas=...
  --run-id <id>        Run identifier (default: run-<timestamp>)
  --concurrency <n>    Max tasks executing at once (default: 4)
  --max-retries <n>    Retries per failing task (default: 2)
  --silent             Suppress per-task log lines
abwe demo              Run the built-in demo pipeline
```

Exit codes: `0` run succeeded, `1` run failed or error, `2` usage error.

## Library usage

```ts
import { WorkflowEngine, builtinHandlers, MemoryBlobStore } from "azure-blob-workflow-engine";

const engine = new WorkflowEngine({
  store: new MemoryBlobStore(),
  handlers: builtinHandlers(),
  maxRetries: 3,
  onRetry: (taskId, attempt) => console.warn(`retrying ${taskId} after attempt ${attempt}`),
});

const report = await engine.run(
  {
    name: "stats",
    tasks: [
      { id: "source", handler: "echo", params: { text: "one\ntwo\n" } },
      { id: "stats", handler: "count", dependsOn: ["source"] },
    ],
  },
  { runId: "r1", concurrency: 2 },
);

console.log(report.status);            // "succeeded"
console.log(report.tasks[1]?.result);  // { summary: "8 bytes, 2 lines, 2 words", ... }

// Read any persisted artifact back:
const blob = await engine.getOutput("runs/r1/source.bin");
console.log(new TextDecoder().decode(blob.data)); // "one\ntwo\n"
```

Custom handlers are plain functions: they receive `(ctx)` with `taskId`, `runId`, `attempt`, `params`, `inputs` (a `Map<string, BlobContents>`), `store`, and `logger`, and return `Uint8Array` bytes or a JSON-able record (persisted as JSON and surfaced on the task report as `result`). Pass them as a `Map` or a plain object; custom handlers override built-ins with the same name.

## Blob stores

`createBlobStore(uri)` supports three schemes:

| URI | Store |
| --- | --- |
| `memory://` | In-memory (tests, demos) |
| `file://<root>` | Local filesystem, atomic tmp+rename writes, FNV-1a etags |
| `azure://<account>/<container>?key=<base64>` | Azure Blob Storage via SharedKey auth |
| `azure://<account>/<container>?sas=<token>` | Azure Blob Storage via SAS token |

The Azure client speaks the Blob REST API directly with `fetch` — no SDK, no dependencies. Pass `&endpoint=<url>` to target Azurite (`http://127.0.0.1:10000/devstoreaccount1`) or sovereign-cloud endpoints. Credentials can also come from environment: set `AZURE_STORAGE_ACCOUNT` / `AZURE_STORAGE_KEY` and construct `new AzureBlobStore({...})` directly.

## Checkpoints

`saveCheckpoint` / `loadCheckpoint` let you persist a run's task results to the same blob store, which is the building block for resumable runs:

```ts
import { saveCheckpoint, loadCheckpoint } from "azure-blob-workflow-engine";

await saveCheckpoint(store, { runId: "r1", workflow: "stats", startedAt: new Date().toISOString(), tasks: results });

const resumed = await loadCheckpoint(store, "r1"); // undefined when no checkpoint exists
```

A checkpoint lives at `runs/<runId>/checkpoint.json` and validates its shape on load (missing checkpoints return `undefined`; malformed ones throw).

## Project layout

```
src/
├── index.ts          Public API surface
├── engine.ts         WorkflowEngine: validation, waves, retries, skip, reports
├── builtins.ts       The ten built-in task handlers + text utilities
├── dag.ts            validateDag / topologicalOrder / topoSort
├── checkpoint.ts     Checkpoint save/load helpers
├── cli.ts            `abwe` CLI (run / demo)
├── demo.ts           The runnable demo pipeline
├── types.ts          Core contracts (BlobStore, TaskDef, TaskContext, RunReport)
├── errors.ts         WorkflowError / BlobStoreError taxonomies
├── hash.ts           FNV-1a (etags)
├── logger.ts         consoleLogger / silentLogger
└── blob/
    ├── index.ts      createBlobStore URI factory
    ├── memory.ts     In-memory store
    ├── local.ts      Filesystem store (atomic writes, key sanitization)
    └── azure.ts      Azure Blob REST client (SharedKey, SAS, XML list parsing)
tests/               bun test suites (engine, dag, blob, cli, checkpoint, public API)
examples/            Runnable workflow definitions
```

## Development

```bash
bun install            # installs devDependencies (typescript, @types/node, bun-types)
bun test               # 51 tests across 6 suites
bun run typecheck      # strict tsc over src + tests (no emit)
bun run build          # emits dist/ (types + js)
bun run demo           # end-to-end demo pipeline
```

CI runs the typechecks, the test suite, the build, and a demo smoke test on every push and PR.

## License

[MIT](LICENSE)

---

Built by [Retsumdk](https://github.com/Retsumdk)
