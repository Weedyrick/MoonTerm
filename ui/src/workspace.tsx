import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  call,
  copy,
  div,
  el,
  fail,
  field,
  labeled,
  panel,
  run,
  size,
  span,
  toast,
  type Action,
} from './common'

export type Command = { label: string; group: string; do: Action; key?: string }
function score(name: string, q: string) {
  if (!q) return 0
  const full = name.toLowerCase()
  if (full.includes(q)) return 1000 - full.indexOf(q)
  let i = 0,
    prev = -1,
    n = 0
  for (const c of q) {
    i = full.indexOf(c, i)
    if (i < 0) return -1
    n += i === prev + 1 ? 10 : 1
    prev = i++
  }
  return n
}
function Palette({ items, close }: { items: Command[]; close: () => void }) {
  const [q, set] = useState('')
  const [index, choose] = useState(0)
  const results = items
    .map((item) => ({ item, n: score(item.label + ' ' + item.group, q.toLowerCase()) }))
    .filter((x) => x.n >= 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 60)
  function pick(item?: Command) {
    if (item) {
      close()
      run(item.do)
    }
  }
  useEffect(() => {
    document.querySelector('.palette .chosen')?.scrollIntoView({ block: 'nearest' })
  }, [index, q])
  return (
    <section className="palette" aria-label="Command palette">
      <div className="row">
        <span className="mint">⌘</span>
        <input
          autoFocus
          placeholder="Find a session, pane, snippet or action…"
          value={q}
          onChange={(e) => {
            set(e.target.value)
            choose(0)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') close()
            if (e.key === 'Enter') pick(results[index]?.item)
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              choose(
                (index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) %
                  Math.max(results.length, 1),
              )
            }
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="choices">
        {results.map(({ item }, i) => (
          <button key={i} className={i === index ? 'chosen' : ''} onClick={() => pick(item)}>
            <span className="truncate">{item.label}</span>
            <span className="muted">{item.group}</span>
            {item.key && <kbd>{item.key}</kbd>}
          </button>
        ))}
        {!results.length && <div className="empty">No matching actions</div>}
      </div>
    </section>
  )
}
export function palette(items: Command[]) {
  const old = document.querySelector<HTMLElement>('.palette input')
  if (old) {
    old.focus()
    return
  }
  const previous = document.activeElement
  const node = div('paletteHost')
  document.body.append(node)
  const root = createRoot(node)
  function close() {
    document.removeEventListener('pointerdown', outside, true)
    root.unmount()
    node.remove()
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
  }
  function outside(e: Event) {
    if (!node.contains(e.target as Node)) close()
  }
  document.addEventListener('pointerdown', outside, true)
  root.render(<Palette items={items} close={close} />)
}
type LocalRow = { name: string; path: string; type: 'dir' | 'file'; size: number; modified: number }
type LocalDir = { entries: LocalRow[]; parent: string | null; path: string }
type LocalArgs = {
  choose: (path: string) => void
  folder?: (path: string) => void
  picking?: boolean
  foldersOnly?: boolean
  inspect?: (path: string, folder: boolean) => void
  refresh?: number
}
function Local({ choose, folder, picking, refresh, inspect, foldersOnly }: LocalArgs) {
  const [data, update] = useState<LocalDir>()
  const [path, change] = useState('')
  const [filter, query] = useState('')
  const [selected, select] = useState('')
  const pending = useRef(0)
  async function load(p: string) {
    const seq = ++pending.current
    try {
      const next = await call<LocalDir>('local', { path: p })
      if (pending.current !== seq) return
      next.entries.sort(
        (a, b) =>
          Number(b.type === 'dir') - Number(a.type === 'dir') ||
          a.name.localeCompare(b.name, undefined, { numeric: true }),
      )
      change(next.path)
      select('')
      query('')
      update(next)
      folder?.(next.path)
    } catch (e) {
      fail(e)
    }
  }
  useEffect(() => {
    load(data?.path || '')
  }, [refresh])
  const shown =
    data?.entries.filter(
      (f) => (!foldersOnly || f.type === 'dir') && f.name.toLowerCase().includes(filter.toLowerCase()),
    ) || []
  function enter(item: LocalRow) {
    if (item.type === 'dir') load(item.path)
    else choose(item.path)
  }
  return (
    <div className="local">
      <div className="localTools">
        <strong>{foldersOnly ? 'Choose a folder' : picking ? 'Local files' : 'This PC'}</strong>
        <span className="spacer" />
        <button title="User folder" onClick={() => load('')}>
          Home
        </button>
        <button disabled={!data?.parent} onClick={() => load(data!.parent!)}>
          Up
        </button>
        <button onClick={() => load(path)}>Refresh</button>
      </div>
      <input
        aria-label="Local folder"
        spellCheck={false}
        value={path}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.stopPropagation()
            load(path)
          }
        }}
      />
      <input
        type="search"
        aria-label="Filter local files"
        placeholder="Filter local files"
        value={filter}
        onChange={(e) => query(e.target.value)}
      />
      <div className="localList">
        {shown.slice(0, 2000).map((item) => (
          <button
            key={item.name}
            title={item.path}
            className={'entry ' + (selected === item.path ? 'selected' : '')}
            onClick={() => {
              select(item.path)
              if (foldersOnly) folder?.(item.path)
            }}
            onDoubleClick={() => enter(item)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                enter(item)
              }
            }}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill={item.type === 'dir' ? '#80b6eb' : 'none'}
              stroke={item.type === 'dir' ? '#a0caff' : 'currentColor'}
              strokeWidth="1.7"
            >
              <path
                d={
                  item.type === 'dir'
                    ? 'M2 5H9L12 8H22V20H2Z'
                    : 'M5 3H15L19 7V21H5ZM14 3V8H19M8 12H16M8 16H15'
                }
              />
            </svg>
            <span className="truncate">{item.name}</span>
            <span className="bytes">{item.type === 'dir' ? '' : size(item.size)}</span>
          </button>
        ))}
        {shown.length > 2000 && <div className="muted">Filter to show more files.</div>}
        {!shown.length && <div className="empty">No visible files</div>}
      </div>
      <div className="localTools">
        <span className="muted">
          {shown.length} {shown.length === 1 ? 'item' : 'items'}
        </span>
        <span className="spacer" />
        {inspect && (
          <button
            className="small"
            title="Check local file or folder"
            disabled={!selected}
            onClick={() => {
              const row = data?.entries.find((r) => r.path === selected)
              if (row) inspect(row.path, row.type === 'dir')
            }}
          >
            Scan / SHA-256
          </button>
        )}
        <button
          className="secondary small"
          disabled={!selected}
          onClick={() => {
            const row = data?.entries.find((r) => r.path === selected)
            if (row) enter(row)
          }}
        >
          {data?.entries.find((r) => r.path === selected)?.type === 'dir'
            ? 'Open'
            : picking
              ? 'Choose file'
              : 'Upload →'}
        </button>
      </div>
    </div>
  )
}
export function mountLocal(args: LocalArgs) {
  const node = div('localHost')
  const root = createRoot(node)
  let refresh = 0
  const draw = () => root.render(<Local {...args} refresh={++refresh} />)
  draw()
  return { node, draw, destroy: () => root.unmount() }
}
export async function pickSessionFolder() {
  let chosen = ''
  const local = mountLocal({
    picking: true,
    foldersOnly: true,
    folder: (p) => {
      chosen = p
    },
    choose: () => {},
  })
  local.node.classList.add('picker')
  const ok = await panel('Choose folder for portable sessions', local.node, 'Use this folder', false, {
    search: true,
    validate: () => !!chosen,
  })
  local.destroy()
  return ok ? chosen : ''
}
export async function pickKey(title = 'Choose OpenSSH key') {
  let chosen = ''
  const local = mountLocal({
    picking: true,
    choose: (p) => {
      chosen = p
      local.node.closest('.drawer')?.querySelector<HTMLButtonElement>('.primary')?.click()
    },
  })
  local.node.classList.add('picker')
  const ok = await panel(title, local.node, 'Done', false, { validate: () => !!chosen })
  local.destroy()
  return ok ? chosen : ''
}
export type Snippet = { id: string; name: string; code: string; host: string }
export async function editSnippet(host: string, snip?: Snippet) {
  const name = field('text', 'e.g. Latest logs', snip?.name || '')
  const scope = field('text', 'All hosts', snip?.host ?? host)
  const text = el('textarea', 'source')
  text.placeholder = 'Command with optional {{variables}}'
  text.value = snip?.code || ''
  text.spellcheck = false
  name.required = text.required = true
  const node = div(
    'dialogBody',
    labeled('Name', name),
    labeled('Host (optional)', scope),
    labeled('Command', text),
    span('muted', 'Snippets open for review in Blocks. Enter variables as {{name}}.'),
  )
  if (
    !(await panel(snip ? 'Edit snippet' : 'New snippet', node, 'Save snippet', false, {
      validate: () => name.reportValidity() && text.reportValidity(),
    }))
  )
    return
  return {
    name: name.value,
    code: text.value,
    host: scope.value.trim(),
    id: snip?.id || crypto.randomUUID(),
  }
}
export async function expand(s: Snippet) {
  let text = s.code
  for (const key of new Set([...text.matchAll(/\{\{([\w.-]+)\}\}/g)].map((m) => m[1]))) {
    const input = field('text', key)
    if (
      !(await panel(
        'Snippet variable',
        div(
          'dialogBody',
          labeled(key, input),
          span('muted', 'Inserted literally. Check quoting before you run.'),
        ),
        'Insert',
      ))
    )
      return ''
    text = text.replaceAll('{{' + key + '}}', () => input.value)
  }
  return text
}
import { activity, bytes } from './activity'
type Block = {
  id: string
  command: string
  cwd: string
  output: string
  error: string
  code?: number
  duration?: number
  pinned: boolean
  folded: boolean
}
export function blockView(session: string, host: string) {
  const node = div('blocks')
  const root = createRoot(node)
  let fill = (s: string) => {}
  let home = '~'
  function Blocks() {
    const [blocks, set] = useState<Block[]>([])
    const [cmd, change] = useState('')
    const [cwd, dir] = useState(home)
    const [query, search] = useState('')
    const [busy, wait] = useState(false)
    const input = useRef<HTMLTextAreaElement>(null)
    fill = (text) => {
      change(text)
      input.current?.focus()
    }
    function update(id: string, x: Partial<Block>) {
      set((b) => b.map((i) => (i.id === id ? { ...i, ...x } : i)))
    }
    async function execute() {
      if (!cmd.trim() || busy) return
      const id = crypto.randomUUID(),
        command = cmd
      wait(true)
      set((b) => [{ id, command, cwd, output: '', error: '', pinned: false, folded: false }, ...b])
      change('')
      try {
        const meter = activity(session)
        if (meter) meter.blocks.tx += bytes(command)
        const result = await call<Partial<Block>>('block', { session, command, cwd })
        if (meter) meter.blocks.rx += bytes(result.output || '') + bytes(result.error || '')
        update(id, result)
      } catch (e) {
        update(id, { error: String(e), code: 255 })
      } finally {
        wait(false)
      }
    }
    return (
      <>
        <div className="blockHead">
          <strong>Command blocks</strong>
          <span className="muted truncate">{host}</span>
          <span className="spacer" />
          <input
            type="search"
            placeholder="Search output"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <div className="blockForm">
          <div className="row">
            <span className="muted">Directory</span>
            <input aria-label="Working directory" value={cwd} onChange={(e) => dir(e.target.value)} />
          </div>
          <textarea
            ref={input}
            spellCheck={false}
            placeholder="Type a command or choose a snippet with Ctrl+K"
            value={cmd}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault()
                execute()
              }
            }}
          />
          <div className="row">
            <span className="muted grow">
              Each run opens a separate SSH command channel. Shell state stays in the terminal.
            </span>
            <button className="primary" onClick={execute} disabled={busy || !cmd.trim()}>
              {busy ? 'Running…' : 'Run  Ctrl+Enter'}
            </button>
          </div>
        </div>
        <div className="blockList">
          {blocks
            .filter((b) =>
              (b.command + ' ' + b.output + ' ' + b.error).toLowerCase().includes(query.toLowerCase()),
            )
            .sort((a, b) => Number(b.pinned) - Number(a.pinned))
            .map((b) => (
              <article key={b.id}>
                <div className="row">
                  <span className="muted truncate grow">
                    {host} · {b.cwd} {b.duration != null ? ' · ' + b.duration + ' ms' : ''}
                  </span>
                  <span className={b.code ? 'red' : 'mint'}>
                    {b.code == null ? 'Running' : 'Exit ' + b.code}
                  </span>
                  <button onClick={() => update(b.id, { folded: !b.folded })}>
                    {b.folded ? 'Expand' : 'Fold'}
                  </button>
                  <button onClick={() => update(b.id, { pinned: !b.pinned })}>
                    {b.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    onClick={() => {
                      copy([b.command, b.output, b.error].join('\n'), 'Block copied')
                    }}
                  >
                    Copy
                  </button>
                  <button onClick={() => fill(b.command)}>Reuse</button>
                </div>
                <pre className="mint">$ {b.command}</pre>
                {!b.folded && (
                  <>
                    <pre>{b.output}</pre>
                    <pre className="red">{b.error}</pre>
                  </>
                )}
              </article>
            ))}
        </div>
      </>
    )
  }
  root.render(<Blocks />)
  return { node, fill: (text: string) => fill(text), destroy: () => root.unmount() }
}
