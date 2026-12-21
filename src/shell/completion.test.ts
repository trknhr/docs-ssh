import { Bash } from 'just-bash'
import { describe, expect, it, vi } from 'vitest'
import {
  createCompletionEngine,
  findCmdStart,
  formatHits,
  parseCompletionContext,
  shellQuote,
} from './completion.js'

describe('completion helpers', () => {
  it('finds the current command start and ignores separators inside quotes', () => {
    const line = "echo 'a;b'; ls"
    expect(findCmdStart(line)).toBe(line.lastIndexOf(';') + 1)
  })

  it('parses completion context for command and argument positions', () => {
    const argumentContext = parseCompletionContext('grep keyword ')
    expect(argumentContext).toMatchObject({
      command: 'grep',
      word: '',
      inCommandPosition: false,
    })
    expect(argumentContext.args[0]).toBe('keyword')

    expect(parseCompletionContext('echo ok; gre')).toEqual({
      command: 'gre',
      args: [],
      word: 'gre',
      inCommandPosition: true,
    })
  })

  it('quotes shell values and formats hits', () => {
    expect(shellQuote('plain-value')).toBe('plain-value')
    expect(shellQuote('')).toBe("''")
    expect(shellQuote("it's complicated")).toBe("'it'\\''s complicated'")

    expect(formatHits(['README.md'])).toEqual(['README.md '])
    expect(formatHits(['README.md', 'notes.md'])).toEqual(['README.md', 'notes.md'])
  })

  it('prioritizes syntax-aware variable completion', async () => {
    const bash = new Bash()
    const exec = vi.spyOn(bash, 'exec').mockResolvedValue({ env: {}, exitCode: 0, stderr: '', stdout: 'HOME' })

    const engine = createCompletionEngine(bash)
    await expect(engine.complete('$HO', '/')).resolves.toEqual([['$HOME '], '$HO'])
    expect(exec).toHaveBeenCalledWith('compgen -A variable -- HO', { cwd: '/' })
  })

  it('completes commands when the cursor is in command position', async () => {
    const bash = new Bash()
    const exec = vi.spyOn(bash, 'exec').mockResolvedValue({
      env: {},
      exitCode: 0,
      stderr: '',
      stdout: 'grep\ngroupadd',
    })

    const engine = createCompletionEngine(bash)
    await expect(engine.complete('echo ok; gr', '/')).resolves.toEqual([['grep', 'groupadd'], 'gr'])
    expect(exec).toHaveBeenCalledWith('compgen -A command -- gr', { cwd: '/' })
  })

  it('uses custom completion results before falling back to files', async () => {
    const bash = new Bash({ files: { '/workspace/readme.md': '' } })
    const readdir = vi.spyOn(bash.fs, 'readdir')
    const completeFn = vi.fn(async () => ['--help'])
    const engine = createCompletionEngine(bash, completeFn)

    await expect(engine.complete('grep --h', '/workspace')).resolves.toEqual([['--help'], '--h'])
    expect(completeFn).toHaveBeenCalledWith({
      command: 'grep',
      args: ['--h'],
      word: '--h',
      cwd: '/workspace',
    })
    expect(readdir).not.toHaveBeenCalled()
  })

  it('falls back to file completion when no custom hits are available', async () => {
    const bash = new Bash({
      files: {
        '/workspace/readme.md': '',
        '/workspace/notes.md': '',
        '/workspace/docs/index.md': '',
      },
    })

    const engine = createCompletionEngine(bash, async () => [])
    await expect(engine.complete('cat rea', '/workspace')).resolves.toEqual([['readme.md '], 'rea'])
    await expect(engine.complete('cat do', '/workspace')).resolves.toEqual([['docs/'], 'do'])
  })
})
