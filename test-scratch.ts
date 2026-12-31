// Loaded before any test file (bunfig.toml): the run's one scratch folder.
// Every tmpdir() after this lands inside it, and it goes when the run ends.
// A killed run, or one stopped by --bail, never gets to its end, so each run
// first removes the folders such runs left more than a day ago.
// FLEET_TEST_KEEP=1 keeps this run's folder and prints where it is.
import { afterAll } from 'bun:test'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const PREFIX = 'fleet-test-run-' // revert-proofs.py names its folder the same way
const DAY_MS = 24 * 60 * 60 * 1000

const root = tmpdir()
for (const name of readdirSync(root)) {
  if (!name.startsWith(PREFIX)) continue
  const path = join(root, name)
  try {
    const s = lstatSync(path) // not stat: a link is never followed
    if (!s.isDirectory()) continue
    if (s.uid !== process.getuid!()) continue
    if (Date.now() - s.mtimeMs < DAY_MS) continue
    rmSync(path, { recursive: true, force: true })
  } catch (e) {
    // Another run may have removed it first; anything else is said, and stops no test.
    if ((e as { code?: string }).code !== 'ENOENT') console.error(`test-scratch: could not remove ${path}: ${e}`)
  }
}

const dir = mkdtempSync(join(root, PREFIX))
process.env.TMPDIR = dir

afterAll(() => {
  if (process.env.FLEET_TEST_KEEP === '1') console.error(`test-scratch: kept ${dir}`)
  else rmSync(dir, { recursive: true, force: true })
})
