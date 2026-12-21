import { stripVTControlCharacters } from 'node:util'
import { marked } from 'marked'
import type { WorkspaceEntry } from '../workspace/file-service.js'

const fields = ['status', 'next', 'decisions', 'results'] as const
type Field = typeof fields[number]

interface ResumeIssue extends Record<Field, string | null> {
  path: string
  modifiedAt: string
  title: string
}

interface ResumeSummary {
  project: string
  issues: ResumeIssue[]
  truncated: boolean
}

function findField(name: string): Field | undefined {
  const key = name.toLowerCase()
  return fields.find(field => field === key)
}

function parseIssue(entry: WorkspaceEntry, markdown: string): ResumeIssue {
  const issue: ResumeIssue = {
    path: entry.path,
    modifiedAt: entry.modifiedAt,
    title: '',
    status: null,
    next: null,
    decisions: null,
    results: null,
  }
  let section: Field | undefined
  let inHeader = true
  for (const token of marked.lexer(markdown)) {
    if (token.type === 'heading') {
      if (inHeader && token.depth === 1 && !issue.title) {
        issue.title = token.text.trim()
        continue
      }
      inHeader = false
      if (token.depth <= 2) {
        section = token.depth === 2 ? findField(token.text.trim()) : undefined
        if (section) issue[section] = null
        continue
      }
    }
    if (section) {
      if (token.type === 'space' && !issue[section]) continue
      issue[section] = (issue[section] ?? '') + token.raw
    } else if (inHeader && token.type === 'paragraph') {
      for (const line of token.raw.split('\n')) {
        const match = /^([^:]+):\s*(.+)$/u.exec(line)
        if (!match) continue
        const key = findField(match[1])
        if (key) issue[key] = match[2]
      }
    }
  }
  issue.title ||= entry.name.slice(0, -3)
  for (const key of fields) issue[key] = issue[key]?.trimEnd() || null
  return issue
}

function isClosed(status: string | null): boolean {
  const firstLine = status?.trimStart().split('\n', 1)[0].trimEnd() ?? ''
  return /^(done|closed|completed|resolved|cancell?ed|archived|完了|解決済み|対応済み|アーカイブ済み)[.。]?$/iu.test(firstLine)
}

export async function collectResume(
  entries: WorkspaceEntry[],
  read: (path: string) => Promise<string>,
  options: { project: string, issue?: string, limit: number },
): Promise<ResumeSummary> {
  const { project, issue, limit } = options
  const readIssue = async (entry: WorkspaceEntry) => parseIssue(entry, await read(entry.path))
  const candidates = entries.filter(entry =>
    entry.type === 'file'
    && /^issues\/[^/]+\.md$/iu.test(entry.path)
    && entry.name.toLowerCase() !== 'readme.md',
  )
  if (issue !== undefined) {
    const match = candidates.find(entry => entry.path === issue || entry.name === issue)
      ?? candidates.find(entry => entry.name.slice(0, -3) === issue)
    if (!match) throw new Error(`Issue not found: ${issue}`)
    return { project, issues: [await readIssue(match)], truncated: false }
  }

  candidates.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.path.localeCompare(b.path))
  const issues: ResumeIssue[] = []
  let scanned = 0
  while (scanned < candidates.length && issues.length < limit) {
    const batch = candidates.slice(scanned, scanned + Math.min(4, limit - issues.length))
    const records = await Promise.all(batch.map(readIssue))
    issues.push(...records.filter(record => !isClosed(record.status)))
    scanned += batch.length
  }
  return { project, issues, truncated: scanned < candidates.length }
}

export function formatResume(summary: ResumeSummary): string {
  const lines = [`Project: ${summary.project}`]
  if (!summary.issues.length) lines.push('No open issues to resume.')
  for (const issue of summary.issues) {
    lines.push('', issue.title, `  ${issue.path}  ·  ${issue.modifiedAt}`)
    for (const key of fields) {
      const value = issue[key]
      if (!value) continue
      const label = key[0].toUpperCase() + key.slice(1)
      lines.push(value.includes('\n')
        ? `  ${label}:\n    ${value.replaceAll('\n', '\n    ')}`
        : `  ${label}: ${value}`)
    }
  }
  if (summary.truncated) lines.push('', 'More issue files exist. Increase --limit or select an issue by name.')
  return stripVTControlCharacters(lines.join('\n')) + '\n'
}
