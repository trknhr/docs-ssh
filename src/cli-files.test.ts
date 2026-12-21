import { execFile } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { createAuthStore } from './auth/store.js'
import { createViewerServer } from './viewer/server.js'

const execFileAsync = promisify(execFile)
const servers: Server[] = []
const tempDirs: string[] = []

function runCli(cwd: string, token: string, ...args: string[]) {
  return execFileAsync(resolve('node_modules/.bin/tsx'), [resolve('src/cli.ts'), ...args], {
    cwd,
    env: { ...process.env, DOCS_SSH_TOKEN: token },
    timeout: 10_000,
  })
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })))
})

describe('docs-ssh resume', () => {
  it('resumes a previous CLI session with a read-only token', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'docs-ssh-resume-'))
    tempDirs.push(cwd)
    const authDbPath = join(cwd, 'auth.sqlite')
    const store = createAuthStore({ dbPath: authDbPath })
    store.ensureSingleTenantOwner({ ownerLogin: 'owner', ownerName: 'Owner' })
    const project = { projectSlug: 'default', userLogin: 'owner' }
    const writer = store.createApiToken({ ...project, label: 'writer', scopes: ['project:write'] })
    const reader = store.createApiToken({ ...project, label: 'reader', scopes: ['project:read'] })
    store.close()
    const viewer = createViewerServer({
      authDbPath,
      docsDir: cwd,
      workspaceDir: join(cwd, 'workspace'),
      port: 0,
    })
    const port = await viewer.listen()
    try {
      await writeFile(join(cwd, '.docs-ssh.toml'), `project = "default"\nviewer_origin = "http://127.0.0.1:${port}"\n`)
      const empty = await runCli(cwd, reader.token, 'resume')
      expect(empty.stdout).toContain('No open issues')
      await writeFile(join(cwd, 'issue.md'), '# Review\n## Status\nIn progress\n## Next\nCheck the logs.')
      await runCli(cwd, writer.token, 'files', 'write', 'issues/review.md', '--input', 'issue.md', '--json')
      const result = await runCli(cwd, reader.token, 'resume', '--json', 'review')
      expect(JSON.parse(result.stdout)).toEqual({
        project: 'default',
        truncated: false,
        issues: [{
          path: 'issues/review.md',
          modifiedAt: expect.any(String),
          title: 'Review',
          status: 'In progress',
          next: 'Check the logs.',
          decisions: null,
          results: null,
        }],
      })
      expect(result.stderr).toBe('')
    } finally {
      await viewer.close()
    }
  }, 20_000)
})

describe('docs-ssh files', () => {
  it('routes CLI requests through the HTTP Files API', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'docs-ssh-cli-files-'))
    tempDirs.push(tempDir)

    const server = createServer((request, response) => {
      expect(request.url).toBe('/api/v1/projects/product-docs/entries?path=tasks')
      expect(request.headers.authorization).toBe('Bearer test-token')
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        entries: [{
          modifiedAt: '2026-08-24T00:00:00.000Z',
          name: 'notes.md',
          path: 'tasks/notes.md',
          size: 12,
          type: 'file',
        }],
        path: 'tasks',
        project: 'product-docs',
      }))
    })
    servers.push(server)
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener.')

    await writeFile(resolve(tempDir, '.docs-ssh.toml'), [
      'project = "product-docs"',
      `viewer_origin = "http://127.0.0.1:${address.port}"`,
      '',
    ].join('\n'))

    const { stderr, stdout } = await runCli(tempDir, 'test-token', 'files', 'list', 'tasks', '--json')

    expect(stderr).toBe('')
    expect(JSON.parse(stdout)).toMatchObject({
      entries: [{ path: 'tasks/notes.md' }],
      project: 'product-docs',
    })
  }, 15_000)
})
