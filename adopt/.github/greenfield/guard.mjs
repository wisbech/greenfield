// greenfield guard: fails a pull request that touches a protected path. Runs with plain node, no dependencies.
import { readFileSync } from 'node:fs'

// shortcut: exact paths and folder prefixes only, add globs when a tenant needs them
export function touched(paths, protectedText) {
  const entries = protectedText.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  const hit = p => entries.some(e => (e.endsWith('/') ? p.startsWith(e) : p === e))
  return [...new Set(paths.filter(hit))].sort()
}

if (process.argv[1] && process.argv[1].endsWith('guard.mjs')) {
  let text
  try {
    text = readFileSync(process.argv[2], 'utf8')
  } catch (e) {
    console.error(`greenfield guard: cannot read the protected list: ${e.message}`)
    process.exit(2)
  }
  const paths = readFileSync(0, 'utf8').split('\n').map(l => l.trim()).filter(Boolean)
  const hits = touched(paths, text)
  if (hits.length) console.log(`Protected paths changed:\n${hits.join('\n')}`)
  process.exit(hits.length ? 1 : 0)
}
