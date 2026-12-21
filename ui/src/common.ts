import { createElement, X, Check, CircleAlert, type IconNode } from 'lucide'
import { floatPanel, onTop, inToolWindow } from './panels'
import { invoke } from '@tauri-apps/api/core'
import { listen as listenTauri } from '@tauri-apps/api/event'
export type Transport = 'ssh' | 'terminal' | 'sftp' | 'serial' | 'tcp' | 'telnet' | 'vnc' | 'rdp' | 'local'
export type LinkOptions = {
  proxy?: string
  proxyAuth?: boolean
  timeout: number
  keepAlive: number
  missed: number
  compression: boolean
  family: string
  directory: string
  term: string
  lineEnd: string
  localEcho: boolean
  backspace: string
  baud: number
  bits: number
  parity: string
  stops: number
  flow: string
  shell: string
  desktop: string
  group: string
  favorite: boolean
  loginMode?: 'inherit' | 'auto' | 'ask' | 'review'
  palette: string
  localForwards: string
  remoteForwards: string
  dynamicForwards: string
  jump: string
  startCommand: string
}
export type Profile = {
  transport?: Transport
  options?: LinkOptions
  id: string
  name: string
  host: string
  port: number
  user: string
  auth: 'key' | 'password' | 'agent' | 'interactive'
  key: string
}
export const additions = {
  startup: 'restore',
  defaultMode: 'ssh',
  savedOpen: 'prompt',
  limitAgent: true,
  sidebarWidth: 260,
  startCollapsed: false,
  motion: true,
  artwork: 'mountains',
  defaultUser: '',
  sshPort: 22,
  timeout: 15,
  keepAlive: 30,
  missed: 3,
  family: 'auto',
  compression: false,
  defaultBaud: 115200,
  localShell: 'powershell',
  font: 'JetBrains Mono',
  lineHeight: 117,
  gpu: true,
  rightClick: 'smart',
  confirmPaste: false,
  linuxSuggestions: 'auto',
  bell: 'flash',
  fileSidebar: true,
  editorSize: 13,
  editorWrap: false,
  tabWidth: 4,
  indent: 'spaces',
  monitorEvery: 2,
  monitorLimit: 0,
  rateUnit: 'bytes',
  monitorHistory: 60,
  clipboardClearSeconds: 30,
  vaultLockMinutes: 15,
  sshClient: '',
}
export type Prefs = typeof additions & {
  fontSize: number
  scrollback: number
  cursor: 'bar' | 'block' | 'underline'
  blink: boolean
  hidden: boolean
  copy: boolean
  theme: string
  density: string
  ligatures: boolean
  favorites?: string[]
  scanUploads?: boolean
  scanDownloads?: boolean
  bookmarks?: { id: string; paths: string[] }[]
}
export type Pin = { algorithm: string; fingerprint: string; added: string }
export type Props = Record<string, unknown>
export function call<T = any>(op: string, payload: Props = {}): Promise<T> {
  return invoke<T>('dispatch', { message: { ...payload, op } }).catch((e) => {
    throw new Error(String(e))
  })
}
// Configured from saved preferences: clear copied text from the clipboard after this many seconds.
export let clipboardClearSeconds = 0
export function setClipboardClear(seconds: number) {
  clipboardClearSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 0
}
const writers = new Map<string, Promise<unknown>>()
export function post(op: string, payload: Props = {}) {
  if (op === 'input') {
    const id = String(payload.session)
    const task = (writers.get(id) || Promise.resolve()).then(() => call(op, payload)).catch(fail)
    writers.set(id, task)
    task.finally(() => {
      if (writers.get(id) === task) writers.delete(id)
    })
  } else
    call(op, payload).catch((e) => {
      if (op !== 'resize') fail(e)
    })
}
export function listen(handler: (e: any) => void) {
  return listenTauri('moon', (e) => handler(e.payload))
}
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  ...items: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  node.append(...items)
  return node
}
export const div = (cls = '', ...items: (Node | string)[]) => el('div', cls, ...items)
export const span = (cls = '', ...items: (Node | string)[]) => el('span', cls, ...items)
export const $ = (s: string) => document.querySelector<HTMLElement>(s)!
export function icon(name: IconNode, size = 17) {
  return createElement(name, { width: size, height: size, 'stroke-width': 1.8, 'aria-hidden': 'true' })
}
export type Action = () => unknown
export function run(fn: Action) {
  Promise.resolve().then(fn).catch(fail)
}
export function btn(title: string, pic: IconNode | null, fn: Action, cls = 'icon', label = '') {
  const b = el('button', cls)
  b.type = 'button'
  b.title = title
  b.ariaLabel = title
  if (pic) b.append(icon(pic))
  if (label) b.append(label)
  b.onclick = (e) => {
    e.stopPropagation()
    run(fn)
  }
  return b
}
export function field(type: string, placeholder: string, value = '') {
  const f = el('input')
  f.type = type
  f.placeholder = placeholder
  f.value = value
  f.autocomplete = 'off'
  f.spellcheck = false
  return f
}
export function check(label: string, initial: boolean) {
  const box = field('checkbox', '')
  box.checked = initial
  return { box, node: el('label', 'check', box, label) }
}
export function labeled(label: string, field: HTMLElement) {
  return el('label', 'field', span('label', label), field)
}
export function toast(message: string, error = false) {
  const node = div(
    'toast' + (error ? ' error' : ''),
    icon(error ? CircleAlert : Check),
    span('', message),
  )
  node.append(btn('Dismiss', X, () => node.remove()))
  const tray = $('#toasts')
  for (const notice of tray.querySelectorAll<HTMLElement>('.toast')) {
    if (notice.className === node.className && notice.querySelector('span')?.textContent === message)
      notice.remove()
  }
  tray.append(node)
  const successes = tray.querySelectorAll<HTMLElement>('.toast:not(.error)')
  for (let i = 0; i < successes.length - 2; i++) successes[i].remove()
  setTimeout(() => node.remove(), error ? 9000 : 3500)
}
export function fail(e: unknown) {
  toast(e instanceof Error ? e.message : String(e), true)
}
export function size(n: number) {
  if (n < 1024) return n + ' B'
  let p = 0
  while (n >= 1024 && p < 4) {
    n /= 1024
    p++
  }
  return n.toFixed(n < 10 ? 1 : 0) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][p]
}
export function panel(
  title: string,
  content: HTMLElement,
  yes: string,
  danger = false,
  opts: {
    cancel?: string
    question?: string
    validate?: () => boolean
    search?: boolean
    bindClose?: (close: () => void) => void
  } = {},
): Promise<boolean> {
  const d = el('section', 'drawer')
  const previous = document.activeElement
  d.tabIndex = -1
  d.setAttribute('role', 'region')
  d.ariaLabel = title
  return new Promise((resolve) => {
    let disposed = false
    const close = (choice: boolean) => {
      if (disposed) return
      disposed = true
      const focused = onTop(d)
      disposePanel()
      d.remove()
      document.removeEventListener('keydown', esc, true)
      if (focused && previous instanceof HTMLElement && previous.isConnected) previous.focus()
      resolve(choice)
    }
    opts.bindClose?.(() => close(false))
    const esc = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        onTop(d) &&
        (!d.dataset.dock || d.contains(document.activeElement)) &&
        !document.querySelector('.inlineConfirm:focus-within,.menu,.palette')
      ) {
        e.stopImmediatePropagation()
        close(false)
      }
    }
    document.addEventListener('keydown', esc, true)
    const ok = btn(
      yes,
      null,
      () => {
        if (!opts.validate || opts.validate()) close(true)
      },
      danger ? 'danger' : 'primary',
      yes,
    )
    const cancel = btn(
      opts.cancel || 'Cancel',
      null,
      () => close(false),
      'secondary',
      opts.cancel || 'Cancel',
    )
    const controls = div('dialogActions')
    if (opts.cancel !== '') controls.append(cancel)
    controls.append(ok)
    d.append(
      div(
        'dialogHead',
        el('h2', '', title),
        btn('Close', X, () => close(false)),
      ),
      content,
      controls,
    )
    document.body.append(d)
    const disposePanel = floatPanel(d, content)
    const first = d.querySelector<HTMLInputElement>('input:not([type=checkbox])')
    if (first && opts.search) first.focus()
    else if (first) {
      first.select()
      first.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          ok.click()
        }
      }
    } else (opts.cancel === '' ? ok : cancel).focus()
  })
}
export function confirmAction(title: string, text: string, yes: string, danger = false) {
  const root = document.querySelector('#pages:not([hidden]) .page.focused')
  const bar = div('inlineConfirm', div('grow', el('b', '', title), el('p', '', text)))
  return new Promise<boolean>((resolve) => {
    const close = (ok: boolean) => {
      bar.remove()
      document.removeEventListener('keydown', esc, true)
      resolve(ok)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && bar.matches(':focus-within')) {
        e.stopPropagation()
        close(false)
      }
    }
    const cancel = btn('Cancel', null, () => close(false), 'secondary', 'Cancel')
    bar.append(
      div(
        'row',
        cancel,
        btn(yes, null, () => close(true), danger ? 'danger' : 'primary', yes),
      ),
    )
    if (inToolWindow() || document.querySelector('.drawer:not([hidden])')) {
      bar.classList.add('floatingConfirm')
      document.body.append(bar)
    } else if (root && root.getClientRects().length) root.prepend(bar)
    else $('main header').after(bar)
    document.addEventListener('keydown', esc, true)
    cancel.focus()
  })
}
export async function promptName(title: string, initial = '', action = 'Create') {
  const name = field('text', 'Name', initial)
  name.required = true
  name.pattern = '[^/]+'
  const ok = await panel(title, div('dialogBody', labeled('Name', name)), action, false, {
    validate: () => name.reportValidity(),
  })
  return ok ? name.value : ''
}
export function menu(anchor: HTMLElement | MouseEvent, ...items: (HTMLButtonElement | HTMLHRElement)[]) {
  document.querySelector('.menu')?.remove()
  const m = div('menu', ...items)
  document.body.append(m)
  const { left, bottom } =
    anchor instanceof MouseEvent
      ? { left: anchor.clientX, bottom: anchor.clientY }
      : anchor.getBoundingClientRect()
  m.style.left = Math.max(4, Math.min(innerWidth - m.offsetWidth - 7, left)) + 'px'
  m.style.top = Math.max(4, Math.min(innerHeight - m.offsetHeight - 6, bottom)) + 'px'
  const c = new AbortController()
  const remove = () => {
    m.remove()
    c.abort()
  }
  m.addEventListener('click', remove, { capture: true })
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!m.contains(e.target as Node)) remove()
    },
    { signal: c.signal },
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') remove()
    },
    { signal: c.signal },
  )
  window.addEventListener('blur', remove, { signal: c.signal })
  m.querySelector('button')?.focus()
}
export function item(label: string, pic: IconNode, fn: Action, danger = false) {
  return btn(label, pic, fn, 'plain' + (danger ? ' red' : ''), label)
}
let pendingCopy: Promise<void> | undefined
let clipboardGeneration = 0
export async function readClipboard() {
  // A paste requested during copy must see that write's success or failure.
  // Never paste the previously copied text if this write failed.
  if (pendingCopy) await pendingCopy
  return call<string>('paste')
}
export function writeClipboard(text: string) {
  const send = () => call<void>('clipboard', { text })
  const request = pendingCopy ? pendingCopy.then(send, send) : send()
  pendingCopy = request
  const generation = ++clipboardGeneration
  if (clipboardClearSeconds > 0 && text)
    window.setTimeout(async () => {
      if (generation !== clipboardGeneration) return
      try {
        const current = await call<string>('paste')
        if (current === text && generation === clipboardGeneration)
          await call('clipboard', { text: '' })
      } catch {
        /* the clipboard changed or is busy */
      }
    }, clipboardClearSeconds * 1000)
  const done = () => {
    if (pendingCopy === request) pendingCopy = undefined
  }
  void request.then(done, done)
  return request
}
export async function copy(text: string, success?: string) {
  if (!text) return
  try {
    await writeClipboard(text)
    if (success) toast(success)
  } catch (e) {
    fail(e)
  }
}
export const pathJoin = (p: string, n: string) => p.replace(/\/$/, '') + '/' + n
export const basename = (p: string) => p.split('/').pop() || p
