interface AgentCandidate {
  confidence: number | null
  documentId: string
  reason: string
}

export interface AgentAnswer {
  candidates: AgentCandidate[]
}

export interface CodexEventMetrics {
  toolCallCount: number
  turnCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/u)
  const candidate = fenced ? fenced[1].trim() : trimmed

  try {
    return JSON.parse(candidate)
  } catch {
    return parseEmbeddedObject(candidate)
  }
}

function parseEmbeddedObject(candidate: string): unknown {
  const start = candidate.indexOf('{')
  if (start === -1) throw new Error('Codex final message did not contain a JSON object')

  let depth = 0
  let escaped = false
  let inString = false
  for (let index = start; index < candidate.length; index += 1) {
    const char = candidate[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }

    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return JSON.parse(candidate.slice(start, index + 1))
    }
  }

  throw new Error('Codex final message did not contain a complete JSON object')
}

export function parseAgentAnswer(text: string): AgentAnswer {
  const record = extractJsonObject(text)
  if (!isRecord(record)) throw new Error('Codex final JSON must be an object')
  if (!Array.isArray(record.candidates)) throw new Error('Codex final JSON candidates must be an array')

  return {
    candidates: record.candidates.map((candidate, index): AgentCandidate => {
      if (!isRecord(candidate)) throw new Error(`Codex candidate ${index} must be an object`)
      if (typeof candidate.documentId !== 'string') {
        throw new Error(`Codex candidate ${index}.documentId must be a string`)
      }
      if (candidate.reason !== undefined && typeof candidate.reason !== 'string') {
        throw new Error(`Codex candidate ${index}.reason must be a string`)
      }
      if (
        candidate.confidence !== undefined &&
        candidate.confidence !== null &&
        (typeof candidate.confidence !== 'number' || !Number.isFinite(candidate.confidence))
      ) {
        throw new Error(`Codex candidate ${index}.confidence must be a finite number or null`)
      }
      return {
        confidence: candidate.confidence ?? null,
        documentId: candidate.documentId,
        reason: candidate.reason ?? '',
      }
    }),
  }
}

export function parseCodexEventMetrics(output: string): CodexEventMetrics {
  let toolCallCount = 0
  let turnCount = 0

  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    if (parsed.type === 'turn.started') turnCount += 1
    if (parsed.type !== 'item.started' || !isRecord(parsed.item)) continue
    const { type } = parsed.item
    if (type === 'command_execution' || type === 'web_search' || (typeof type === 'string' && type.endsWith('_tool_call'))) {
      toolCallCount += 1
    }
  }

  return { toolCallCount, turnCount }
}
