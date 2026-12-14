import type { Terminal } from '@xterm/xterm'
import { choices, commandNames, validName, type Suggestion } from './linux'
import { div, el, span, btn, call, toast, type Prefs } from './common'

// Only the echoed command at the end of an ordinary prompt can be completed.
// Don't collect keystrokes, retain shell history, or examine hidden password input.
export function promptPrefix(term: Terminal): string | undefined {
  const buf = term.buffer.active
  if (
    buf.type !== 'normal' ||
    buf.viewportY !== buf.baseY ||
    term.hasSelection() ||
    buf.cursorX >= term.cols
  )
    return
  const line = buf.getLine(buf.baseY + buf.cursorY)
  if (!line || line.isWrapped || line.translateToString(true, buf.cursorX).trim()) return
  const before = line.translateToString(false, 0, buf.cursorX)
  const m = before.match(/^(?:[^\r\n]{0,300}[$#%❯➜λ]) +([a-zA-Z0-9_.+,=% -]{0,90})$/u)
  if (!m || /password|passphrase|verification code|one.time code|pin code/i.test(before)) return
  return m[1]
}

type Entry = { name: string; type: string; mode: string }
export class LinuxHints {
  private box = div('linuxHints')
  private rows: Suggestion[] = []
  private expanded = false
  private index = 0
  private activePrefix = ''
  private timer?: number
  private armed = false
  private minColumn = 0
  private server: string[] = []
  private loading = false
  private dead = false
  constructor(
    private term: Terminal,
    private shell: HTMLElement,
    private mode: Prefs['linuxSuggestions'],
    private available: () => boolean,
  ) {
    this.box.hidden = true
    this.box.setAttribute('role', 'region')
    this.box.ariaLabel = 'Linux command suggestions'
    this.box.onpointerdown = (e) => e.preventDefault()
    this.shell.append(this.box)
    this.term.onWriteParsed(() => {
      if (this.armed) {
        clearTimeout(this.timer)
        this.timer = window.setTimeout(() => this.refresh(), 65)
      } else if (!this.box.hidden && this.prefix() !== this.activePrefix) this.dismiss()
    })
    this.term.onResize(() => this.dismiss())
    this.term.onScroll(() => this.dismiss())
    this.term.onSelectionChange(() => this.dismiss())
    this.term.buffer.onBufferChange(() => this.dismiss())
    this.shell.addEventListener('focusout', () => this.dismiss())
  }
  setMode(mode: string) {
    this.mode = mode
    this.dismiss()
    if (mode === 'off') this.server = []
  }
  private prefix() {
    if (
      this.dead ||
      this.mode === 'off' ||
      !this.available() ||
      !this.shell.contains(document.activeElement) ||
      !this.shell.offsetWidth ||
      !this.shell.querySelector('.xterm:focus-within')
    )
      return
    return promptPrefix(this.term)
  }
  // Delay until the server echoes input. A slow echo must never extend an older token.
  input(delta: number | undefined) {
    const expected = this.armed ? this.minColumn : this.term.buffer.active.cursorX
    this.dismiss()
    if (this.mode !== 'auto' || delta === undefined || this.prefix() === undefined) return
    this.armed = true
    this.minColumn = Math.max(0, expected + delta)
    this.timer = window.setTimeout(() => this.dismiss(), 2500)
  }
  private refresh() {
    const prefix = this.prefix()
    if (!prefix) return this.dismiss()
    if (this.term.buffer.active.cursorX !== this.minColumn) {
      this.timer = window.setTimeout(() => this.dismiss(), 1200)
      return
    }
    this.armed = false
    this.show(prefix)
  }
  dismiss() {
    this.armed = false
    clearTimeout(this.timer)
    this.box.hidden = true
    this.activePrefix = ''
    this.index = 0
    this.rows = []
    this.expanded = false
    this.box.replaceChildren()
  }
  async loadNames(session: string) {
    if (this.loading || this.dead) return
    this.loading = true
    const names = new Set<string>()
    let read = 0
    try {
      // One explicit request, known binary directories only. No commands or file reads.
      for (const path of [
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        '/usr/local/sbin',
        '/usr/sbin',
        '/sbin',
      ]) {
        if (this.dead || this.mode === 'off') return
        try {
          const { entries } = await call<{ entries: Entry[] }>('list', { session, path })
          read++
          for (const entry of entries) {
            if (names.size >= 12000) break
            if (
              (entry.type === 'link' || (entry.type === 'file' && parseInt(entry.mode, 8) & 0o111)) &&
              validName(entry.name) &&
              !commandNames.has(entry.name)
            )
              names.add(entry.name)
          }
        } catch {
          /* Not every server exposes every directory over SFTP. */
        }
      }
      if (this.dead || this.mode === 'off') return
      if (!read) throw new Error('The SFTP session could not read any command directories.')
      this.server = Array.from(names).sort()
      toast(
        this.server.length +
          (this.server.length === 1
            ? ' additional command name loaded for this tab.'
            : ' additional command names loaded for this tab.'),
      )
    } finally {
      this.loading = false
    }
  }
  get loaded() {
    return this.server.length > 0
  }
  forgetNames() {
    this.server = []
    this.dismiss()
  }
  private show(prefix: string) {
    const { rows, description } = choices(prefix, this.server)
    if (!rows.length && !description) return this.dismiss()
    this.activePrefix = prefix
    this.rows = rows
    this.index = 0
    this.draw(description)
  }
  private draw(description?: string) {
    const screen = this.shell.querySelector<HTMLElement>('.xterm-screen')
    if (!screen || this.shell.clientWidth < 180) return this.dismiss()
    const rect = screen.getBoundingClientRect(),
      host = this.shell.getBoundingClientRect()
    const buffer = this.term.buffer.active
    const rowHeight = rect.height / this.term.rows
    const cursorTop = rect.top - host.top + buffer.cursorY * rowHeight
    const x =
      rect.left - host.left + ((buffer.cursorX - this.activePrefix.length) * rect.width) / this.term.cols
    const above = cursorTop - 5,
      below = host.height - cursorTop - rowHeight - 5
    const available = Math.max(above, below)
    if (available < 72) return this.dismiss()
    const limit = Math.min(this.expanded ? 7 : 3, Math.max(1, Math.floor((available - 60) / 29)))
    const start = Math.max(0, this.index - limit + 1)
    const panel = this.box
    panel.replaceChildren()
    if (description) panel.append(div('linuxMeaning', span('truncate', description)))
    const list = div('linuxChoices')
    for (const [i, item] of this.rows.slice(start, start + limit).entries()) {
      const index = start + i
      const b = btn(
        'Insert ' + item.text,
        null,
        () => this.accept(index),
        'linuxChoice' + (index === this.index ? ' picked' : ''),
      )
      b.tabIndex = -1
      b.append(
        el('code', 'truncate', span('', this.activePrefix), item.text.slice(this.activePrefix.length)),
        span('truncate', item.detail),
      )
      b.title = item.text + ' · ' + item.detail
      list.append(b)
    }
    if (list.childElementCount) panel.append(list)
    const foot = this.rows.length
      ? (this.expanded
          ? '↑ ↓ choose   ·   ' + (this.index + 1) + '/' + this.rows.length
          : 'Ctrl+Space more') + '   ·   → insert   ·   Esc hide'
      : 'Tab completes in the shell   ·   Esc hide'
    panel.append(div('linuxFoot truncate', foot))
    panel.hidden = false
    panel.style.maxHeight = available + 'px'
    panel.style.left = Math.max(3, Math.min(x, host.width - panel.offsetWidth - 4)) + 'px'
    panel.style.top =
      (below >= panel.offsetHeight || below >= above
        ? cursorTop + rowHeight + 3
        : Math.max(2, cursorTop - panel.offsetHeight - 3)) + 'px'
  }
  get currentChoice() {
    return this.box.hidden ? undefined : this.rows[this.index]?.text
  }
  insertChoice() {
    this.accept(this.index)
  }
  private accept(index: number) {
    const text = this.rows[index]?.text
    const prefix = this.prefix(),
      expected = this.activePrefix
    this.dismiss()
    if (
      prefix === undefined ||
      prefix !== expected ||
      !text ||
      !text.startsWith(prefix) ||
      text === prefix
    )
      return
    const rest = text.slice(prefix.length)
    if (!/^[A-Za-z0-9_.+,= %\-]+$/.test(rest)) return
    this.term.input(rest, true)
    this.term.focus()
  }
  manual() {
    if (this.mode === 'off') return
    const prefix = this.prefix()
    this.dismiss()
    if (prefix === undefined) return toast('Move to the end of a command at a shell prompt.')
    this.expanded = true
    this.show(prefix)
    if (this.box.hidden) toast('No matching hints. Tab uses completion from the shell.')
  }
  key(e: KeyboardEvent) {
    if (this.mode === 'off' || e.isComposing || e.altKey || e.metaKey || e.shiftKey) return false
    if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) {
      if (!e.repeat) this.manual()
      return true
    }
    if (e.ctrlKey || this.box.hidden) return false
    if (e.key === 'Escape') {
      this.dismiss()
      return true
    }
    if (!this.rows.length || this.prefix() !== this.activePrefix) return false
    if (e.key === 'ArrowRight') {
      if (!e.repeat) this.insertChoice()
      return true
    }
    if (this.expanded && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      this.index = (this.index + (e.key === 'ArrowUp' ? -1 : 1) + this.rows.length) % this.rows.length
      this.draw(choices(this.activePrefix).description)
      return true
    }
    return false
  }
  dispose() {
    this.dead = true
    this.server = []
    this.dismiss()
  }
}
