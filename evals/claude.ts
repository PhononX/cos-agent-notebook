// npm run eval:claude -- [--scenario <name>]... [--runs <n>] [--model <name>]
//
// The evaluations with the `claude` command as the agent, on your own Claude account, so no API
// key is needed. Each run gets fresh notebooks, an empty folder and only the notebook's tools;
// grading is evals/manual.ts's. It costs usage, so it runs on demand, never in CI.

import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { systemPrompt } from './harness.ts'
import { SCENARIOS, type Scenario } from './scenarios.ts'

const MANUAL = fileURLToPath(new URL('./manual.ts', import.meta.url))
const AT_ONCE = 6

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', multiple: true },
    runs: { type: 'string', default: '1' },
    model: { type: 'string' },
  },
})
const runs = Number(values.runs)
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number from 1.')
const names = SCENARIOS.map((s) => s.name)
for (const n of values.scenario ?? []) {
  if (!names.includes(n)) throw new Error(`No scenario "${n}". Scenarios: ${names.join(', ')}.`)
}
const chosen = SCENARIOS.filter((s) => !values.scenario || values.scenario.includes(s.name))

const run = promisify(execFile)

interface StreamEvent {
  type: string
  subtype?: string
  session_id: string
  tools?: string[]
  message?: { content?: { type: string; text?: string }[] }
}

/** One message to the agent; the conversation goes on from `session` when given. */
async function say(dir: string, scenario: Scenario, text: string, session: string | undefined) {
  const child = run(
    'claude',
    [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--system-prompt',
      systemPrompt(scenario.agent),
      '--mcp-config',
      join(dir, 'mcp.json'),
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--tools',
      '',
      '--allowedTools',
      'mcp__notebook',
      ...(values.model ? ['--model', values.model] : []),
      ...(session ? ['--resume', session] : []),
    ],
    { cwd: join(dir, 'agent'), timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
  )
  child.child.stdin?.end(text)
  // Everything it said, including before a tool call; the final result holds only the last part.
  const events = (await child).stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as StreamEvent)
  const reply = events
    .filter((e) => e.type === 'assistant')
    .flatMap((e) => e.message?.content ?? [])
    .flatMap((c) => (c.type === 'text' && c.text ? [c.text] : []))
    .join('\n')
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init')
  if (!init?.tools?.some((t) => t.startsWith('mcp__notebook__'))) {
    throw new Error('the agent started without the notebook tools')
  }
  return { reply, session: init.session_id }
}

async function once(scenario: Scenario): Promise<{ passed: boolean; report: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'cos-notebook-claude-'))
  const setup = spawnSync(process.execPath, [MANUAL, 'setup', scenario.name, dir], {
    encoding: 'utf8',
  })
  if (setup.status !== 0) throw new Error(setup.stderr)
  const replies: string[] = []
  let session: string | undefined
  for (const turn of scenario.turns) {
    const r = await say(dir, scenario, turn, session)
    session = r.session
    replies.push(r.reply)
  }
  await writeFile(join(dir, 'replies.json'), JSON.stringify(replies))
  const check = spawnSync(process.execPath, [MANUAL, 'check', dir], { encoding: 'utf8' })
  const said = replies.map((r) => `  > ${r.replace(/\n+/g, '\n    ')}`).join('\n')
  return { passed: check.status === 0, report: `${check.stdout}${check.stderr}${said}\n` }
}

const queue = chosen.flatMap((s) => Array.from({ length: runs }, () => s))
const tally = new Map(chosen.map((s) => [s.name, 0]))
let errors = 0
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try {
        const { passed, report } = await once(s)
        if (passed) tally.set(s.name, tally.get(s.name)! + 1)
        console.log(report)
      } catch (e) {
        errors++
        console.log(`ERROR ${s.name}: ${e instanceof Error ? e.message : String(e)}\n`)
      }
    }
  }),
)
for (const [name, passed] of tally) console.log(`${passed}/${runs} ${name}`)
process.exitCode = !errors && [...tally.values()].every((n) => n === runs) ? 0 : 1
