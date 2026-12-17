import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import plugin from './plugin/index.js'

const prompt = 'Existing instructions'
async function load(instance = plugin, custom) {
  const previous = process.env.OPENCODE_CONFIG_DIR
  const config = mkdtempSync(join(tmpdir(), 'conductor-test-'))
  try {
    process.env.OPENCODE_CONFIG_DIR = config
    if (custom !== undefined) {
      mkdirSync(join(config, 'opencode-conductor'))
      writeFileSync(join(config, 'opencode-conductor', 'orchestrator_append.md'), custom)
    }
    let callback
    await instance.setup({ session: { hook(name, fn) {
      assert.equal(name, 'context')
      callback = fn
    } } })
    return callback
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = previous
    rmSync(config, {recursive:true, force:true})
  }
}
const hook = await load()

const user = { role: 'user', content: [{ type: 'text', text: 'test' }] }
const model = { providerID: 'mock', id: 'some-model' }
const tools = { tasks: {}, subagent: {} }
let id = 0
function batch(...calls) {
  const content = calls.map(c => {
    const [name, input = {}] = Array.isArray(c) ? c : [c]
    return { type: 'tool-call', name, id: `call_${++id}`, input }
  })
  return [{ role: 'assistant', content }, { role: 'tool', content: content.map(({ name, id }, i) => ({
    type: 'tool-result', id, name,
    result: calls[i][2] === false ? { type: 'content', value: [{ type: 'text', text: 'Exit code: 1' }] } : { type: 'text', value: 'ok' }
  })) }]
}
function request(sequence, overrides = {}, invoke = hook) {
  const event = { agent: 'orchestrator', sessionID: 's1', model, tools,
    messages: [user, ...sequence.flat()], system: [{ type: 'text', text: prompt }], ...overrides }
  const before = structuredClone(event)
  invoke(event)
  const originalLength = before.system.length
  assert.deepEqual({ ...event, system: event.system.slice(0, originalLength) }, before)
  assert.ok(event.system.length <= originalLength + 2)
  return event.system.slice(originalLength).map(p => p.text)
}
function run(sequence, overrides = {}) {
  return request(sequence, overrides).find(s => s.startsWith('Conductor:')) ?? ''
}
const scan = [batch('read'), batch('grep'), batch(['shell', { command: 'rg -n foo src' }])]
const delegate = batch(['subagent', {agent: 'explorer'}])
const plan = status => batch(['tasks', { tasks: [{ id: 'a', status }] }])
const check = ok => batch(['shell', { command: 'npm test' }, ok])

test('bundled Markdown supplies ten sections and tool-aware examples', () => {
  const [full] = request([])
  assert.equal(full.match(/^## /gm)?.length, 10)
  for (const term of ['L1', 'L2', 'L3', 'Examples', 'call tasks', 'subagent']) assert.ok(full.includes(term), term)
  assert.doesNotMatch(full, /<!--/)
  const [vanilla] = request([], {tools:{subagent:{}}})
  assert.match(vanilla, /short plan/)
  assert.doesNotMatch(vanilla, /<!--|\btasks\b/)
})
test('a custom Markdown file replaces the default without suppressing reminders', async () => {
  const custom = await load(plugin, 'Custom instructions\n<!-- if tasks -->\nPlan here.\n<!-- end -->')
  const [policy, reminder] = request(scan, {}, custom)
  assert.match(policy, /Custom instructions[\s\S]*Plan here/)
  assert.doesNotMatch(policy, /L1|<!--/)
  assert.match(reminder, /^Conductor:/)
  assert.doesNotMatch(request([], {tools:{subagent:{}}}, custom)[0], /Plan here/)
  assert.match(request([], {}, await load(plugin, '   '))[0], /L1/)
})
test('missing bundled Markdown does not break requests or disable runtime nudges', async t => {
  const root = mkdtempSync(join(tmpdir(), 'conductor-no-prompt-'))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  mkdirSync(join(root,'plugin'))
  const entry = join(root, 'plugin', 'index.mjs')
  copyFileSync(new URL('./plugin/index.js', import.meta.url), entry)
  const missing = await load((await import(pathToFileURL(entry))).default)
  assert.deepEqual(request([], {}, missing), [])
  assert.match(request(scan, {}, missing)[0], /^Conductor:/)
})
test('policy works on stock Build and Slim without inspecting model or provider', () => {
  assert.equal(plugin.id, 'opencode-conductor')
  for (const agent of ['build', 'orchestrator']) {
    for (const model of [{id:'local', providerID:'offline'}, {id:'new-model', providerID:'cloud'}, undefined]) {
      const [policy, hint] = request(scan, {agent, model})
      assert.match(policy, /<opencode-conductor>/)
      assert.match(policy, /tasks/)
      assert.match(policy, /subagent/)
      assert.match(hint, /parallel/)
    }
  }
})
test('vanilla install does not advertise missing tools or specialists', () => {
  const vanilla = request(scan, {agent:'build', tools:{subagent:{}, read:{}}}).join(' ')
  assert.match(vanilla, /subagent/)
  assert.doesNotMatch(vanilla, /\btasks\b|explorer|fixer|oracle|designer/i)
  assert.doesNotMatch(request(scan, {tools:{tasks:{}}}).join(' '), /subagent|delegat/i)
  assert.deepEqual(request(scan, {tools:{read:{}}}), [])
  assert.equal(request(scan, {system:[]}).length, 2)
})
test('simple work receives no nudge; read-only and child agents receive no policy', () => {
  assert.equal(run([]), '')
  assert.equal(run(scan.slice(0, 2)), '')
  for (const agent of ['plan','explore','general','fixer','oracle','explorer','other'])
    assert.deepEqual(request(scan, {agent}), [])
})
test('repeated execution on the same request draft is idempotent', () => {
  const event = {agent:'orchestrator', model, tools, messages:[user, ...scan.flat()], system:[{type:'text', text:prompt}]}
  hook(event)
  hook(event)
  assert.equal(event.system.length, 3)
})
test('existing policy text suppresses duplicate policy but not runtime hints', () => {
  const system = [{type:'text', text:'<opencode-conductor>custom</opencode-conductor>'}]
  const additions = request(scan, {system})
  assert.equal(additions.length, 1)
  assert.match(additions[0], /^Conductor:/)
})
test('separate tool results from one parallel batch cannot generate stale hints', () => {
  const dispatch = ['subagent', {agent:'explore'}]
  const tasks = ['tasks', {tasks:[{id:'a', status:'pending'}]}]
  for (const last of [[tasks], [tasks, dispatch], [dispatch, tasks], ['patch'], [dispatch]]) {
    const [assistant, results] = batch('read', 'glob', 'grep', ...last)
    const separate = [assistant, ...results.content.map(part => ({role:'tool', content:[part]}))]
    const hint = run(separate)
    assert.equal(hint, run([assistant, results]))
    assert.doesNotMatch(hint, /use subagent/)
    if (last.includes(tasks)) assert.equal(hint, '')
  }
})
test('unexpected input from another hook does not block the model request', () => {
  assert.equal(run(scan, {system:[{type:'text'}]}), '')
  assert.equal(run([batch('read'), {role:'assistant',content:[null]}, ...scan]), '')
})
test('third discovery prompts planning and parallel investigation once, even across batches', () => {
  const hint = run(scan)
  assert.match(hint, /tasks/)
  assert.match(hint, /subagent/)
  assert.match(hint, /parallel/)
  assert.ok(!hint.includes('foo'))
  assert.equal(run([...scan, ...scan]), '')
  assert.match(run([batch('read', 'glob', 'grep', 'read')]), /subagent/)
  assert.equal(run([batch('read', 'grep', 'glob', ['subagent', {agent:'explorer'}], ['tasks', {tasks:[{id:'a',status:'pending'}]}])]), '')
})
test('tool availability and existing plans are respected', () => {
  assert.doesNotMatch(run(scan, {tools: {subagent: {}}}), /tasks/)
  assert.doesNotMatch(run(scan, {tools: {tasks: {}}}), /subagent/)
  assert.doesNotMatch(run([plan('in_progress'), ...scan]), /tasks/)
  assert.match(run([delegate]), /tasks/)
  assert.equal(run([delegate, batch('read')]), '')
})
test('a new user turn or session gets its own threshold, not text-based tool matches', () => {
  assert.equal(run([...scan, user, batch('read')]), '')
  assert.match(run([...scan, user, ...scan]), /subagent/)
  assert.match(run(scan, {sessionID: 's2'}), /subagent/)
  assert.equal(run(scan, {messages: scan.flat()}), '')
  assert.equal(run([], {messages: [user, {role: 'assistant', content: [{type:'text',text:'read, read, read'}]}]}), '')
})
test('after delegation discourage duplicate investigation, not another dispatch', () => {
  const turns = [plan('pending'), delegate, ...scan]
  assert.match(run(turns), /duplicate/)
  assert.equal(run([...turns, ...scan]), '')
})
test('verification and ordinary shell commands are not discovery', () => {
  assert.equal(run([check(true), check(true), check(true)]), '')
  assert.equal(run([batch('read', 'grep'), batch('patch'), batch('glob')]), '')
  assert.equal(run([batch('read', 'grep'), batch(['shell', {command:'git diff --check'}])]), '')
})
test('two failed checks separated by edits suggest review once; success resets failures', () => {
  const failures = [batch('patch'), check(false), batch('edit'), check(false)]
  assert.match(run(failures), /review/)
  assert.equal(run([...failures, batch('edit'), check(false)]), '')
  assert.equal(run([check(false), check(false)]), '')
  assert.equal(run([batch('edit'), check(false), check(true), batch('edit'), check(false)]), '')
})
test('open tasks prompt reconciliation after verification, not automatic completion', () => {
  assert.match(run([plan('in_progress'), batch('patch'), check(true)]), /tasks/)
  assert.equal(run([plan('done'), batch('patch'), check(true)]), '')
  assert.equal(run([plan('pending'), batch('patch'), check(true), check(true)]), '')
})
