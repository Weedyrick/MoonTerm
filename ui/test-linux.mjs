import assert from 'node:assert/strict'
import './check-version.mjs'
import { build } from 'esbuild'

// Load the real TypeScript functions without a shell session or interactive WebView.
const result = await build({
  stdin: {
    contents:
      `export { TerminalFrames } from './src/terminalFrames'
       export { TerminalInput, needsPasteReview } from './src/terminalInput'
       export { zapxProfile } from './src/zapx'
       export { sampleDate, chartValues } from './src/zapxManage'
       export { choices, validName, commandNames } from './src/linux'
       export { promptPrefix } from './src/suggestions'
       export { writeClipboard, readClipboard, setClipboardClear, additions } from './src/common'`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
})
globalThis.matchMedia = () => ({ matches: false })
const { TerminalFrames, TerminalInput, needsPasteReview, zapxProfile, sampleDate, chartValues, additions,
  choices, validName, commandNames, promptPrefix, writeClipboard, readClipboard, setClipboardClear } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
)
delete globalThis.matchMedia
assert.equal(sampleDate(1e30),'')
assert.equal(sampleDate('bad date'),'')
assert.equal(sampleDate(1700000000),sampleDate(1700000000000))
assert.deepEqual(chartValues([{cpu:0},{cpu:null},{cpu:50}], 'cpu'), {heights:[0,null,50],label:'50.0%'})
assert.equal(chartValues([{rx:2048}], 'rx').label,'2.0 KiB/s')
assert.equal(chartValues([{}], 'ram').label,'Unavailable')
assert.equal(chartValues([{fan:2050,fanUnit:'RPM'}],'fan').label,'2050.0 RPM')

{
  const local = [], other = []
  const input = new TerminalInput(s => local.push(s), s => other.push(s))
  input.data('a')
  input.paste({ paste: text => input.data(text) }, 'clipboard')
  assert.throws(() => input.paste({ paste() { throw Error('closed') } }, 'unused'))
  input.data('b')
  assert.deepEqual(local, ['a', 'clipboard', 'b'])
  assert.deepEqual(other, ['a', 'b'])
  for (const c of ['\n', '\r', '\t', '\x1b', '\x85', '\u2028', '\u2029'])
    assert.ok(needsPasteReview('one' + c + 'two'))
  for(const c of ['\u200b','\u202e','\u2066','\ufeff']) assert.ok(needsPasteReview('one'+c+'two'))
  assert.equal(needsPasteReview('hello world 世界'), false)
  console.log('Verified focused-only paste, control review and broadcast recovery.')
}
{
  const server = { name: 'Demo', host: '192.0.2.5', token: 'excluded', startCommand: 'excluded' }
  const prefs = { ...additions, sshPort: 2222, defaultUser: 'example' }
  for (const mode of ['ssh', 'sftp', 'rdp']) {
    const p = zapxProfile(server, mode, prefs)
    assert.equal(p.transport, mode)
    assert.equal(p.port, mode === 'rdp' ? 3389 : 2222)
    assert.equal(p.user, mode === 'rdp' ? '' : 'example')
    assert.equal(p.options.group, 'ZapX')
    assert.equal(p.host, server.host)
    assert.ok(!JSON.stringify(p).includes('excluded'))
  }
  assert.throws(() => zapxProfile({ host: null }, 'ssh', prefs))
  console.log('Verified ZapX session defaults and exclusion of unrelated fields.')
}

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

// A delayed clipboard auto-clear must not erase a newer copy of the same text.
const timers = []
globalThis.window.setTimeout = (fn) => {
  timers.push(fn)
  return timers.length
}
setClipboardClear(30)
await writeClipboard('repeat')
await writeClipboard('repeat')
assert.equal(timers.length, 2)
await timers[0]()
assert.equal(await readClipboard(), 'repeat')
await timers[1]()
assert.equal(await readClipboard(), '')
console.log('Verified that an older clipboard auto-clear timer does not erase a newer copy.')

// Replay the ConPTY pattern where a read ends with the next screen erase.
{
  const writes = []
  const frames = new TerminalFrames(s => writes.push(s))
  const clear = '\x1b[2J'
  const top = '\x1b[?25l\x1b[H\x1b[?25h'
  const frame = 'Device lo\r\nIncoming:\r\nOutgoing:\r\nTtl: 123 kByte'
  frames.push('shell> ')
  assert.deepEqual(writes, ['shell> '])
  for (let split = 0; split <= clear.length; split++) {
    writes.length = 0
    frames.push(clear + frame + top + clear.slice(0, split))
    frames.push(clear.slice(split))
    frames.push(frame.slice(0, 10))
    frames.push(frame.slice(10))
    assert.deepEqual(writes, [clear + frame + top])
    frames.flush()
    assert.deepEqual(writes, [clear + frame + top, clear + frame])
  }
  writes.length = 0
  const raw = clear + clear + frame + '\xc3\xa9' + top + clear + frame + '\x1b[?1049l'
  for (const byte of raw) frames.push(byte)
  frames.flush()
  assert.equal(writes.join(''), raw)
  assert.equal(writes.length, 2)
  writes.length = 0
  frames.push(clear)
  await new Promise(resolve => setTimeout(resolve, 125))
  assert.deepEqual(writes, [clear])
  frames.push(clear + frame)
  frames.cancel()
  await new Promise(resolve => setTimeout(resolve, 110))
  assert.deepEqual(writes, [clear])
  console.log('Verified split screen refreshes, binary output, intentional clears and teardown.')
}
