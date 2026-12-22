# MultiHop-RAG docs-ssh benchmark design

This benchmark compares how well a docs-ssh agent and other retrieval methods
find evidence in the same corpus. MultiHop-RAG questions require evidence from
multiple documents.

References:

- MultiHop-RAG repository: <https://github.com/yixuantt/MultiHop-RAG>
- MultiHop-RAG paper: <https://arxiv.org/abs/2401.15391>

## Goals

- Measure evidence retrieval on a fixed corpus before measuring final answer
  quality.
- Keep the docs-ssh project corpus-only. Gold answers, gold evidence, and case
  labels stay in the local benchmark files.
- Compare shell-native agent search against RAG baselines under explicit budgets.
- Track operational cost: latency, SSH round trips, command count, bytes read,
  model calls, token usage where available, and errors.
- Make the benchmark reproducible from a clean checkout and safe to run in small
  paid batches.

## Non-goals

The benchmark excludes live web searches and FRAMES. It compares agent searches
with lexical, dense, and hybrid retrieval on the same corpus.

## Repository policy

Keep these files in the repository.

- `bench/agent-output.ts`
- `bench/multihop-rag/*.ts`
- `bench/multihop-rag/retrieval/*.ts`
- this README
- focused unit tests for parsing, scoring, materialization, and prompt helpers

Do not commit generated benchmark state:

- `.bench/multihop-rag/raw/`
- `.bench/multihop-rag/normalized/`
- `.bench/multihop-rag/tree*/`
- `.bench/multihop-rag/cache/`
- `.bench/multihop-rag/runs/`
- `.bench/multihop-rag/agent/`
- local SSH keys, auth DBs, tokens, or API keys

## Data boundary

The docs-ssh project must contain only the readable corpus:

```text
/projects/multihop-rag/
  README.md
  manifest.json
  corpus/
    news/
      <category>/
        <source>/
          <slugified-title>__<documentId>.md
```

Keep all evaluation data outside the project.

```text
.bench/multihop-rag/
  raw/
  normalized/
    documents.jsonl
    questions.jsonl
    gold.jsonl
  tree-structured/
    corpus/news/<category>/<source>/<slugified-title>__<documentId>.md
    manifest.json
  runs/
    bm25.jsonl
    dense.jsonl
    hybrid.jsonl
    docs-ssh-direct.jsonl
    vector-agent.jsonl
    docs-ssh-agent.jsonl
  agent/
```

Gold answers and support document IDs must never be written under the
materialized corpus tree or the remote `/projects/multihop-rag/` tree.

## Normalized types

The fetch step converts source data into stable JSONL files:

```ts
interface MultihopDocument {
  documentId: string
  title: string
  text: string
  metadata: Record<string, string | number | boolean | null>
  source: unknown
}

interface MultihopQuestion {
  caseId: string
  question: string
  queryType?: string
  metadata: Record<string, string | number | boolean | null>
  source: unknown
}

interface MultihopGold {
  caseId: string
  answer: string
  supportingDocumentIds: string[]
  supportingEvidence?: Array<{
    documentId: string
    text?: string
    metadata?: Record<string, string | number | boolean | null>
  }>
}

interface RetrievalRun {
  caseId: string
  mode:
    | 'bm25'
    | 'dense'
    | 'hybrid'
    | 'docs-ssh-direct'
    | 'vector-agent'
    | 'docs-ssh-agent'
  candidates: Array<{
    documentId: string
    rank: number
    score?: number
    path?: string
    textPreview?: string
  }>
  elapsedMs: number
  commandCount: number
  sshExecCount: number
  filesRead: number
  bytesRead: number
  modelInputTokens?: number
  modelOutputTokens?: number
  errors: string[]
}
```

Document IDs must be safe path segments. If the source ID is missing or unsafe,
derive `doc_<sha256-prefix>` from stable source fields.

## Runners

### BM25

BM25 scores documents locally based on how often query terms occur. It returns ranked
document IDs without making model calls.

### Dense

Dense retrieval ranks documents by the cosine similarity of their embeddings
to the question embedding. The runner caches embeddings under
`.bench/multihop-rag/cache/`. Record the embedding model in the run metadata.

```bash
OPENAI_API_KEY=... pnpm bench:multihop:run -- \
  --mode dense \
  --limit 10 \
  --top-k 5 \
  --embedding-model text-embedding-3-small \
  --output .bench/multihop-rag/runs/dense-limit10.jsonl
```

### Hybrid

Hybrid retrieval combines BM25 and dense rankings with reciprocal-rank fusion.
Report runs that use a reranker separately.

```bash
OPENAI_API_KEY=... pnpm bench:multihop:run -- \
  --mode hybrid \
  --limit 10 \
  --top-k 5 \
  --hybrid-candidate-k 50 \
  --output .bench/multihop-rag/runs/hybrid-limit10.jsonl
```

### Hybrid rerank

The reranker makes an extra model call to reorder the top hybrid candidates.

```bash
OPENAI_API_KEY=... pnpm bench:multihop:run -- \
  --mode hybrid-rerank \
  --limit 10 \
  --top-k 5 \
  --hybrid-candidate-k 50 \
  --rerank-top-n 20 \
  --rerank-model gpt-5.4-mini \
  --output .bench/multihop-rag/runs/hybrid-rerank-limit10.jsonl
```

### docs-ssh-direct

The direct runner measures SSH overhead with scripted queries using `batch`,
`rg`, and `read-range`. It records ranked document IDs, command counts, and bytes read.

### vector-agent

Codex queries the local index with two tools.

```text
search(query, topK)
read-many(documentIds, startLine, endLine)
```

Both agent modes let Codex read selected line ranges.

### docs-ssh-agent

Codex receives only the question, the docs-ssh SSH command, and the remote
project path. It should use:

```text
bootstrap --json
find
rg
read-range
batch
```

The prompt asks for a strict JSON result:

```json
{
  "candidates": [
    { "documentId": "doc_a", "reason": "...", "confidence": 0.9 },
    { "documentId": "doc_b", "reason": "...", "confidence": null }
  ]
}
```

Nested Codex runs should use an empty working directory and no project docs, so
the only corpus path is the remote docs-ssh project.

By default, `docs-ssh-agent` runs nested Codex with `workspace-write` sandboxing.
The runner copies SSH identity and known-hosts files referenced by the SSH
command into the per-case workspace before writing the `./remote` helper. This
keeps access to local benchmark gold files from being merely prompt-enforced.

## Budgets

Defaults should be small and cheap:

```text
limit: 100 for comparison runs, smaller for smoke runs
model: DOCS_SSH_BENCH_CODEX_MODEL or gpt-5.4-mini
reasoningEffort: low
maxAgentTurns: 1
maxToolCalls: 20
maxReadBytes: 60000
maxWallTimeSec: 240
topK: 5
concurrency: 4 for bulk runs, 1 or 2 for retrying failed cases
```

Large runs should be explicit:

```text
limit: 200
limit: all
```

The scorer must keep errored cases in the denominator unless the case is
structurally invalid.

## Metrics

Retrieval-only metrics:

- `hitAt1`, `hitAt5`, `hitAt10`
- `anyEvidenceRecallAtK`: at least one gold document appears in top K
- `allEvidenceRecallAtK`: every gold document appears in top K
- `evidenceRecallAtK`: fraction of gold documents recovered in top K
- `mrrAt10`
- `averagePrecisionAt10`

Operational metrics:

- average and p95 elapsed time
- average command count
- average SSH exec count
- average files read
- average bytes read
- token usage where available
- error case count and error rate

Answer-generation metrics come later:

- exact match or normalized F1
- cited evidence recall
- citation precision
- answer abstention accuracy when unsupported cases are added

## Reproduction workflow

Fetch and normalize the first 100 valid cases:

```bash
pnpm bench:multihop:fetch -- --limit 100
```

Materialize the corpus with the structured layout used by the docs-ssh agent:

```bash
pnpm bench:multihop:materialize -- \
  --layout category-source-title \
  --output-root .bench/multihop-rag/tree-structured
```

For a local docs-ssh server backed by this repository's `.bench` workspace, copy
the corpus into the project task tree:

```bash
TARGET=.bench/multihop-rag/local-docs-ssh/workspace/tenants/local/projects/multihop-rag/tasks/multihop-rag-corpus
rm -rf "$TARGET"
mkdir -p "$TARGET"
cp -R .bench/multihop-rag/tree-structured/. "$TARGET/"
```

When starting the local server, use `DOCS_SSH_STATE_DIR`; `STATE_DIR` is ignored
by the server config:

```bash
DOCS_SSH_STATE_DIR="$PWD/.bench/multihop-rag/local-docs-ssh/state" \
WORKSPACE_DIR="$PWD/.bench/multihop-rag/local-docs-ssh/workspace" \
SSH_HOST_KEY_PATH="$PWD/.bench/multihop-rag/local-docs-ssh/state/ssh_host_key" \
EXEC_TIMEOUT=300000 \
IDLE_TIMEOUT=300000 \
SESSION_TIMEOUT=7200000 \
pnpm run dev
```

Run the deterministic baseline:

```bash
pnpm bench:multihop:run -- \
  --mode bm25 \
  --limit 100 \
  --top-k 5 \
  --output .bench/multihop-rag/runs/bm25-limit100-top5.jsonl

pnpm bench:multihop:score -- \
  --runs .bench/multihop-rag/runs/bm25-limit100-top5.jsonl \
  --output .bench/multihop-rag/runs/bm25-limit100-top5.summary.json \
  --cases-output .bench/multihop-rag/runs/bm25-limit100-top5.scores.jsonl
```

Run embedding-backed baselines. Use whichever secret wrapper is standard for the
machine, for example `envvault exec --env-file .env-openai -- ...`, or export
`OPENAI_API_KEY` directly:

```bash
pnpm bench:multihop:run -- \
  --mode dense \
  --limit 100 \
  --top-k 5 \
  --output .bench/multihop-rag/runs/dense-limit100-top5.jsonl

pnpm bench:multihop:run -- \
  --mode hybrid \
  --limit 100 \
  --top-k 5 \
  --hybrid-candidate-k 50 \
  --output .bench/multihop-rag/runs/hybrid-limit100-top5.jsonl

pnpm bench:multihop:run -- \
  --mode hybrid-rerank \
  --limit 100 \
  --top-k 5 \
  --hybrid-candidate-k 50 \
  --rerank-top-n 20 \
  --output .bench/multihop-rag/runs/hybrid-rerank-limit100-top5.jsonl
```

Run the docs-ssh agent. The SSH command can come from token login on a hosted
server or from a local test session:

```bash
SSH_COMMAND="$(docs-ssh token login \
  --token "$DOCS_SSH_TOKEN" \
  --host docs-ssh \
  --project multihop-rag \
  --json | jq -r .sshCommand)"

pnpm bench:multihop:agent -- \
  --mode docs-ssh-agent \
  --corpus-layout category-source-title \
  --limit 100 \
  --top-k 5 \
  --max-tool-calls 20 \
  --timeout-ms 240000 \
  --concurrency 4 \
  --trace-dir .bench/multihop-rag/agent/docs-ssh-agent-structured-limit100-c4 \
  --ssh-command "$SSH_COMMAND" \
  --output .bench/multihop-rag/runs/docs-ssh-agent-structured-limit100-c4.jsonl
```

If model capacity errors appear during a high-concurrency run, retry only the
failed cases with `--concurrency 1` or `--concurrency 2`, then merge the
successful retry runs back into the original JSONL before scoring.

Score a docs-ssh run:

```bash
pnpm bench:multihop:score -- \
  --runs .bench/multihop-rag/runs/docs-ssh-agent-structured-limit100-c4-filled.jsonl \
  --output .bench/multihop-rag/runs/docs-ssh-agent-structured-limit100-c4-filled.summary.json \
  --cases-output .bench/multihop-rag/runs/docs-ssh-agent-structured-limit100-c4-filled.scores.jsonl
```

## Implementation phases

### Implemented

- Fetch and normalize MultiHop-RAG data into `documents.jsonl`,
  `questions.jsonl`, and `gold.jsonl`. Check IDs and supporting evidence.
- Write the corpus to a local tree with a README and manifest that describe
  the layout. Keep answers and evidence labels outside the tree.
- Run BM25, dense, hybrid, and hybrid retrieval with reranking.
  Use `docs-ssh-direct` to check the remote tree and measure SSH round trips.
- Run `vector-agent` and `docs-ssh-agent` with budgets in the outer runner.
  Save prompts, JSONL events, and final answers under
  `.bench/multihop-rag/agent/`.
- Score retrieval runs against `gold.jsonl` and write a JSON summary and
  per-case scores.

### Deferred

- Evaluate answers generated from retrieved documents. Distinguish missing
  evidence from reasoning errors.
- If the benchmark expands to FRAMES, reuse the normalized schema and runner
  interfaces.

## Reporting

A publishable result should include:

- dataset name, source commit or snapshot, and case count
- corpus document count and total bytes
- model and reasoning settings for agentic runs
- index settings for RAG runs
- retrieval metrics table
- operational metrics table
- 5 to 10 trace examples that show how docs-ssh-agent searched
- known limitations and failed cases

Include hybrid baselines before comparing docs-ssh with RAG. Use the same
evidence labels for each retrieval method.

## First smoke

On 2026-06-29, a 50-case local BM25 smoke completed against the Hugging Face
`yixuantt/MultiHopRAG` dataset:

```json
{
  "documents": 609,
  "questions": 50,
  "skippedQuestions": 9,
  "allEvidenceRecallAt10": 0.72,
  "allEvidenceRecallAt5": 0.5,
  "anyEvidenceRecallAt1": 0.86,
  "anyEvidenceRecallAt10": 0.96,
  "anyEvidenceRecallAt5": 0.94,
  "evidenceRecallAt10": 0.8683333333333333,
  "evidenceRecallAt5": 0.7566666666666667,
  "mrrAt10": 0.8966666666666667,
  "averagePrecisionAt10": 0.6919444444444447,
  "avgElapsedMs": 4.291555559999997,
  "errorCases": 0
}
```

## 2026-06-30 100-case result

Dataset:

- Source: `yixuantt/MultiHopRAG` from Hugging Face
- Requested cases: 100
- Materialized documents: 609
- Corpus layout: `category-source-title`
- Agent model: `gpt-5.4-mini`
- Agent reasoning effort: `low`
- Agent top K: 5
- Agent max tool calls: 20
- Agent bulk concurrency: 4

The initial `docs-ssh-agent` bulk run produced 12 errored cases. Eleven were
model capacity errors (`Selected model is at capacity`) and one timed out. The
12 failed cases were retried at `concurrency=2` and all succeeded. The table
below reports the merged error-free run.

| mode | cases | errors | any@1 | any@5 | all@5 | recall@5 | MRR@10 | avg latency | p95 latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25 | 100 | 0 | 0.790 | 0.960 | 0.450 | 0.741 | 0.861 | 7ms | 14ms |
| Dense | 100 | 0 | 0.560 | 0.900 | 0.370 | 0.646 | 0.699 | 850ms | 1454ms |
| Hybrid | 100 | 0 | 0.680 | 0.960 | 0.480 | 0.740 | 0.793 | 194ms | 319ms |
| Hybrid + rerank | 100 | 9 | 0.700 | 0.970 | 0.520 | 0.774 | 0.818 | 1726ms | 2647ms |
| docs-ssh agent | 100 | 0 | 0.910 | 0.990 | 0.730 | 0.884 | 0.947 | 87784ms | 168823ms |

In the top five results, the docs-ssh agent recovered all evidence documents
for 73 cases and some evidence for 26 more. It missed every evidence document
in one case. The agent searched the filesystem without a vector index and
achieved the highest recall in this run. Its average latency was about 88 seconds
per case. Hybrid retrieval with reranking averaged 1.7 seconds.

### Tool output per case

`bytesRead` counts candidate previews. To measure total tool output, sum
the bytes in `command_execution` events' `aggregated_output` fields in each
agent trace's `stdout.log` under `.bench/multihop-rag/agent/`. The token estimates
below assume four bytes per token.

| metric | value |
| --- | ---: |
| Median tool output per case | 75.7 KB, approx 18.9k tokens |
| Average tool output per case | 127.6 KB, approx 31.9k tokens |
| p95 tool output per case | 368.5 KB, approx 92.1k tokens |
| Max tool output in one case | 1.45 MB, approx 361.7k tokens |
| Average command executions per case | 6.58 |
| p95 command executions per case | 12 |

Broad `rg` searches, including `rg --files`, returned most of the output.

| command kind | total output | calls |
| --- | ---: | ---: |
| `rg` | 10.8 MB | 461 |
| `read-range` | 1.55 MB | 120 |
| `find` | 0.39 MB | 70 |

Tool output reached 1.45 MB in one case. A follow-up run should cap output
per command and measure how that affects recall and latency.
