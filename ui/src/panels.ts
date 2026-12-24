import {
  createElement,
  GripVertical,
  Maximize2,
  Minimize2,
  RotateCcw,
  Minus,
  PanelLeft,
  PanelRight,
  AppWindow,
  PanelsTopLeft,
  type IconNode,
} from 'lucide'
type Box = { left: number; top: number; width: number; height: number }
type Side = 'left' | 'right'
type Frame = { box?: Box; dock?: Side; width?: number; full?: boolean }
type Frames = Record<string, Frame>
export type SavedPanels = { frames: Frames; active?: string }
let currentDesk: string | undefined
export type PanelLayout = { id: string; frames: Frames; open: string[]; minimized: string[] }
type Entry = {
  node: HTMLElement
  id: string
  frame: Frame
  minW: number
  minH: number
  refresh: () => void
  chip: HTMLButtonElement
  lastFocus?: HTMLElement
  otherLayout?: boolean
}
type IO = {
  call: (op: string, args?: Record<string, unknown>) => Promise<unknown>
  fail: (e: unknown) => void
  side: () => void
}
let io: IO
const stack: Entry[] = []
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const svg = (pic: IconNode, size = 15) =>
  createElement(pic, { width: size, height: size, 'aria-hidden': 'true', 'stroke-width': 1.7 })
const top = () =>
  stack
    .slice()
    .reverse()
    .find((p) => !p.node.hidden && !p.node.classList.contains('awayPanel'))
export const onTop = (node: HTMLElement) => top()?.node === node
const root = () => document.getElementById('root')!
let frames: Frames = {}
let written = Promise.resolve()
let error: unknown
let movingWindow = false,
  returning = false,
  solo: Entry | 'session' | undefined
const known = [
  'zapxHub',
  'aiHub',
  'migrationHub',
  'loginHub',
  'settingsHub',
  'themeGallery',
  'avPanel',
  'jobs',
  'addressList',
  'picker',
  'linkSheet',
  'portablePicker',
  'workspaceHub',
  'migrationEdit',
]
const titles: Record<string, string> = {
  'Host keys': 'hostKeys',
  'Keyboard shortcuts': 'shortcuts',
  'Connection details': 'details',
  'Folder bookmarks': 'bookmarks',
  'File check report': 'report',
  Permissions: 'permissions',
  'New snippet': 'snippet',
  'Edit snippet': 'snippet',
  'Save session': 'saveSession',
  'Update session': 'saveSession',
  'SSH host key': 'fingerprint',
}
// Only stable tool identifiers and dimensions belong in the workspace database.
const ids = new Set([...known, ...Object.values(titles)])
function clean(source: Frames): Frames {
  const result: Frames = {}
  for (const [id, r] of Object.entries(source || {})) {
    if (!ids.has(id) || !r) continue
    const box = r.box
    const f: Frame = {}
    if (box && [box.left, box.top, box.width, box.height].every(Number.isFinite))
      f.box = { left: box.left, top: box.top, width: box.width, height: box.height }
    if (r.dock === 'left' || r.dock === 'right') f.dock = r.dock
    if (Number.isFinite(r.width)) f.width = r.width
    if (r.full) f.full = true
    result[id] = f
  }
  return result
}
function persist() {
  const panels = { frames: clean(frames), active: currentDesk }
  written = written
    .then(async () => {
      await io.call('panels', { panels })
      error = undefined
    })
    .catch((e) => {
      error = e
      io.fail(e)
    })
}
export async function flushPanels() {
  await written
  if (error) {
    persist()
    await written
  }
}
function commit(p: Entry) {
  if (!p.id) return
  frames[p.id] = structuredClone(p.frame)
  persist()
}
function put(p: Entry, box?: Box) {
  const node = p.node
  node.classList.toggle('customFrame', !!box)
  for (const k of ['left', 'top', 'width', 'height'] as const) {
    if (box) node.style.setProperty(k, Math.round(box[k]) + 'px', 'important')
    else node.style.removeProperty(k)
  }
}
export function layoutShelf() {
  const shelf = document.getElementById('shelf')!
  shelf.hidden = !shelf.childElementCount
  document.body.classList.toggle('hasShelf', !shelf.hidden)
  arrange()
}
const shelfHeight = () => (document.body.classList.contains('hasShelf') ? 40 : 0)
const fit = (p: Entry, r: Box) => {
  const w = innerWidth - 16,
    h = innerHeight - 16 - shelfHeight()
  const width = clamp(r.width, Math.min(w, p.minW), w),
    height = clamp(r.height, Math.min(h, p.minH), h)
  return {
    left: clamp(r.left, 8, innerWidth - 8 - width),
    top: clamp(r.top, 8, innerHeight - shelfHeight() - 8 - height),
    width,
    height,
  }
}
function arrange() {
  if (!io || !innerWidth || !innerHeight) return
  const y = shelfHeight()
  let left = 0,
    right = 0
  const docking = stack.filter((p) => !p.node.hidden && p.frame.dock && !p.frame.full)
  const fitBoth = docking.reduce((n, p) => n + p.minW, 0) + 315 <= innerWidth
  if (!solo && !movingWindow && !fitBoth && docking.length > 1) {
    for (const p of docking.slice(0, -1)) park(p)
    layoutShelf()
    return
  }
  for (const [i, p] of stack.entries()) {
    p.node.style.zIndex = String(50 + Math.min(i, 10))
    const f = p.frame
    const remote = solo === p
    p.node.classList.toggle('soloPanel', remote)
    const dock = f.dock && !f.full && !solo && !p.node.hidden
    p.node.dataset.dock = dock ? f.dock! : ''
    p.refresh()
    if (remote) {
      put(p, { left: 0, top: 0, width: innerWidth, height: innerHeight })
    } else if (f.full) put(p, { left: 8, top: 8, width: innerWidth - 16, height: innerHeight - 16 - y })
    else if (dock) {
      const other = fitBoth ? docking.find((a) => a !== p) : undefined
      const reserved = other ? left + right || other.minW : 0
      const w = Math.round(
        clamp(f.width ?? innerWidth * 0.37, Math.min(innerWidth, p.minW), innerWidth - reserved - 315),
      )
      if (fitBoth || p === docking.at(-1)) {
        if (f.dock === 'left') left = w
        else right = w
      }
      put(p, { left: f.dock === 'left' ? 0 : innerWidth - w, top: 0, width: w, height: innerHeight - y })
    } else put(p, f.box ? fit(p, f.box) : undefined)
  }
  const r = root()
  const available = innerWidth - left - right
  r.style.setProperty('--dock-left', left + 'px')
  r.style.setProperty('--dock-right', right + 'px')
  r.classList.toggle('docked', !!(left + right))
  r.classList.toggle('tight', available < 1030)
  r.classList.toggle('slim', available < 810)
  r.classList.toggle('narrow', available < 590)
  if (available >= 810) r.classList.remove('sidebarOpen')
}
function front(p: Entry) {
  if (stack.at(-1) === p) return
  const i = stack.indexOf(p)
  if (i >= 0) stack.splice(i, 1)
  stack.push(p)
  arrange()
}
function park(p: Entry) {
  if (p.node.hidden) return
  p.node.hidden = true
  document.getElementById('shelf')!.append(p.chip)
}
function occupy(p: Entry) {
  if (!p.frame.dock || p.frame.full) return
  for (const other of stack) {
    if (other === p || other.node.hidden || !other.frame.dock || other.frame.full) continue
    if (other.frame.dock === p.frame.dock || innerWidth < other.minW + p.minW + 315) park(other)
  }
}
function show(p: Entry) {
  p.otherLayout = false
  p.chip.remove()
  p.node.hidden = false
  occupy(p)
  front(p)
  layoutShelf()
  if (p.lastFocus?.isConnected) p.lastFocus.focus({ preventScroll: true })
  else p.node.focus({ preventScroll: true })
}
export function raisePanel(id: string) {
  const p = stack.find((p) => p.id === id)
  if (!p) return false
  if (solo && solo !== p)
    void returnWorkspace()
      .then(() => show(p))
      .catch(io.fail)
  else show(p)
  return true
}
export function selectDesk(id: string) {
  currentDesk = id
  persist()
}
export function snapshot(): PanelLayout {
  const tools = stack.filter((p) => p.id && !p.otherLayout && p.id !== 'workspaceHub')
  return {
    id: crypto.randomUUID(),
    frames: clean(frames),
    open: tools.map((p) => p.id),
    minimized: tools.filter((p) => p.node.hidden).map((p) => p.id),
  }
}
export function restorePanels(data: PanelLayout, open: Record<string, () => unknown>, startup = false) {
  if (!startup || !data.id || currentDesk !== data.id) {
    frames = clean(data.frames)
    selectDesk(data.id)
  }
  for (const p of stack) {
    if (!p.id || !Object.hasOwn(open, p.id)) continue
    p.frame = structuredClone(frames[p.id] || {})
    p.otherLayout = !data.open.includes(p.id)
    if (p.otherLayout) park(p)
  }
  for (const id of data.open) {
    if (!Object.hasOwn(open, id)) continue
    const present = stack.find((p) => p.id === id)
    if (!present) Promise.resolve(open[id]()).catch(io.fail)
    const p = present || stack.find((p) => p.id === id)
    if (p) {
      if (data.minimized.includes(id)) park(p)
      else show(p)
    }
  }
  layoutShelf()
}
export function setupPanels(saved: SavedPanels, actions: IO) {
  io = actions
  frames = clean(saved?.frames)
  currentDesk = saved?.active
  window.addEventListener('resize', arrange)
  document.getElementById('backWorkspace')!.onclick = () => void returnWorkspace().catch(io.fail)
  document.addEventListener(
    'pointerdown',
    (e) => {
      const r = root()
      if (!(e.target as HTMLElement).closest('aside,#toggle')) r.classList.remove('sidebarOpen')
    },
    true,
  )
  arrange()
}
export const inToolWindow = () => !!solo
let windowTask: Promise<void> | undefined
function mode(entry?: Entry | 'session') {
  solo = entry
  document.body.classList.toggle('toolOnly', !!solo)
  document.body.classList.toggle('onlySession', solo === 'session')
  document.body.classList.toggle('onlyPanel', !!solo && solo !== 'session')
  for (const p of stack) p.node.classList.toggle('awayPanel', !!solo && p !== solo)
  arrange()
}
export async function toolWindow(entry: Entry | null | undefined = top()) {
  if (movingWindow || solo) return
  movingWindow = true
  const box = entry?.node.getBoundingClientRect()
  const opts = {
    tool: entry?.id || (entry ? 'panel' : 'session'),
    width: box?.width ?? 1000,
    height: box?.height ?? 720,
  }
  mode(entry ?? 'session')
  try {
    windowTask = io.call('showTool', opts).then(() => {})
    await windowTask
  } catch (e) {
    mode()
    throw e
  } finally {
    movingWindow = false
  }
  if (returning) {
    returning = false
    await returnWorkspace()
  }
}
export async function returnWorkspace() {
  if (!solo) return
  if (movingWindow) {
    returning = true
    await windowTask
    return
  }
  movingWindow = true
  try {
    windowTask = io.call('showWorkspace').then(() => {})
    await windowTask
    mode()
    requestAnimationFrame(arrange)
    io.side()
  } finally {
    movingWindow = false
    returning = false
  }
}
export function floatPanel(node: HTMLElement, content: HTMLElement) {
  const head = node.querySelector<HTMLElement>('.dialogHead')!
  const title = head.querySelector('h2')!.textContent!
  const id = known.find((k) => content.classList.contains(k)) || titles[title] || ''
  const minW = content.matches('.migrationHub')
    ? 590
    : content.matches('.settingsHub')
      ? 550
      : content.matches('.aiHub,.avPanel,.themeGallery')
        ? 460
        : 360
  const minH = content.matches('.migrationHub,.settingsHub,.aiHub,.picker') ? 355 : 240
  const events = new AbortController(),
    signal = events.signal
  const chip = document.createElement('button')
  chip.title = chip.ariaLabel = 'Restore ' + title
  chip.className = 'restoreChip'
  chip.append(svg(PanelsTopLeft), title)
  const p: Entry = { node, id, frame: structuredClone(frames[id] || {}), minW, minH, chip, refresh }
  if (id) node.dataset.tool = id
  node.classList.add('floatPanel')
  content.classList.add('panelBody')
  head.prepend(svg(GripVertical, 16))
  head.title = 'Drag to move · Double-click to maximize or restore'
  chip.onclick = () => show(p)
  const tool = (name: string, pic: IconNode, action: () => unknown, extra = '') => {
    const b = document.createElement('button')
    b.type = 'button'
    b.title = b.ariaLabel = name
    b.className = 'icon panelTool ' + extra
    b.append(svg(pic))
    b.onclick = () => {
      Promise.resolve(action()).catch(io.fail)
    }
    head.insertBefore(b, head.lastElementChild)
    return b
  }
  function apply(frame: Frame) {
    p.frame = frame
    occupy(p)
    layoutShelf()
    commit(p)
  }
  function dock(side: Side) {
    const active = p.frame.dock === side && !p.frame.full
    apply({ ...p.frame, dock: active ? undefined : side, full: false })
  }
  function maximize() {
    if (solo === p) return
    apply({ ...p.frame, full: !p.frame.full })
  }
  function minimize() {
    park(p)
    layoutShelf()
    if (solo === p) void returnWorkspace().catch(io.fail)
  }
  let wasFull = false
  function refresh() {
    const full = !!p.frame.full
    node.classList.toggle('fullFrame', full)
    if (full !== wasFull) {
      wasFull = full
      zoom.title = zoom.ariaLabel = full ? 'Restore panel' : 'Maximize panel'
      zoom.replaceChildren(svg(full ? Minimize2 : Maximize2))
    }
    for (const [key, b] of [
      ['left', left],
      ['right', right],
    ] as const) {
      const selected = !full && p.frame.dock === key
      b.setAttribute('aria-pressed', String(selected))
      b.title = b.ariaLabel = selected ? 'Undock panel' : 'Dock ' + key
    }
  }
  const left = tool('Dock left', PanelLeft, () => dock('left'), 'frameOnly')
  const right = tool('Dock right', PanelRight, () => dock('right'), 'frameOnly')
  tool('Reset panel position and size', RotateCcw, () => apply({}), 'frameOnly')
  tool('Show only this panel', AppWindow, () => toolWindow(p), 'popTool').append('Pop out')
  const back = tool('Back to workspace', PanelsTopLeft, returnWorkspace, 'returnTool')
  back.append('Workspace')
  tool('Minimize panel', Minus, minimize, 'panelMinus')
  const zoom = tool('Maximize panel', Maximize2, maximize, 'frameOnly')
  head.addEventListener(
    'dblclick',
    (e) => {
      if (!(e.target as HTMLElement).closest('button')) maximize()
    },
    { signal },
  )
  let moving:
    { start: Box; x: number; y: number; pointer: number; edge: string; changed: boolean } | undefined
  function start(e: PointerEvent, edge: string) {
    if (
      p.frame.full ||
      moving ||
      solo === p ||
      e.button !== 0 ||
      (e.target as HTMLElement).closest('button,input,select,textarea,a')
    )
      return
    if (e.detail > 1 && !edge) return
    const handle = e.currentTarget as HTMLElement
    if (e.isTrusted && !handle.hasPointerCapture(e.pointerId)) handle.setPointerCapture(e.pointerId)
    e.preventDefault()
    const { left, top, width, height } = node.getBoundingClientRect()
    moving = {
      start: { left, top, width, height },
      x: e.clientX,
      y: e.clientY,
      pointer: e.pointerId,
      edge,
      changed: false,
    }
    node.classList.add('sizingPanel')
  }
  function move(e: PointerEvent) {
    if (!moving || moving.pointer !== e.pointerId) return
    const { start: s, x, y, edge } = moving
    const dx = e.clientX - x,
      dy = e.clientY - y
    if (!moving.changed && Math.abs(dx) + Math.abs(dy) < 3) return
    moving.changed = true
    if (edge && p.frame.dock) {
      const sign = p.frame.dock === 'left' ? 1 : -1
      p.frame.width = clamp(s.width + dx * sign, minW, innerWidth - 315)
      arrange()
      return
    }
    let left = s.left,
      top = s.top,
      right = left + s.width,
      bottom = top + s.height
    if (!edge) {
      if (p.frame.dock) {
        const width = p.frame.box?.width ?? s.width,
          height = p.frame.box?.height ?? Math.min(650, s.height)
        moving.start = { left: x - Math.min(x - s.left, width - 60), top: s.top, width, height }
        p.frame.dock = undefined
      }
      p.frame.box = fit(p, { ...moving.start, left: moving.start.left + dx, top: moving.start.top + dy })
    } else {
      if (edge.includes('w')) left = clamp(left + dx, 8, right - minW)
      if (edge.includes('e')) right = clamp(right + dx, left + minW, innerWidth - 8)
      if (edge.includes('n')) top = clamp(top + dy, 8, bottom - minH)
      if (edge.includes('s')) bottom = clamp(bottom + dy, top + minH, innerHeight - 8 - shelfHeight())
      p.frame.box = fit(p, { left, top, width: right - left, height: bottom - top })
    }
    arrange()
  }
  function end() {
    if (moving?.changed) commit(p)
    moving = undefined
    node.classList.remove('sizingPanel')
  }
  node.addEventListener('pointerdown', () => front(p), { capture: true, signal })
  node.addEventListener(
    'focusin',
    (e) => {
      if (!(e.target as HTMLElement).closest('.dialogHead')) p.lastFocus = e.target as HTMLElement
      front(p)
    },
    { signal },
  )
  head.addEventListener('pointerdown', (e) => start(e, ''), { signal })
  for (const edge of ['n', 's', 'e', 'w', 'ne', 'sw', 'nw', 'se']) {
    const handle = document.createElement('i')
    handle.className = 'panelGrip grip-' + edge
    handle.setAttribute('aria-hidden', 'true')
    handle.addEventListener('pointerdown', (e) => start(e, edge), { signal })
    node.append(handle)
  }
  node.addEventListener('pointermove', move, { signal })
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
    node.addEventListener(event, end, { signal })
  window.addEventListener('blur', end, { signal })
  if (!solo) occupy(p)
  front(p)
  layoutShelf()
  return () => {
    end()
    events.abort()
    chip.remove()
    const i = stack.indexOf(p)
    if (i >= 0) stack.splice(i, 1)
    content.classList.remove('panelBody')
    layoutShelf()
    if (solo === p) void returnWorkspace().catch(io.fail)
  }
}
