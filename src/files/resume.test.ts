import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceEntry } from '../workspace/file-service.js'
import { collectResume, formatResume } from './resume.js'

function entry(name: string, day = 1): WorkspaceEntry {
  return {
    name,
    path: `issues/${name}`,
    modifiedAt: `2026-08-0${day}T16:00:00.000Z`,
    type: 'file',
    size: 100,
  }
}

describe('resume', () => {
  it('reads recent open issues in order, keeping the original next steps and evidence', async () => {
    const files: Record<string, string> = {
      'issues/closed.md': '# Old\n## Status\nDone\n\nShipped.',
      'issues/first.md': [
        '# Fix uploads', '## Goal', 'Do not include this section.',
        '## Status', 'In progress', '## Next', '1. Test retries', '2. Review notes',
        '## Decisions', 'Keep staging files local.',
        '## Results', '[Trace](../tasks/upload/result.md)', '## Other', 'Omitted.',
      ].join('\r\n'),
      'issues/second.md': '# Second\nstatus: blocked\nnext: Ask for access',
    }
    const read = vi.fn(async (path: string) => files[path])
    const summary = await collectResume([
      entry('README.md', 5), entry('ignore.txt', 5), { ...entry('archive.md', 5), type: 'directory' },
      entry('second.md'), entry('closed.md', 4), entry('first.md', 3),
    ], read, { project: 'demo', limit: 5 })

    expect(read).toHaveBeenCalledTimes(3)
    expect(summary.issues).toEqual([
      {
        title: 'Fix uploads', path: 'issues/first.md', modifiedAt: entry('first.md', 3).modifiedAt,
        status: 'In progress', next: '1. Test retries\n2. Review notes',
        decisions: 'Keep staging files local.', results: '[Trace](../tasks/upload/result.md)',
      },
      {
        title: 'Second', path: 'issues/second.md', modifiedAt: entry('second.md').modifiedAt,
        status: 'blocked', next: 'Ask for access', decisions: null, results: null,
      },
    ])
    expect(summary.truncated).toBe(false)
    const text = formatResume(summary)
    expect(text).toContain('issues/first.md')
    expect(text).toContain(entry('first.md', 3).modifiedAt)
    expect(text).toContain('tasks/upload/result.md')
    expect(text).not.toContain('Omitted')
  })

  it.each(['#', '###', '####'])('stops reading short fields at %s after the title', async heading => {
    const markdown = `# Review\nstatus: open\n\n${heading} Previous attempt\nstatus: done\nnext: stale`
    const summary = await collectResume([entry('review.md')], async () => markdown, { project: 'demo', limit: 5 })
    expect(summary.issues).toMatchObject([{ title: 'Review', status: 'open', next: null }])
  })

  it('preserves code indentation and nested headings inside sections', async () => {
    const markdown = [
      '## Next', '', '  ', '    if ready:', '        run()', '',
      '## Results', '### Retry', 'Passed.', '',
    ].join('\n')
    const summary = await collectResume([entry('retry.md')], async () => markdown, { project: 'demo', limit: 5 })
    expect(summary.issues[0]).toMatchObject({
      next: '    if ready:\n        run()',
      results: '### Retry\nPassed.',
    })
  })

  it('ignores blank lines containing full-width spaces before a closed status', async () => {
    const summary = await collectResume([entry('done.md')], async () => '## Status\n\u3000\n完了\n\n公開済み', {
      project: 'demo', limit: 5,
    })
    expect(summary.issues).toEqual([])
  })

  it('limits open issues after filtering and breaks timestamp ties by path', async () => {
    const read = vi.fn(async (path: string) => path.endsWith('/a.md') ? 'status: closed' : 'status: pending')
    const summary = await collectResume([entry('c.md'), entry('b.md'), entry('a.md')], read, {
      project: 'demo', limit: 1,
    })
    expect(summary.issues.map(issue => issue.path)).toEqual(['issues/b.md'])
    expect(summary.truncated).toBe(true)
    expect(read).not.toHaveBeenCalledWith('issues/c.md')
  })

  it.each(['old', 'old.md', 'issues/old.md'])('selects exactly %s even if the issue is complete', async issue => {
    const read = vi.fn(async () => '# Done\n## Status\n完了')
    const summary = await collectResume([entry('old.md'), entry('older.md', 3)], read, {
      project: 'demo', limit: 5, issue,
    })
    expect(read).toHaveBeenCalledExactlyOnceWith('issues/old.md')
    expect(summary.issues[0].status).toBe('完了')
  })

  it('distinguishes no open work from a missing selection and never reads arbitrary paths', async () => {
    const read = vi.fn(async () => '## Status\nResolved')
    const entries = [entry('resolved.md'), entry('README.md')]
    const options = { project: 'demo', limit: 5 }
    const summary = await collectResume(entries, read, options)
    expect(summary.issues).toEqual([])
    expect(formatResume(summary)).toContain('No open issues')
    for (const issue of ['missing', 'README', '../tasks/file.md']) {
      await expect(collectResume(entries, read, { ...options, issue })).rejects.toThrow('Issue not found')
    }
    expect(read).toHaveBeenCalledOnce()
  })

  it('keeps unknown fields empty, ignores example headings and preserves non-terminal status text', async () => {
    const summary = await collectResume([entry('draft.md')], async () => [
      '```md', '## Status', 'Closed', '## Next', 'Fake step', '```',
      '## Status', 'Completed the first test', '## Results', '`tasks/draft/result.md`',
    ].join('\n'), { project: 'demo', limit: 5 })
    expect(summary.issues[0]).toMatchObject({
      title: 'draft', status: 'Completed the first test', next: null, results: '`tasks/draft/result.md`',
    })
  })
})
