import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const json = path => JSON.parse(read(path))
const { version } = json('../src-tauri/tauri.conf.json')
assert.match(version, /^\d+\.\d+\.\d+$/)
const lock = json('package-lock.json')
const cargo = read('../src-tauri/Cargo.lock').split(/^\[\[package\]\]/m)
  .find(block => /^name = "moonterm"$/m.test(block))
const tomlVersion = block => block?.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
for (const [source, value] of Object.entries({
  'package.json': json('package.json').version,
  'package-lock.json': lock.version,
  'package-lock.json root': lock.packages[''].version,
  'Cargo.toml': tomlVersion(read('../src-tauri/Cargo.toml').split(/^\[/m).find(s => s.startsWith('package]'))),
  'Cargo.lock': tomlVersion(cargo),
  'GUIDE.md': read('../GUIDE.md').match(/^# MoonTerm (\S+) user guide/m)?.[1],
  'README.md': read('../README.md').match(/^## Download (\S+)/m)?.[1],
})) {
  assert.equal(value, version, `${source} reports ${value}, expected ${version}`)
}

const downloads = read('../README.md').split(/^## Download /m)[1].split(/^## /m)[0]
for (const file of ['MoonTerm.exe', `MoonTerm-${version}-win-x64.zip`,
  `MoonTerm-${version}-source.zip`, 'SHA256SUMS.txt']) {
  assert.ok(downloads.includes(`/releases/download/v${version}/${file})`),
    `README.md needs a v${version} download link for ${file}`)
}
console.log(`Verified MoonTerm ${version} manifests, lockfiles and release documentation.`)
