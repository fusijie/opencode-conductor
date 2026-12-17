// OpenCode v2: inspect only the visible turn. No logs, storage or synthetic user turns.
const marker = '<opencode-conductor>'
function policy(tools) {
  return [
    marker,
    'Respect user scope, existing instructions and permissions. Choose a route per request.',
    'Direct: answer simple questions or make obvious local edits directly. Verify proportionately.',
    tools.tasks
      ? 'Multi-step work: first call tasks with concrete outcomes. At milestones update the full list, keeping blocked work visible.'
      : 'Multi-step work: keep a short plan in the conversation.',
    tools.subagent && 'Coordinate: for non-obvious bugs or complex changes, call subagent early for an independent outcome. If the scope is unclear, delegate read-only discovery before broad searches. Choose only agents listed in the tool catalog.',
    tools.subagent && 'Parallel: for broad reviews or multiple deliverables, dispatch 2–3 independent scopes together if useful. Sequence dependencies and keep writers on separate files. Never force a split or delegate against user instructions.',
    tools.subagent && 'Specify scope, constraints, acceptance checks and evidence. Do not poll or duplicate work. Reuse the same child for corrections. If delegation fails, continue safely without it.',
    'Reconcile changes, inspect evidence, verify the integrated result and report gaps. Never claim a check ran without evidence.',
    '</opencode-conductor>'
  ].filter(Boolean).join('\n')
}

const discovery = new Set(['read', 'glob', 'grep', 'ast_grep_search', 'websearch', 'webfetch'])
const edits = new Set(['edit', 'write', 'patch', 'ast_grep_replace'])
const searchCommand = /^(?:ls|pwd|find|rg|grep|cat|head|tail|tree|fd|wc|git\s+(?:ls-files|grep|log|show))\b/
const checkCommand = /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|build|lint|typecheck)|node\s+--test|(?:python3?\s+-m\s+)?pytest|(?:go|cargo)\s+test|(?:npx\s+)?(?:tsc|vitest|jest)|git\s+diff\s+--check)\b/

function failed(result) {
  if (result?.type?.startsWith('error')) return true
  const last = Array.isArray(result?.value) ? result.value.at(-1)?.text : result?.value
  return typeof last === 'string' && /(?:^|\n)Exit code: [1-9]\d*\s*$/.test(last)
}

// Derive threshold crossings from completed batches, not a mutable session counter.
// Replaying a request yields the same hint; subsequent steps don't repeat it.
function reminder(messages, tools) {
  if (messages.at(-1)?.role !== 'tool') return
  const start = messages.findLastIndex(m => m.role === 'user')
  if (start < 0) return
  const calls = new Map()
  const seen = new Set()
  let planned = false, open = false, delegated = false
  let scans = 0, edited = false, failures = 0, hints = []
  let dispatched = false, verified = false

  function suggest(key, text) {
    if (!seen.has(key)) hints.push(text)
    seen.add(key)
  }

  for (let i = start + 1; i < messages.length; i++) {
    const { role, content } = messages[i]
    if (!Array.isArray(content)) continue
    if (role === 'assistant') {
      hints = []
      dispatched = verified = false
      for (const part of content) if (part.type === 'tool-call') calls.set(part.id, part)
      continue
    }
    if (role !== 'tool') continue
    for (const part of content) {
      if (part.type !== 'tool-result' || !calls.has(part.id)) continue
      const { name, input } = calls.get(part.id)
      calls.delete(part.id)
      const command = name === 'shell' && typeof input?.command === 'string' ? input.command.trim() : ''
      const check = checkCommand.test(command)
      const scan = discovery.has(name) || searchCommand.test(command)
      scans = scan ? scans + 1 : 0
      if (scan) continue
      if (failed(part.result)) {
        if (check && edited) {
          failures++
          edited = false
        }
        continue
      }
      if (name === 'tasks' && Array.isArray(input?.tasks)) {
        planned = true
        open = input.tasks.some(t => ['pending', 'in_progress', 'blocked'].includes(t?.status))
      } else if (name === 'subagent') {
        dispatched = delegated = true
        failures = 0
      } else if (edits.has(name)) {
        edited = true
      } else if (check) {
        verified = true
        edited = false
        failures = 0
      }
    }
    // A parallel call can produce multiple consecutive tool messages. Evaluate
    // only the complete batch so a later result can satisfy an earlier need.
    if (messages[i + 1]?.role === 'tool') continue
    if ((scans >= 3 || dispatched) && !planned && tools.tasks)
      suggest('plan', 'For multi-step work, record outcomes with tasks.')
    if (scans >= 3 && !dispatched && tools.subagent) {
      if (delegated) suggest('overlap', 'Avoid duplicate investigation. Check what the delegated scope already covers.')
      else suggest('route', 'If investigation remains, use subagent for read-only discovery; dispatch independent scopes in parallel. Skip for trivial work, final checks or solo requests.')
    }
    if (failures >= 2 && tools.subagent)
      suggest('retry', 'If two fixes failed on the same issue, consider an independent review via subagent before retrying.')
    if (verified && open && tools.tasks)
      suggest('review', 'Check evidence and reconcile open tasks before finishing. Keep unverified work open.')
  }
  return hints.join(' ')
}

export default {
  id: 'opencode-conductor',
  async setup(ctx) {
    await ctx.session.hook('context', ({ agent, messages, tools, system }) => {
      if (agent !== 'build' && agent !== 'orchestrator') return
      if (!Array.isArray(messages) || !Array.isArray(system) || (!tools?.tasks && !tools?.subagent)) return
      try {
        const hasPolicy = system.some(p => p.type === 'text' && p.text.includes(marker))
        const text = reminder(messages, tools)
        if (!hasPolicy) system.push({ type: 'text', text: policy(tools) })
        if (text && !system.some(p => p.text === `Conductor: ${text}`))
          system.push({ type: 'text', text: `Conductor: ${text}` })
      } catch {
        // A changed host schema or incompatible plugin must not interrupt the request.
      }
    })
  }
}
