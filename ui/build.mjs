import { build } from 'esbuild'
import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { landscape } from './landscape.mjs'

mkdirSync('dist', { recursive: true })
for (const f of ['index.html', 'logo.svg']) copyFileSync('src/' + f, 'dist/' + f)
writeFileSync('dist/horizon.svg', landscape())
const svg = readFileSync('src/logo.svg')
const sizes = [16, 24, 32, 48, 64, 128, 256]
const images = sizes.map((width) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng(),
)
const header = Buffer.alloc(6 + 16 * images.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let at = header.length
images.forEach((image, i) => {
  const pos = 6 + i * 16
  header[pos] = header[pos + 1] = sizes[i] % 256
  header.writeUInt16LE(1, pos + 4)
  header.writeUInt16LE(32, pos + 6)
  header.writeUInt32LE(image.length, pos + 8)
  header.writeUInt32LE(at, pos + 12)
  at += image.length
})
writeFileSync('dist/MoonTerm.ico', Buffer.concat([header, ...images]))
await build({
  entryPoints: ['src/app.ts', 'src/style.css'],
  bundle: true,
  format: 'esm',
  minify: true,
  legalComments: 'eof',
  loader: { '.woff2': 'file' },
  assetNames: '[name]',
  outdir: 'dist',
  target: 'chrome120',
  external: ['./horizon.svg'],
})
writeFileSync('dist/style.css', readFileSync('src/workspace.css'), { flag: 'a' })
writeFileSync('dist/style.css', readFileSync('src/expand.css'), { flag: 'a' })
writeFileSync('dist/style.css', readFileSync('src/tools.css'), { flag: 'a' })
writeFileSync('dist/style.css', readFileSync('src/desktop.css'), { flag: 'a' })
writeFileSync('dist/style.css', readFileSync('src/upgrade.css'), { flag: 'a' })
writeFileSync('dist/style.css', readFileSync('src/desk.css'), { flag: 'a' })
