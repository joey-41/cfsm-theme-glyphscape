import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const distDir = path.join(rootDir, 'dist')
const outDir = path.join(rootDir, 'release', 'nezha')
const outFile = path.join(outDir, 'dist.zip')

if (!existsSync(path.join(distDir, 'index.html'))) {
  throw new Error('dist/ is missing. Run `npm run build` (Nezha target) first.')
}

// Nezha's frontend installer (Dashboard v2.13+, Settings -> Frontends) expects a release
// asset named `dist.zip` whose entries all live beneath `dist/` (dist/index.html, dist/assets/...).
const staging = mkdtempSync(path.join(os.tmpdir(), 'glyphscape-nezha-'))
try {
  cpSync(distDir, path.join(staging, 'dist'), { recursive: true })
  mkdirSync(outDir, { recursive: true })
  rmSync(outFile, { force: true })
  execFileSync('zip', ['-rq', outFile, 'dist'], { cwd: staging, stdio: 'inherit' })
  console.log(`✓ packaged ${path.relative(rootDir, outFile)}`)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
