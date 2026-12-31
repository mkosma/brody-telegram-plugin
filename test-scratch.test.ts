// test-scratch.ts and revert-proofs.py: BRIEF-a-test-run-removes-its-scratch-folders-2026-12-31.
//
// Each case is a real `bun test`, or a real revert-proofs.py, in a small tree
// of its own, with this repository's bunfig.toml and test-scratch.ts copied in
// and TMPDIR pointed at an empty folder. So no run here reads or removes
// anything in the user's temporary folder, even with a guard taken out.

import { test, expect, setDefaultTimeout } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

setDefaultTimeout(30_000)

const PREFIX = 'fleet-test-run-'
const LEAVES_A_FOLDER = `
import { test, expect } from 'bun:test'
import { appendFileSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const note = (path: string) => appendFileSync(process.env.NOTES!, path + '\\n')
`
const PASSES = `${LEAVES_A_FOLDER}
test('leaves a folder, and so does a process given its environment', () => {
  note(mkdtempSync(join(tmpdir(), 'left-')))
  note(Bun.spawnSync(['sh', '-c', 'mkdir "$TMPDIR/child" && echo "$TMPDIR/child"'], { env: { ...process.env } }).stdout.toString().trim())
})
`
const FAILS = `${LEAVES_A_FOLDER}
test('leaves a folder and fails', () => {
  note(mkdtempSync(join(tmpdir(), 'left-')))
  expect(1).toBe(2)
})
`
const HANGS = `${LEAVES_A_FOLDER}
test('leaves a folder and never ends', async () => {
  note(mkdtempSync(join(tmpdir(), 'left-')))
  await new Promise(() => setInterval(() => {}, 1000))
}, 60_000)
`

function tree(body: string) {
  const home = mkdtempSync(join(tmpdir(), 'test-scratch-'))
  const [project, temp, notes] = [join(home, 'project'), join(home, 'temp'), join(home, 'notes')]
  mkdirSync(project)
  mkdirSync(temp)
  writeFileSync(notes, '')
  for (const name of ['bunfig.toml', 'test-scratch.ts']) copyFileSync(join(import.meta.dir, name), join(project, name))
  writeFileSync(join(project, 'a.test.ts'), body)
  const env: Record<string, string | undefined> = { ...process.env, TMPDIR: temp, NOTES: notes }
  for (const name of ['FLEET_TEST_KEEP', 'REVERT_PROOFS_FILES']) delete env[name]
  return {
    project, temp, env,
    left: () => readdirSync(temp).sort(),
    noted: () => readFileSync(notes, 'utf8').split('\n').filter(Boolean),
    start: (cmd: string[], extra: Record<string, string> = {}) =>
      Bun.spawn(cmd, { cwd: project, env: { ...env, ...extra }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }),
  }
}
type Tree = ReturnType<typeof tree>

async function run(t: Tree, extra: Record<string, string> = {}, cmd = [process.execPath, 'test']) {
  const p = t.start(cmd, extra)
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { rc: await p.exited, out: out + err }
}

async function killPartWay(t: Tree) {
  const p = t.start([process.execPath, 'test'])
  const end = Date.now() + 20_000
  while (!t.noted().length && Date.now() < end) await Bun.sleep(20)
  p.kill('SIGKILL')
  await p.exited
  expect(t.noted()).toHaveLength(1)
}

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000)
const age = (path: string, days = 1.01) => utimesSync(path, daysAgo(days), daysAgo(days))

test('test scratch: what a run makes, and what a process given its environment makes, lands in one folder that goes when the run ends', async () => {
  const t = tree(PASSES)
  const r = await run(t)
  expect(r.rc, r.out).toBe(0)
  expect(t.noted()).toHaveLength(2)
  for (const path of t.noted()) expect(path).toStartWith(join(t.temp, PREFIX))
  expect(t.left()).toEqual([])
})

test('test scratch: a run with a failing test removes its folder too', async () => {
  const t = tree(FAILS)
  const r = await run(t)
  expect(r.rc, r.out).not.toBe(0)
  expect(t.noted()).toHaveLength(1)
  expect(t.left()).toEqual([])
})

test('test scratch: FLEET_TEST_KEEP=1 keeps the folder and prints where it is', async () => {
  const t = tree(PASSES)
  const r = await run(t, { FLEET_TEST_KEEP: '1' })
  expect(r.rc, r.out).toBe(0)
  expect(t.left()).toHaveLength(1)
  expect(r.out).toContain(`kept ${join(t.temp, t.left()[0]!)}`)
  expect(existsSync(t.noted()[0]!)).toBe(true)
})

test('test scratch: a killed run leaves its folder, and a run a day later removes it', async () => {
  const t = tree(HANGS)
  await killPartWay(t)
  const killed = t.left()
  expect(killed).toHaveLength(1)
  writeFileSync(join(t.project, 'a.test.ts'), PASSES)

  age(join(t.temp, killed[0]!), 0.9)
  await run(t)
  expect(t.left()).toEqual(killed)

  age(join(t.temp, killed[0]!))
  const r = await run(t)
  expect(r.rc, r.out).toBe(0)
  expect(t.left()).toEqual([])
})

test('test scratch: an old folder with another name stays', async () => {
  const t = tree(PASSES)
  for (const name of ['notes-e2e-abc123', 'my-fleet-test-run-abc123']) { mkdirSync(join(t.temp, name)); age(join(t.temp, name)) }
  await run(t)
  expect(t.left()).toEqual(['my-fleet-test-run-abc123', 'notes-e2e-abc123'])
})

test('test scratch: a link and a file with the right name stay, however old', async () => {
  const t = tree(PASSES)
  const target = join(t.temp, 'target')
  mkdirSync(target)
  writeFileSync(join(target, 'precious'), '')
  symlinkSync(target, join(t.temp, `${PREFIX}link`))
  writeFileSync(join(t.temp, `${PREFIX}file`), '')
  age(join(t.temp, `${PREFIX}file`))
  age(target)
  // utimes follows a link, so the link's own time is set with touch -h.
  expect(Bun.spawnSync(['touch', '-h', '-t', '202001010000', join(t.temp, `${PREFIX}link`)]).exitCode).toBe(0)
  await run(t)
  expect(t.left()).toEqual([`${PREFIX}file`, `${PREFIX}link`, 'target'])
  expect(readdirSync(target)).toEqual(['precious'])
})

test('test scratch: a folder that belongs to another user stays', async () => {
  // Only root can give a folder away, so here the run is told it is another user.
  const t = tree(PASSES)
  writeFileSync(join(t.project, 'another-user.ts'), 'const me = process.getuid!()\nprocess.getuid = () => me + 1\n')
  writeFileSync(join(t.project, 'bunfig.toml'), '[test]\npreload = ["./another-user.ts", "./test-scratch.ts"]\n')
  mkdirSync(join(t.temp, `${PREFIX}theirs`))
  age(join(t.temp, `${PREFIX}theirs`))
  const r = await run(t)
  expect(r.rc, r.out).toBe(0)
  expect(t.left()).toEqual([`${PREFIX}theirs`])
})

// revert-proofs.py, with one made-up revert in place of its own list.
function proofs(body: string) {
  const t = tree(body)
  copyFileSync(join(import.meta.dir, 'revert-proofs.py'), join(t.project, 'revert-proofs.py'))
  for (const name of ['hooks', 'node_modules']) mkdirSync(join(t.project, name))
  writeFileSync(join(t.project, 'part.ts'), 'export const part = 1\n')
  writeFileSync(join(t.project, 'run-proofs.py'), `
import importlib.machinery, importlib.util, os, sys
sys.dont_write_bytecode = True
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "revert-proofs.py")
loader = importlib.machinery.SourceFileLoader("revert_proofs", path)
module = importlib.util.module_from_spec(importlib.util.spec_from_loader("revert_proofs", loader))
loader.exec_module(module)
module.REVERTS = [("X1", "made up", "part.ts", "part = 1", "part = 2", "the part is there")]
sys.exit(module.main([]))
`)
  return { ...t, cmd: ['/usr/bin/python3', '-I', join(t.project, 'run-proofs.py')] }
}
const NEEDS_THE_PART = `${LEAVES_A_FOLDER}
import { part } from './part.ts'
test('the part is there', () => {
  note(mkdtempSync(join(tmpdir(), 'left-')))
  expect(part).toBe(1)
})
`

test('test scratch: revert-proofs.py runs its copies inside its own folder, with the preload, and removes it', async () => {
  const t = proofs(NEEDS_THE_PART)
  const r = await run(t, {}, t.cmd)
  expect(r.rc, r.out).toBe(0)
  expect(r.out).toContain('X1')
  expect(t.noted()).toHaveLength(2)                          // the baseline and the one revert
  for (const path of t.noted()) {
    const parts = path.slice(t.temp.length + 1).split('/')
    expect(parts).toHaveLength(3)                            // its folder, the copy's run, what the test made
    expect(parts[0]).toStartWith(PREFIX)
    expect(parts[1]).toStartWith(PREFIX)
  }
  expect(t.left()).toEqual([])
})

test('test scratch: revert-proofs.py keeps its folder under FLEET_TEST_KEEP=1 and prints where it is', async () => {
  const t = proofs(NEEDS_THE_PART)
  const r = await run(t, { FLEET_TEST_KEEP: '1' }, t.cmd)
  expect(r.rc, r.out).toBe(0)
  expect(t.left()).toHaveLength(1)
  expect(r.out).toContain(`kept ${join(t.temp, t.left()[0]!)}`)
})

test('test scratch: a killed revert-proofs.py leaves its folder, and a test run a day later removes it', async () => {
  const t = proofs(HANGS)
  // Killed together with the test run it started.
  await t.start(['/usr/bin/python3', '-I', '-c', `
import os, signal, subprocess, sys, time
p = subprocess.Popen(sys.argv[1:], start_new_session=True)
while p.poll() is None and not os.path.getsize(os.environ["NOTES"]): time.sleep(0.02)
os.killpg(p.pid, signal.SIGKILL)
p.wait()
`, ...t.cmd]).exited
  expect(t.noted()).toHaveLength(1)
  expect(t.left()).toHaveLength(1)
  writeFileSync(join(t.project, 'a.test.ts'), PASSES)
  age(join(t.temp, t.left()[0]!))
  const r = await run(t)
  expect(r.rc, r.out).toBe(0)
  expect(t.left()).toEqual([])
})
