import assert from 'node:assert/strict'
import { build } from 'esbuild'

// Load the real TypeScript functions without a shell session or interactive WebView.
const result = await build({
  stdin: {
    contents:
      "export { choices, validName, commandNames } from './src/linux'; export { promptPrefix } from './src/suggestions'; export { writeClipboard,readClipboard } from './src/common'",
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
})
const { choices, validName, commandNames, promptPrefix, writeClipboard, readClipboard } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
)

function prefix(
  before,
  { after = '', wrap = false, selection = false, view = 0, screen = 'normal' } = {},
) {
  const line = {
    isWrapped: wrap,
    translateToString: (_trim, start, end) => (before + after).slice(start, end),
  }
  const active = {
    baseY: 0,
    viewportY: view,
    cursorX: before.length,
    cursorY: 0,
    type: screen,
    getLine: () => line,
  }
  return promptPrefix({ buffer: { active }, cols: 160, hasSelection: () => selection })
}
assert.equal(prefix('me@home:~$ ls'), 'ls')
assert.equal(prefix('root@lab:~# df -'), 'df -')
assert.equal(prefix('work ❯ gi'), 'gi')
assert.equal(prefix('home % '), '')
for (const opt of [
  { wrap: true },
  { selection: true },
  { view: 1 },
  { screen: 'alternate' },
  { after: 'other text' },
])
  assert.equal(prefix('user@host:~$ ls', opt), undefined)
for (const line of [
  'Password: ',
  'passphrase: ',
  'Password # ls',
  'OTP: ls',
  'not a prompt',
  'foo$ ls;',
  'user$ ls | sort',
  'user$ ls &',
  'user$ $(foo)',
])
  assert.equal(prefix(line), undefined)
for (const name of [
  'tool\n',
  'my tool',
  'a&b',
  'cmd;',
  '../test',
  '$(id)',
  '--flag',
  'ab|x',
  '%foo',
  'x'.repeat(65),
])
  assert.equal(validName(name), false)
assert.deepEqual(
  choices('ls')
    .rows.slice(0, 3)
    .map((c) => c.text),
  ['ls -la', 'ls -lh', 'ls -lt'],
)
assert.equal(choices('git st').rows[0].text, 'git status')
assert.deepEqual(
  choices('lab', ['lab-helper', 'lab$bad', 'lab bad']).rows.map((c) => c.text),
  ['lab-helper'],
)
let options = 0
for (const name of commandNames) {
  assert.equal(validName(name), true, name)
  const detail = choices(name).description
  assert.ok(detail && !detail.includes('\n'), name)
  for (const row of choices(name + ' ').rows) {
    options++
    assert.ok(row.detail && row.text.startsWith(name + ' '))
    assert.match(row.text, /^[a-zA-Z0-9_.,+% =-]+$/)
    assert.equal(prefix('test$ ' + row.text), row.text)
    assert.equal(choices(row.text).description, row.detail)
  }
}
console.log(
  'Verified prompt filtering, server names,',
  commandNames.size,
  'commands and',
  options,
  'options.',
)

// Interleave a copy with a paste while Windows is busy. No native clipboard access in this test.
const calls = []
let stored = 'previous text'
let rejectFirst
const blocked = new Promise((_, reject) => {
  rejectFirst = reject
})
globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: async (name, { message }) => {
      assert.equal(name, 'dispatch')
      calls.push(message.op)
      if (message.op === 'paste') return stored
      assert.equal(message.op, 'clipboard')
      if (message.text === 'first') return blocked
      stored = message.text
    },
  },
}
const pending = writeClipboard('first')
const pasteWhileBusy = readClipboard()
rejectFirst('clipboard occupied')
await assert.rejects(pending, /clipboard occupied/)
await assert.rejects(pasteWhileBusy, /clipboard occupied/)
assert.deepEqual(calls, ['clipboard'])
await Promise.all([writeClipboard('second'), writeClipboard('third')])
assert.equal(await readClipboard(), 'third')
assert.deepEqual(calls, ['clipboard', 'clipboard', 'clipboard', 'paste'])
console.log(
  'Verified that a failed copy blocks its queued paste and later clipboard operations recover.',
)
