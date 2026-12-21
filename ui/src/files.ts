import { raisePanel } from './panels'
import { mountLocal } from './workspace'
import { openSafety, guarded, startGuard, failGuard } from './safety'
import { Bookmark, BookmarkPlus, ShieldCheck, History, Clock3 } from 'lucide'
import { readable } from './connections'
import type { Prefs } from './common'
let settings: () => Prefs, save: (p: Partial<Prefs>) => Promise<void>
export function configureBookmarks(read: () => Prefs, patch: typeof save) {
  settings = read
  save = patch
}
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  File,
  FileCode,
  FileImage,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  House,
  Link,
  LockKeyhole,
  Pencil,
  RefreshCw,
  Search,
  SquarePen,
  Trash2,
  X,
  Info,
  ChevronsUpDown,
  FileArchive,
} from 'lucide'
import {
  call,
  post,
  div,
  el,
  span,
  btn,
  icon,
  field,
  toast,
  panel,
  confirmAction,
  promptName,
  menu,
  item,
  size,
  pathJoin,
  copy,
  run,
  fail,
  $,
  type Props,
} from './common'

const fileOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
type Entry = {
  name: string
  type: 'dir' | 'file' | 'link' | 'special'
  size: number
  modified: number
  mode: string
  uid: number
  gid: number
}
type Job = {
  session: string
  id: string
  name: string
  upload: boolean
  done: number
  total: number
  state: string
  scan?: string
  error?: string
}
const activeJob = (j: Job) => j.state === 'Waiting' || j.state === 'Transferring'
const jobs: Job[] = []
const queuePanel = div('jobs')
export function openTransfers() {
  if (raisePanel('jobs')) return
  drawJobs()
  return panel('File transfers', queuePanel, 'Done', false, { cancel: '' })
}
export const transferButton = btn('Transfers', ArrowUpDown, openTransfers, 'tool', 'Transfers')
export const busyJobs = (session?: string) =>
  jobs.filter((j) => (!session || session === j.session) && activeJob(j)).length
import { activity } from './activity'
export function report(e: any) {
  const j = jobs.find((j) => j.id === e.job)
  if (!j) return
  if (e.kind === 'avStage') {
    if (!activeJob(j)) return
    j.scan = e.message
    drawJobs()
    return
  }
  // Native progress events may arrive after the command has settled.
  if (e.done < j.done) return
  const meter = activity(j.session)
  if (meter) meter.transfer[j.upload ? 'tx' : 'rx'] += e.done - j.done
  Object.assign(j, { done: e.done, total: e.total, name: e.name })
  if (activeJob(j)) {
    j.scan = ''
    j.state = 'Transferring'
  }
  drawJobs()
}
function drawJobs() {
  const pending = busyJobs()
  transferButton.classList.toggle('active', !!pending)
  transferButton.querySelector('.badge')?.remove()
  if (pending) transferButton.append(span('badge', String(pending)))
  queuePanel.replaceChildren()
  if (!jobs.length)
    queuePanel.append(
      div(
        'empty',
        icon(ArrowUpDown, 26),
        el('b', '', 'No transfers yet'),
        span('muted', 'Uploads and downloads appear here.'),
      ),
    )
  if (jobs.length > pending)
    queuePanel.append(
      btn('Clear finished transfers from this list', X, () => {
        for (let i = jobs.length - 1; i >= 0; i--)
          if (!activeJob(jobs[i])) jobs.splice(i, 1)
        drawJobs()
      }, 'plain', 'Clear finished'),
    )
  for (const j of jobs) {
    const p = el('progress')
    p.ariaLabel = (j.upload ? 'Upload ' : 'Download ') + j.name
    p.max = j.total || 1
    if (j.total || !activeJob(j)) p.value = j.state === 'Complete' ? p.max : j.done
    const detail = j.total ? ' · ' + size(j.done) + ' / ' + size(j.total) : ''
    const status = div('muted', (j.scan || j.state) + detail)
    if (j.error) {
      const error = div('red', j.error)
      error.style.overflowWrap = 'anywhere'
      status.append(error)
    }
    const row = div(
      'job',
      icon(j.upload ? ArrowUpFromLine : ArrowDownToLine),
      div(
        'grow',
        div('truncate', j.name),
        p,
        status,
      ),
    )
    if (activeJob(j))
      row.append(btn('Cancel transfer', X, () => post('cancelTransfer', { job: j.id })))
    queuePanel.append(row)
  }
}
export async function transfer(session: string, upload: boolean, path: string, local: string) {
  const j: Job = {
    session,
    id: crypto.randomUUID(),
    name: upload ? local.split(/[\\/]/).pop()! : path.split('/').pop()!,
    upload,
    done: 0,
    total: 0,
    state: 'Waiting',
  }
  jobs.unshift(j)
  drawJobs()
  try {
    const scan = guarded(upload)
    if (scan) startGuard(j.id, local, upload)
    const result = await call(upload ? 'upload' : 'download', {
      session,
      path,
      job: j.id,
      local,
      scan,
    })
    if (!result) {
      jobs.splice(jobs.indexOf(j), 1)
      return false
    }
    j.state = 'Complete'
    toast((upload ? 'Uploaded ' : 'Downloaded ') + j.name)
    return true
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    failGuard(j.id, message)
    j.state = message === 'Canceled.' ? 'Canceled' : 'Failed'
    if (j.state === 'Failed') j.error = message
    throw e
  } finally {
    j.scan = ''
    drawJobs()
  }
}

function symbolic(mode: string) {
  let text = ''
  for (let i = 1; i <= 3; i++) {
    const d = Number(mode[i])
    const special = Number(mode[0]) & (8 >> i)
    const execute = i === 3 ? 't' : 's'
    text += (d & 4 ? 'r' : '-') + (d & 2 ? 'w' : '-')
    text += special ? (d & 1 ? execute : execute.toUpperCase()) : d & 1 ? 'x' : '-'
  }
  return text
}
function fileIcon(e: Entry) {
  const ext = e.name.lastIndexOf('.') > 0 ? e.name.split('.').pop()!.toLowerCase() : ''
  if (e.type === 'dir') return span('folder', icon(Folder))
  if (e.type === 'link') return span('violet', icon(Link))
  if (/^(png|jpg|jpeg|gif|webp|ico|svg)$/.test(ext)) return span('violet', icon(FileImage))
  if (/^(zip|gz|tar|xz|rar|bz2)$/.test(ext)) return span('amber', icon(FileArchive))
  if (/^(js|ts|py|json|xml|yml|yaml|sh|html|css|rs|cpp|go|php)$/.test(ext))
    return span('mint', icon(FileCode))
  return span('soft', icon(ext ? FileText : File))
}
export class Files {
  readonly node = div('files')
  private localFolder = ''
  private local = mountLocal({
    folder: (p) => (this.localFolder = p),
    choose: (p) => run(() => this.upload(p)),
    inspect: (path, folder) => run(() => openSafety({ path, folder })),
  })
  readonly pc = this.local.node
  private disposed = false
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    this.local.destroy()
  }
  async download(path: string) {
    if (!this.localFolder) throw new Error('Select a local folder first.')
    const name = path.split('/').pop()!
    if (
      name.includes('\\') ||
      name.includes(':') ||
      /[<>"|?*]/.test(name) ||
      /[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *($|\.)/i.test(name)
    )
      throw new Error('Unsafe Windows filename. Rename it before downloading.')
    const local = this.localFolder.replace(/\\$/, '') + '\\' + name
    if (
      (await confirmAction(
        'Download file?',
        path +
          '\n→  ' +
          local +
          (guarded(false) ? '\n\nClamAV will scan the temporary file before saving.' : ''),
        'Download',
      )) &&
      (await transfer(this.id, false, path, local))
    )
      this.local.draw()
  }
  async upload(local: string) {
    if (!this.folder) throw new Error('Open a remote folder first.')
    const folder = this.folder
    if (
      (await confirmAction(
        'Upload file?',
        local +
          '\n→  ' +
          folder +
          '\n\nUploaded files are private by default. An existing file will not be replaced.' +
          (guarded(true) ? '\nClamAV will scan the source before uploading.' : ''),
        'Upload',
      )) &&
      (await transfer(this.id, true, folder, local))
    )
      await this.refreshFolder(folder)
  }
  private path = field('text', 'Remote folder')
  private typeFilter = el('select', 'entryType')
  private filter = field('search', 'Filter files')
  private list = div('entries')
  private summary = div('summary')
  private entries: Entry[] = []
  private folder = ''
  private recent: string[] = []
  private history: string[] = []
  private cursor = -1
  private back = btn('Back (Alt+Left)', ArrowLeft, () => this.navigate(-1))
  private forward = btn('Forward (Alt+Right)', ArrowRight, () => this.navigate(1))
  private copyFolder = btn('Copy remote folder path', Copy, () => this.copyPath())
  copyPath() {
    return copy(this.folder, 'Folder path copied')
  }
  private syncNavigation() {
    this.back.disabled = this.loading || this.cursor <= 0
    this.forward.disabled = this.loading || this.cursor + 1 >= this.history.length
    this.copyFolder.disabled = this.loading || !this.folder
  }
  navigate(step: -1 | 1) {
    const next = this.cursor + step
    if (!this.loading && this.history[next]) return this.load(this.history[next], undefined, next)
  }
  private by: 'name' | 'size' | 'modified' = 'name'
  private sort: HTMLButtonElement = btn('Sort files', ChevronsUpDown, () => {
    const choice = (by: Files['by'], label: string, pic: typeof FileText) =>
      item(
        this.by === by ? label + (this.reverse ? ' ↓' : ' ↑') : label,
        this.by === by ? Check : pic,
        () => {
          this.reverse = by === this.by ? !this.reverse : by !== 'name'
          this.by = by
          this.list.scrollTop = 0
          this.render()
        },
      )
    menu(this.sort, choice('name', 'Name', FileText), choice('size', 'Size', File),
      choice('modified', 'Modified', History))
  })
  private bookmarksButton = btn('Folder bookmarks and history', Bookmark, () => this.places())
  async places() {
    const p = activity(this.id)?.profile
    if (!p) return
    const id = JSON.stringify([p.host, p.port, p.user])
    const groups = () => settings().bookmarks || []
    const bookmarks = () => groups().find((v) => v.id === id)?.paths || []
    const root = div('dialogBody places')
    const set = async (next: string[]) => {
      await save({
        bookmarks: [
          ...groups().filter((v) => v.id !== id),
          ...(next.length ? [{ id, paths: next }] : []),
        ],
      })
      draw()
    }
    const path = this.folder
    const close = () =>
      root
        .closest('.drawer')
        ?.querySelector<HTMLButtonElement>('.dialogHead button[title=Close]')
        ?.click()
    const line = (v: string, pinned: boolean) => {
      const go = btn(
        v,
        pinned ? Bookmark : Clock3,
        () => {
          close()
          return this.load(v)
        },
        'plain grow',
      )
      go.append(span('truncate', v))
      const row = div('row', go)
      if (pinned)
        row.append(btn('Remove bookmark', X, () => set(bookmarks().filter((p) => p !== v))))
      return row
    }
    const draw = () => {
      const saved = bookmarks()
      root.replaceChildren(span('muted', readable(p)))
      if (path && !saved.includes(path))
        root.append(
          btn(
            'Bookmark this folder',
            BookmarkPlus,
            () => set([path, ...bookmarks()]),
            'secondary',
            'Bookmark this folder',
          ),
        )
      root.append(
        el('strong', '', 'Bookmarks'),
        ...(saved.length
          ? saved.map((v) => line(v, true))
          : [span('muted', 'No saved folders for this account.')]),
        el('strong', '', 'Recent folders'),
        ...this.recent.filter((v) => !saved.includes(v)).map((v) => line(v, false)),
      )
    }
    draw()
    await panel('Folder bookmarks', root, 'Done', false, { cancel: '' })
  }
  private hidden: boolean
  private reverse = false
  private loading = false
  private selected?: Entry
  private generation = 0
  private showHidden = btn('Show hidden files', EyeOff, () => {
    this.hidden = !this.hidden
    this.render()
  })
  private more = btn('More actions', Ellipsis, () => this.actions(this.selected!, this.more))
  private count = span('muted')
  constructor(
    private id: string,
    private home: string,
    hidden: boolean,
    private open: (p: string, edit: boolean) => Promise<void>,
    private inUse: (path: string) => boolean,
    private showLocal: () => void,
  ) {
    this.hidden = hidden
    this.syncNavigation()
    this.node.addEventListener('keydown', (event) => {
      if (event.isComposing || event.shiftKey || event.metaKey) return
      if (event.altKey && !event.ctrlKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault()
        run(() => this.navigate(event.key === 'ArrowLeft' ? -1 : 1))
      } else if (event.ctrlKey && !event.altKey && ['l', 'f'].includes(event.key.toLowerCase())) {
        event.preventDefault()
        const target = event.key.toLowerCase() === 'l' ? this.path : this.filter
        target.focus()
        target.select()
      }
    })
    this.path.title = 'Remote folder (Ctrl+L)'
    this.filter.title = 'Filter files (Ctrl+F)'
    this.path.spellcheck = false
    this.path.onkeydown = (e) => {
      if (e.key === 'Enter') {
        const path = this.path.value
        run(() => this.withAccess(path, this.entries.find(e => this.full(e) === path), () => this.load(path)))
      }
      if (e.key === 'Escape') this.path.value = this.folder
    }
    this.typeFilter.ariaLabel = 'Filter by entry type'
    this.typeFilter.title = 'All includes every file type. Use the eye to include hidden names.'
    for (const [value, label] of Object.entries({
      '': 'All',
      dir: 'Folders',
      file: 'Files',
      link: 'Links',
      special: 'Special',
    }))
      this.typeFilter.add(new Option(label, value))
    const filterChanged = () => {
      this.list.scrollTop = 0
      this.render()
    }
    this.filter.oninput = filterChanged
    this.typeFilter.onchange = filterChanged
    this.filter.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.clearFilters()
      }
    }
    this.path.onblur = () => (this.path.value = this.folder)
    const head = div(
      'fileTools',
      btn('Home directory', House, () => this.load(home)),
      btn('Parent directory', ArrowUp, () => this.load(pathJoin(this.folder, '..'))),
      btn('Refresh files (F5)', RefreshCw, () => this.load()),
      this.bookmarksButton,
      span('spacer'),
      btn('New file', FilePlus2, () => this.create(false)),
      btn('New folder', FolderPlus, () => this.create(true)),
      btn('Choose local file', ArrowUpFromLine, () => this.showLocal()),
    )
    const controls = div(
      'fileFilter',
      div('inputIcon', icon(Search, 15), this.filter),
      this.typeFilter,
      this.showHidden,
      this.sort,
    )
    this.node.append(
      head,
      div('folderNavigation', this.back, this.forward, div('path', this.path), this.copyFolder),
      controls,
      this.list,
      this.summary,
    )
    this.path.ariaLabel = 'Remote folder'
    this.filter.ariaLabel = 'Filter files'
  }
  private op<T = any>(op: string, path: string, extra: Props = {}) {
    return call<T>(op, { session: this.id, path, ...extra })
  }
  private async create(folder: boolean) {
    const parent = this.folder
    if (!parent || this.loading) throw new Error('Open a remote folder first.')
    const name = await promptName(folder ? 'New folder' : 'New text file')
    if (!name) return
    const path = await this.op(folder ? 'mkdir' : 'create', parent, { name })
    await this.refreshFolder(parent)
    if (!folder) await this.open(path, true)
  }
  private refreshFolder(folder: string) {
    // A completed operation must not supersede a newer navigation request.
    if (!this.loading && this.folder === folder) return this.load()
  }
  private clearFilters() {
    this.filter.value = this.typeFilter.value = ''
    this.list.scrollTop = 0
    this.render()
    this.filter.focus()
  }
  viewState() {
    return {
      history: this.history.slice(),
      cursor: this.cursor,
      folder: this.folder,
      filter: this.filter.value,
      type: this.typeFilter.value,
      by: this.by,
      reverse: this.reverse,
      hidden: this.hidden,
    }
  }
  setHidden(hidden: boolean) {
    this.hidden = hidden
    this.render()
  }
  async load(
    path = this.folder || this.home,
    restore?: ReturnType<Files['viewState']>,
    historyIndex?: number,
  ) {
    if (this.disposed) return
    const generation = ++this.generation
    this.loading = true
    this.syncNavigation()
    this.node.classList.add('loading')
    try {
      const result = await this.op<{ path: string; entries: Entry[] }>('list', path)
      if (generation !== this.generation) return
      if (result.path !== this.folder) {
        this.selected = undefined
        this.filter.value = this.typeFilter.value = ''
        this.list.scrollTop = 0
      }
      // Only restore the view on the same directory and the original request.
      if (restore && result.path === restore.folder) {
        this.filter.value = restore.filter
        this.typeFilter.value = restore.type
        this.by = restore.by
        this.reverse = restore.reverse
        this.hidden = restore.hidden
        this.history = restore.history
        this.cursor = restore.cursor
      } else if (historyIndex !== undefined) {
        this.cursor = historyIndex
        this.history[this.cursor] = result.path
      } else if (result.path !== this.folder) {
        this.history.splice(this.cursor + 1)
        this.history.push(result.path)
        if (this.history.length > 50) this.history.shift()
        this.cursor = this.history.length - 1
      }
      this.folder = result.path
      this.recent = [this.folder, ...this.recent.filter((x) => x !== this.folder)].slice(0, 12)
      this.path.value = this.folder
      this.path.title = this.folder + ' (Ctrl+L)'
      this.entries = result.entries
      this.selected = this.entries.find((e) => e.name === this.selected?.name)
      this.render()
    } catch (e) {
      if (generation !== this.generation) return
      this.path.value = this.folder
      if (!this.folder)
        this.list.replaceChildren(
          div(
            'empty',
            span('red', 'Could not read this folder.'),
            btn('Retry', RefreshCw, () => this.load(), 'secondary', 'Retry'),
          ),
        )
      throw e
    } finally {
      if (generation === this.generation) {
        this.loading = false
        this.syncNavigation()
        this.node.classList.remove('loading')
      }
    }
  }
  private render() {
    const match = this.filter.value.toLowerCase()
    this.showHidden.classList.toggle('active', this.hidden)
    this.showHidden.replaceChildren(icon(this.hidden ? Eye : EyeOff))
    this.showHidden.title = this.hidden ? 'Hide hidden files' : 'Show hidden files'
    this.showHidden.ariaLabel = this.showHidden.title
    this.showHidden.setAttribute('aria-pressed', String(this.hidden))
    this.sort.title = 'Sort files by ' + this.by + (this.reverse ? ' ↓' : ' ↑')
    this.sort.ariaLabel = this.sort.title
    if (!this.folder) return
    const type = this.typeFilter.value
    this.typeFilter.classList.toggle('filtered', !!type)
    const sorted = this.entries
      .filter(
        (e) =>
          (!type || e.type === type) &&
          (this.hidden || !e.name.startsWith('.')) &&
          e.name.toLowerCase().includes(match),
      )
      .sort(
        (a, b) =>
          Number(b.type === 'dir') - Number(a.type === 'dir') ||
          (this.reverse ? -1 : 1) *
            ((this.by === 'name' ? 0 : a[this.by] - b[this.by]) ||
              fileOrder.compare(a.name, b.name)),
      )
    if (this.selected && !sorted.includes(this.selected)) this.selected = undefined
    const bytes = sorted.reduce((sum, e) => sum + (e.type === 'file' ? e.size : 0), 0)
    const total = this.entries.length
    this.count.textContent = (sorted.length === total
      ? total + (total === 1 ? ' item' : ' items')
      : sorted.length + ' of ' + total) + ' · ' + size(bytes)
    this.count.title = 'Total size of visible regular files'
    const previousScroll = this.list.scrollTop
    this.list.replaceChildren()
    if (!sorted.length) {
      const filtered = match || type
      const empty = div(
        'empty',
        icon(filtered ? Search : FolderOpen, 26),
        el('b', '', filtered ? 'No matches' : total ? 'All items are hidden' : 'Empty folder'),
      )
      if (filtered)
        empty.append(btn('Clear filters', X, () => this.clearFilters(), 'secondary', 'Clear filters'))
      else if (total)
        empty.append(btn('Show hidden files', Eye, () => this.setHidden(true), 'secondary', 'Show hidden files'))
      else
        empty.append(btn('Choose a local file to upload', ArrowUpFromLine, () => this.showLocal(), 'secondary', 'Choose local file'))
      this.list.append(empty)
    }
    let offset = 0
    const batch = () => {
      this.list.append(...sorted.slice(offset, offset + 300).map((entry) => this.row(entry)))
      offset += 300
    }
    this.list.onscroll = () => {
      if (
        this.list.scrollTop + this.list.clientHeight + 220 >= this.list.scrollHeight &&
        offset < sorted.length
      )
        batch()
    }
    batch()
    while (
      offset < sorted.length &&
      this.list.clientHeight &&
      this.list.scrollHeight < previousScroll + this.list.clientHeight
    )
      batch()
    this.list.scrollTop = previousScroll
    this.describe()
  }
  private row(e: Entry) {
    const node = div(
      'entry' + (this.selected === e ? ' selected' : ''),
      fileIcon(e),
      span('truncate', e.name),
      span('bytes', e.type === 'file' ? size(e.size) : ''),
    )
    node.tabIndex = 0
    const select = () => {
      this.selected = e
      this.list.querySelector('.selected')?.classList.remove('selected')
      node.classList.add('selected')
      this.describe()
    }
    const more = btn('Actions for ' + e.name, Ellipsis, () => {
      select()
      this.actions(e, more)
    })
    node.append(more)
    const launch = () => {
      if (!this.loading) run(() => this.launch(e, false))
    }
    node.title =
      e.name +
      '\n' +
      symbolic(e.mode) +
      '  ' +
      e.mode +
      '\n' +
      new Date(e.modified).toLocaleString()
    node.onclick = select
    node.ondblclick = (event) => {
      if (!more.contains(event.target as Node)) launch()
    }
    node.onkeydown = (event) => {
      if (event.target !== node) return
      if (event.key === 'Enter') {
        select()
        launch()
      }
      if (event.key === 'F2') run(() => this.rename(e))
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const n = event.key === 'ArrowDown' ? node.nextElementSibling : node.previousElementSibling
        if (n instanceof HTMLElement) {
          n.focus()
          n.click()
        }
      }
    }
    node.oncontextmenu = (event) => {
      event.preventDefault()
      select()
      this.actions(e, event)
    }
    return node
  }
  private describe() {
    const e = this.selected
    if (!e) {
      this.summary.replaceChildren(this.count, span('muted', 'SFTP'))
      return
    }
    this.summary.replaceChildren(
      div('grow', div('truncate', e.name), span('mono muted', e.mode + '  ' + symbolic(e.mode))),
    )
    if (e.type === 'file')
      this.summary.append(
        btn('Edit file', Pencil, () => this.launch(e, true)),
        btn('Download', ArrowDownToLine, () => this.download(this.full(e))),
      )
    if (['file', 'dir'].includes(e.type))
      this.summary.append(btn('Permissions', LockKeyhole, () => this.permissions(e)))
    this.summary.append(this.more)
  }
  private full(e: Entry) {
    return pathJoin(this.folder, e.name)
  }
  private async launch(e: Entry, edit: boolean) {
    const path = this.full(e)
    if (e.type === 'dir' || e.type === 'link')
      return this.withAccess(path, e, () => this.load(path))
    if (e.type !== 'file') throw new Error('Only regular files can be viewed.')
    await this.withAccess(path, e, () => this.open(path, edit))
  }
  private denied(error: unknown) {
    return /permission denied|access denied|operation not permitted|permissiondenied/i.test(String(error))
  }
  private async withAccess(path: string, entry: Entry | undefined, open: () => Promise<void>) {
    const parent = this.folder
    let changed = false
    while (!this.disposed && this.folder === parent) {
      try {
        await open()
        return
      } catch (error) {
        if (!this.denied(error)) throw error
        if (this.disposed || this.folder !== parent) return
      }
      const generation = this.generation
      const current = () => !this.disposed && this.generation === generation && this.folder === parent
      const folder = entry?.type !== 'file'
      const bits = entry ? parseInt(entry.mode, 8) : 0
      const next = (bits | (folder ? 0o500 : 0o400)).toString(8).padStart(4, '0')
      const canChange = !changed && entry && ['file', 'dir'].includes(entry.type) &&
        /^[0-7]{4}$/.test(entry.mode) && next !== entry.mode
      const body = this.accessDetails(path, entry, folder ? 'list and enter this folder' : 'read this file')
      if (canChange && entry) {
        body.append(
          el('p', '', folder ? 'Add read and enter permissions for the folder owner?' : 'Add read permission for the file owner?'),
          el('code', 'block', entry.mode + ' → ' + next + '   ' + symbolic(next)),
          el('p', 'muted', 'Only the owner bits on this item change. Group, others and contents stay unchanged. The server must authorize the change.'),
        )
      } else {
        body.append(el('p', 'muted', 'Ask the owner to check this path and its parent folders, then retry.'))
      }
      const approved = await panel('Access denied', body, canChange ? 'Apply and retry' : 'Retry')
      if (!approved || !current()) return
      if (canChange && entry) {
        if (!(await this.applyMode(path, entry, next)) || !current()) return
        changed = true
        await this.refreshFolder(parent)
        if (this.disposed || this.folder !== parent || this.loading) return
        entry = this.entries.find(e => this.full(e) === path)
        if (!entry) return
      }
    }
  }
  private accessDetails(path: string, entry: Entry | undefined, request: string) {
    const profile = activity(this.id)?.profile
    const account = profile ? readable(profile) : 'the current SFTP account'
    const body = div('dialogBody',
      el('strong', '', account),
      el('code', 'block', path),
      el('p', '', 'The server denied access. Showing hidden files only changes what appears in the list.'),
    )
    if (entry) body.append(span('muted', 'Owner ' + (entry.uid ?? 'unknown') +
      '   ·   Group ' + (entry.gid ?? 'unknown') + '   ·   Mode ' + entry.mode))
    body.append(btn('Copy access request', Copy, () => copy(
      'Please review access for ' + account + ' to ' + request + ': ' + path +
      '. Please check the parent folders as well.', 'Access request copied'),
      'secondary', 'Copy access request'))
    return body
  }
  private async applyMode(path: string, entry: Entry, next: string) {
    if (this.disposed) return false
    try {
      await this.op('chmod', path, { previous: entry.mode, mode: next, type: entry.type, uid: entry.uid, gid: entry.gid })
      toast('Permissions updated')
      return true
    } catch (error) {
      if (!this.denied(error)) throw error
      if (!this.disposed) await panel('Permission change refused',
        this.accessDetails(path, entry, 'review permissions on this item'), 'Done', false, { cancel: '' })
      return false
    }
  }
  private actions(e: Entry, anchor: HTMLElement | MouseEvent) {
    const path = this.full(e)
    const items: (HTMLButtonElement | HTMLHRElement)[] = []
    if (e.type === 'file')
      items.push(
        item('View', Eye, () => this.launch(e, false)),
        item('Edit', SquarePen, () => this.launch(e, true)),
        item('Download', ArrowDownToLine, () => this.download(path)),
        item('Scan or checksum', ShieldCheck, () => {
          const a = activity(this.id)
          return openSafety({ path, session: this.id, host: a ? readable(a.profile) : 'SFTP' })
        }),
      )
    else if (e.type !== 'special')
      items.push(item('Open directory', FolderOpen, () => this.launch(e, false)))
    items.push(
      item('Copy path', Copy, () => {
        copy(path, 'Path copied')
      }),
      item('Properties', Info, () => this.properties(e)),
    )
    if (['file', 'dir'].includes(e.type))
      items.push(
        el('hr'),
        item('Permissions', LockKeyhole, () => this.permissions(e)),
        item('Rename', Pencil, () => this.rename(e)),
        item('Delete', Trash2, () => this.remove(e), true),
      )
    menu(anchor, ...items)
  }
  private properties(e: Entry) {
    return panel(
      'Properties',
      div(
        'dialogBody',
        el('code', 'block', this.full(e)),
        div(
          'meta',
          'Type',
          el('b', '', e.type),
          'Size',
          el('b', '', size(e.size)),
          'Owner UID',
          el('b', '', String(e.uid)),
          'Group GID',
          el('b', '', String(e.gid)),
          'Permissions',
          el('code', '', e.mode + '  ' + symbolic(e.mode)),
          'Modified',
          el('b', '', new Date(e.modified).toLocaleString()),
        ),
      ),
      'Done',
      false,
      { cancel: '' },
    )
  }
  private async rename(e: Entry) {
    const parent = this.folder
    const path = this.full(e)
    if (this.inUse(path))
      throw new Error('Close the open file tabs under this path before renaming it.')
    const name = await promptName('Rename', e.name, 'Rename')
    if (!name || name === e.name) return
    await this.op('rename', path, { name })
    await this.refreshFolder(parent)
  }
  private async remove(e: Entry) {
    const parent = this.folder
    const path = this.full(e)
    if (this.inUse(path))
      throw new Error('Close the open file tabs under this path before deleting it.')
    if (
      !(await confirmAction(
        e.type === 'dir' ? 'Delete empty folder?' : 'Delete remote file?',
        path + '\n\nThis permanently removes the item from the server. It cannot be undone.',
        'Delete',
        true,
      ))
    )
      return
    await this.op('delete', path)
    await this.refreshFolder(parent)
  }
  private async permissions(e: Entry) {
    const parent = this.folder
    const path = this.full(e)
    const grid = div('perm', span('', ''), span('', 'Read'), span('', 'Write'), span('', 'Execute'))
    const boxes: HTMLInputElement[] = []
    const mode = field('text', '644', e.mode.slice(-3))
    mode.maxLength = 3
    mode.pattern = '[0-7]{3}'
    mode.required = true
    const summary = el('code', '')
    function sync() {
      const valid = /^[0-7]{3}$/.test(mode.value)
      const bits = parseInt(mode.value, 8)
      boxes.forEach((box, i) => (box.checked = valid && !!(bits & (256 >> i))))
      summary.textContent = valid ? symbolic(e.mode[0] + mode.value) : 'Use digits 0–7'
    }
    for (const label of ['Owner', 'Group', 'Others']) {
      grid.append(el('b', '', label))
      for (const which of ['read', 'write', 'execute']) {
        const box = field('checkbox', '')
        box.ariaLabel = label + ' ' + which
        boxes.push(box)
        box.onchange = () => {
          mode.value = boxes
            .reduce((sum, b) => sum * 2 + Number(b.checked), 0)
            .toString(8)
            .padStart(3, '0')
          sync()
        }
        grid.append(box)
      }
    }
    mode.oninput = sync
    sync()
    const content = div(
      'dialogBody',
      el('code', 'block', path),
      span('muted', 'Owner ' + e.uid + '   ·   Group ' + e.gid + '   ·   Current mode ' + e.mode),
      grid,
      div('mode', 'Octal', mode, summary),
      el('p', 'muted', 'Changes apply only to this item. Special bits stay unchanged.'),
    )
    if (
      !(await panel('Permissions', content, 'Review changes', false, {
        validate: () => mode.reportValidity(),
      }))
    )
      return
    const next = e.mode[0] + mode.value
    if (next === e.mode) return
    if (
      !(await confirmAction(
        'Apply permissions?',
        path +
          '\n\n' +
          e.mode +
          '  →  ' +
          next +
          '\n\nThis can change who has access, including your own account.',
        'Apply permissions',
        true,
      ))
    )
      return
    if (await this.applyMode(path, e, next)) await this.refreshFolder(parent)
  }
}
