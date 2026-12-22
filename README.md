# docs-ssh

docs-ssh stores project files outside your Git repository. Agents access them over SSH or authenticated HTTP. You can open the same files in your browser.

## Why?

A coding agent may need investigation notes or benchmark results days after a chat ends. Save those files in a project workspace so the next session can pick up the work.

## Learn more

- [Design and motivation: *Project Docs over SSH for AI Agents*](https://dev.to/trknhr/project-docs-over-ssh-for-ai-agents-35jo)
- [MultiHop-RAG benchmark design and results](./bench/multihop-rag/README.md#2026-06-30-100-case-result)
- [Documentation](https://trknhr.github.io/docs-ssh/)

## Install the CLI

Node.js 24 is required.

```bash
npm install --global docs-ssh
docs-ssh --help
```

## Run locally

```bash
pnpm install
pnpm run build
npm link
pnpm run dev
```

Defaults:

- SSH server: `127.0.0.1:2222`
- Viewer: `http://127.0.0.1:3000`

From another terminal:

```bash
docs-ssh status --json
ssh localhost -p 2222 bootstrap --json
```

## Common commands

```bash
pnpm test
pnpm run build
pnpm run site:build
pnpm run smoke
```

Configure a project, sign in, and install the agent skill. Use `token login` for automation.

```bash
docs-ssh config init
docs-ssh login --json
docs-ssh token login --token dssh_... --host docs-ssh --project default --json
docs-ssh skill --output .agents/skills/docs-ssh/SKILL.md
```

## HTTP Files API

Agents can access the same project files over authenticated HTTP. The `files` command reads
`viewer_origin` and `project` from the nearest `.docs-ssh.toml`, then uses the injected project
API token:

```bash
export DOCS_SSH_TOKEN=dssh_...

docs-ssh files list tasks --json
docs-ssh files stat tasks/http-demo/result.md --json
docs-ssh files search needle --path tasks --glob '*.md' --json
docs-ssh files read tasks/http-demo/result.md
docs-ssh files mkdir tasks/http-demo --json
docs-ssh files write tasks/http-demo/result.md --input result.md --json
```

The token must belong to the project. Reads require `project:read`; writes and directory creation
require `project:write`. `read` writes raw bytes to stdout or to the path passed with `--output`;
the other operations support structured `--json` output. HTTP writes share storage with SSH and
the Viewer. See the [HTTP Files API reference](./docs/http-files-api.md) for endpoints, path rules,
and response shapes.

## Resume work in a new session

`docs-ssh resume` shows the five most recently updated open issues. It uses the same
project and token as `docs-ssh files` and needs only read access.

```bash
docs-ssh resume
docs-ssh resume --limit 10 --json
docs-ssh resume upload-retries
```

Before ending a session, record what you verified and what to do next.
Here is a sample `issues/upload-retries.md` file.

```markdown
# Retry interrupted uploads

## Status
In progress. A timeout preserves the original file.

## Next
Test a retry after a dropped connection.

## Decisions
Keep the original file until the replacement is complete.

## Results
See [timeout test](../tasks/upload-retries/result.md).
```

Resume reads `issues/*.md` except `README.md`. It shows each file's path, modification
time and the text under the headings above. It also reads short fields such as
`status: open` and `next: ...` before the first section. To inspect the linked result,
run `docs-ssh files read tasks/upload-retries/result.md`.

To close an issue, put `done`, `closed`, `completed`, `resolved`, `cancelled`, `archived`
or `完了` on the first line under Status. To read a closed issue, pass its slug,
filename or project-relative path.

`--json` returns `project`, `issues` and `truncated`. Missing sections are `null`.
`truncated` is true if Resume reached the limit before checking every issue file.

## HTML Artifacts

Have an agent store a self-contained HTML file in the remote task artifact directory, then publish
that virtual path from the CLI:

```bash
# Remote source: /projects/<configured-project>/tasks/demo/artifacts/index.html
docs-ssh artifact publish tasks/demo/artifacts/index.html
```

The project comes from `.docs-ssh.toml`. Publishing returns a stable Viewer URL. Publishing the
same source path again creates a new immutable version at that URL.

```bash
docs-ssh artifact list
docs-ssh artifact versions <artifact-id>
docs-ssh artifact share <artifact-id> project
docs-ssh artifact share <artifact-id> private
```

Artifacts currently support single-file `.html` and `.htm` documents below
`tasks/<task>/artifacts/`. Inline JavaScript runs in a sandbox with external network access,
forms, popups, and parent-page access disabled.

## Notes

- Matching `v*.*.*` tags publish the Docker image and npm package through the Release workflow.
- Keep the tag and `package.json` version aligned.
- Use `pnpm run smoke` before release tags.

## Design FAQ

### Why not Git?

Keep READMEs, runbooks, and architecture decisions in Git so you can review them with the code. Use docs-ssh for short-lived work such as investigation logs and handoff notes.

### Why not SQLite?

Files let people and agents inspect and edit the workspace with standard tools. docs-ssh uses SQLite for authentication, sessions, artifact metadata, and immutable published revisions.

### Why not MCP?

Agents can use SSH and standard filesystem commands directly. An MCP server could expose the same workspace.

### Why SSH?

SSH lets agents run `ls`, `find`, and `rg` on a remote workspace without installing a project-specific client. You can script and trace those commands.

### Why HTTP too?

Some agent sandboxes allow HTTP requests but restrict SSH connections. The HTTP Files API gives those agents access to the same project files without opening a shell.

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).
