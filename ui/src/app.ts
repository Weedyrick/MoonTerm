import {
  ConnectionFields,
  kind,
  fileMode,
  secure,
  readable,
  transports,
  nameSession,
  baudInput,
} from './connections'
import { Activity, onActivity, pct, speed, graphSettings, signal, age } from './activity'
import { virtualMachines } from './vm'
import { assistant, aiProgress } from './assistant'
import { Cloud, Sparkles, Minus, AppWindow, PanelsTopLeft as WorkspaceIcon } from 'lucide'
import {
  setupPanels,
  flushPanels,
  layoutShelf,
  raisePanel,
  toolWindow,
  returnWorkspace,
  inToolWindow,
  snapshot,
  restorePanels,
  type SavedPanels,
  selectDesk,
  type PanelLayout,
} from './panels'
import { migrateProfiles, migrationProgress, editLogins } from './migration'
import { preferences, withDefaults, fontStack } from './preferences'
import {
  History,
  ListChecks,
  Gauge,
  RotateCw,
  Radio,
  BadgeCheck,
  Clock3,
  CircleCheck,
  ArrowUpRight,
  Settings as Gear,
  ClipboardList,
  Check,
  ChevronDown,
} from 'lucide'
import { openFleet, leaveFleet, fleetOpen, pcOpen } from './fleet'
import {
  Activity as Pulse,
  Grid2X2,
  Star,
  Cable,
  PanelsTopLeft,
  Maximize2,
  Minimize2,
} from 'lucide'
import { palette, pickKey, editSnippet, expand, type Command, type Snippet } from './workspace'
import { SquareDashed, Columns2, Rows2, LayoutTemplate, Braces, Command as Cmd } from 'lucide'
import {
  Terminal,
  Plus,
  Server,
  LockKeyhole,
  Search,
  FolderOpen,
  ArrowRight,
  KeyRound,
  UserRound,
  Globe,
  Eye,
  EyeOff,
  Bookmark,
  BookmarkPlus,
  Settings2,
  PanelLeft,
  Keyboard,
  ShieldCheck,
  X,
  Trash2,
  Ellipsis,
  Pencil,
  Copy,
  CircleAlert,
  LoaderCircle,
  Network,
  Unplug,
  HardDrive,
  Monitor,
  ChevronRight,
} from 'lucide'
import {
  $,
  div,
  el,
  span,
  btn,
  icon,
  call,
  post,
  listen,
  toast,
  fail,
  run,
  check,
  labeled,
  field,
  panel,
  confirmAction,
  promptName,
  copy,
  item,
  menu,
  type Profile,
  type LinkOptions,
  type Pin,
  type Prefs,
  setClipboardClear,
} from './common'
import { Remote } from './remote'
import { ConnectionLog } from './details'
import { importProfiles } from './imports'
import { closeZapx, zapx } from './zapx'
import { setupDividers, refreshDividers, balance, proportions } from './dividers'
import {
  FolderInput,
  PanelTop,
  ChevronsRight,
  StarOff,
  SquareTerminal as ConsoleIcon,
  ServerCog,
} from 'lucide'
import { resolveTheme, terminalPalette } from './themes'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Palette, ShieldPlus } from 'lucide'
import { setTheme, themeNames, themeGallery, systemTheme } from './themes'
import { transferButton, openTransfers, busyJobs, report, configureBookmarks } from './files'
import { openSafety, configureScanner, safetyEvent, runningChecks, runningSetup } from './safety'
import { version } from '../package.json'

document.querySelector<HTMLElement>('.brand')!.dataset.version = version

let prefs: Prefs,
  profiles: Profile[] = []
type LoginMode = NonNullable<LinkOptions['loginMode']>
function opening(p: Profile) {
  const mode = p.options?.loginMode
  if (mode === 'review' || mode === 'ask' || p.auth === 'interactive') return 'prompt'
  if (mode === 'auto' && p.user) return 'connect'
  if (secure(kind(p)) && p.auth !== 'agent' && prefs.savedOpen === 'connect') return 'prompt'
  return prefs.savedOpen
}
let passwordIds = new Set<string>()
let vault = { protected: false, unlocked: true }
let broadcastSessions = new Set<string>()
let lastActivity = Date.now()
async function refreshVault() {
  try {
    vault = await call<{ protected: boolean; unlocked: boolean }>('vaultState')
  } catch {
    /* keep the previous state */
  }
  return vault
}
function visibleTerminals() {
  return tabs.filter(t => !t.minimized && !t.page.hidden && t.session &&
    t.remote?.connected && t.remote.viewingTerminal && t.remote.canType)
}
function setBroadcast(targets: Tab[]) {
  broadcastSessions = new Set(targets.map(t => t.session))
  const on = targets.length > 0
  document.body.classList.toggle('broadcasting', on)
  const button = $('.broadcastBtn')
  button.ariaPressed = String(on)
  button.title = button.ariaLabel = on
    ? 'Stop broadcasting to ' + targets.length + ' terminals'
    : 'Broadcast typing to the other tiled tabs'
  toast(on ? 'Broadcasting to ' + targets.length + ' terminals' : 'Broadcast off')
}
function toggleBroadcast() {
  if (broadcastSessions.size) return setBroadcast([])
  const targets = visibleTerminals()
  if (targets.length < 2 || !targets.includes(active))
    return toast('Open two connected terminals in split view to broadcast.')
  setBroadcast(targets)
}
function checkBroadcast() {
  if (!broadcastSessions.size) return
  const targets = visibleTerminals()
  if (fleetOpen() || targets.length !== broadcastSessions.size ||
      targets.some(t => !broadcastSessions.has(t.session))) setBroadcast([])
  else return targets
}
function broadcastTo(from: Tab, text: string) {
  if (!text || from !== active) return
  const targets = checkBroadcast()
  if (!targets?.includes(from)) return
  for (const t of targets) if (t !== from) t.remote?.sendTyped(text)
}
async function typeSavedPasswordFor(tab: Tab) {
  if (!tab.remote?.connected || !tab.session) return
  const p = tab.profile
  if (!hasPassword(p)) return toast('No saved password for this session.', true)
  const ok = await confirmAction(
    'Type the saved password?',
    'MoonTerm will send the saved password for ' +
      p.user +
      '@' +
      p.host +
      ' to this terminal and press Enter. Use it only at a password prompt you trust.',
    'Type password',
  )
  if (!ok) return
  try {
    const { secret } = await call<{ secret: string }>('revealPassword', { profile: p })
    post('input', { session: tab.session, text: secret + '\r' })
    logEvent('security', 'Saved password typed into the terminal', p)
  } catch (e) {
    fail(e)
  }
}
function sameRoute(a: Profile, b: Profile) {
  return (a.options?.proxy || '') === (b.options?.proxy || '') &&
    !!a.options?.proxyAuth === !!b.options?.proxyAuth &&
    (a.options?.jump || '') === (b.options?.jump || '')
}
function hasPassword(p: Profile) {
  return (
    p.auth === 'password' &&
    passwordIds.has(p.id) &&
    profiles.some(
      (old) =>
        old.id === p.id &&
        old.auth === 'password' &&
        old.host.toLowerCase() === p.host.toLowerCase() &&
        old.port === p.port &&
        old.user === p.user,
    )
  )
}
async function syncLogins(ids?: string[]) {
  passwordIds = new Set(ids ?? (await call<string[]>('passwordStatus')))
  for (const t of tabs) t.syncPassword(true)
  savedList()
}
async function savedLogins(id?: string) {
  const updated = await editLogins(profiles, passwordIds, id)
  if (!updated) return
  profiles = updated
  await syncLogins()
  switchList(false)
  toast('Logins updated. Open a saved session to use the new settings.')
}
type Layout = {
  name: string
  profiles: Profile[]
  split: string
  partner: number
  index: number
  grid?: number[]
  proportions?: number[]
  desk?: PanelLayout
  minimized?: number[]
  sidebar?: { width: number; collapsed: boolean }
}
let snippets: Snippet[] = [],
  layouts: Layout[] = []
let split = 'columns',
  partner: Tab | undefined
let grid: Tab[] = []
let dragging: Tab | undefined
let expanded: Tab | undefined
let active: Tab
const tabs: Tab[] = []
const sidebar = el('section', 'sessions')
const search = field('search', 'Search sessions')
const saved = div('saved')
const tally = span('count')
const tabCount = span('count')
const library = btn('Saved sessions', Bookmark, () => switchList(false), 'libraryTab', 'Saved')
const opened = btn('Open tabs', PanelTop, () => switchList(true), 'libraryTab', 'Open tabs')
let viewTabs = false
let pinnedOnly = false
const pinFilter = btn(
  'Show pinned sessions only',
  Star,
  () => {
    pinnedOnly = !pinnedOnly
    savedList()
  },
  'icon pinFilter',
)
const foldedGroups = new Set<string>()
const foldedSearchGroups = new Set<string>()
let lastQuery = ''
function switchList(open: boolean) {
  viewTabs = open
  search.value = ''
  savedList()
}
async function importList() {
  showImports(await importProfiles(prefs, profiles))
}
function openZapx() {
  return zapx(prefs, profile => newTab(profile))
}
async function migrate() {
  showImports(await migrateProfiles(prefs, profiles))
}
function showImports(next: Profile[] | undefined) {
  if (!next) return
  const n = next.length - profiles.length
  profiles = next
  active.files = false
  collapsed = false
  side()
  switchList(false)
  toast(n + ' session' + (n === 1 ? '' : 's') + ' saved')
}
const footer = $('footer')
search.ariaLabel = 'Search saved sessions'
let collapsed = false
let width = 260
const shortcuts = [
  ['Command palette', 'Ctrl+K'],
  ['AI assistant · local or hosted', 'F6'],
  ['This PC · traffic, apps and specs', 'F7'],
  ['Settings', 'Ctrl+,'],
  ['Connection details', 'Ctrl+Shift+I'],
  ['Import profiles', 'Ctrl+Shift+U'],
  ['Reconnect an ended session', 'Ctrl+Shift+R'],
  ['Theme gallery', 'Ctrl+Shift+Y'],
  ['ClamAV and checksums', 'F9'],
  ['Pause or resume terminal input', 'Ctrl+Shift+L'],
  ['Terminal zoom in, out, reset', 'Ctrl + / − / 0'],
  ['Connections and monitoring', 'F8'],
  ['Duplicate session', 'Ctrl+Shift+T'],
  ['Tile up to four sessions', 'Ctrl+Shift+G'],
  ['Resize a focused divider', 'Arrow keys'],
  ['Center a focused divider', 'Home'],
  ['Add or remove a tiled tab', 'Ctrl+Click'],
  ['Expand or restore one pane', 'Ctrl+Shift+M'],
  ['Jump to tab', 'Ctrl+1…9'],
  ['Split session', 'Ctrl+Shift+D'],
  ['Open command blocks', 'Ctrl+Shift+J'],
  ['New session', 'Ctrl+Shift+N'],
  ['Workspace layouts', 'Ctrl+Shift+Space'],
  ['Minimize session tab', 'Ctrl+Shift+−'],
  ['Show only focused tool or tab', 'Ctrl+Shift+Enter'],
  ['Close session tab', 'Ctrl+Shift+W'],
  ['Next / previous pane', 'Ctrl+Shift+PgDn / PgUp'],
  ['Switch session', 'Ctrl+Tab'],
  ['Show or hide sidebar', 'Ctrl+Shift+B'],
  ['Search sessions', 'Ctrl+Shift+K'],
  ['Refresh files', 'F5'],
  ['Find in terminal', 'Ctrl+Shift+F'],
  ['Copy selection · interrupt when nothing is selected', 'Ctrl+C'],
  ['Copy terminal selection', 'Ctrl+Shift+C'],
  ['Copy terminal selection', 'Ctrl+Insert'],
  ['Select all terminal output', 'Ctrl+Shift+A'],
  ['Linux command suggestions', 'Ctrl+Space'],
  ['Insert suggestion without running', '→'],
  ['Paste into terminal', 'Ctrl+V'],
  ['Paste into terminal', 'Ctrl+Shift+V'],
  ['Find in editor', 'Ctrl+F'],
  ['Save file', 'Ctrl+S'],
]
const keys = (s: string) => span('keys', ...s.split('+').map((k) => el('kbd', '', k)))
function help() {
  if (raisePanel('shortcuts')) return
  return panel(
    'Keyboard shortcuts',
    div('dialogBody', ...shortcuts.map(([label, key]) => div('shortcut', label, keys(key)))),
    'Done',
    false,
    { cancel: '' },
  )
}
// Access and security events are stored sealed (RSA + AES-GCM + DPAPI) in the vault.
function logEvent(kind: 'access' | 'security', what: string, p?: Profile, ok = true) {
  const event: Record<string, unknown> = { kind, what: what.slice(0, 300), ok }
  if (p) {
    event.host = p.host
    event.port = p.port
    event.user = p.user
  }
  call('logEvent', { event }).catch(() => {})
}
type LogEntry = {
  t: number
  event: { kind?: string; what?: string; host?: string; port?: number; user?: string; ok?: boolean }
}
async function securityLog() {
  if (raisePanel('securityLog')) return
  let entries = await call<LogEntry[]>('readLog')
  const filter = field('search', 'Filter access and security events')
  const list = div('pins')
  const clear = btn(
    'Clear log',
    Trash2,
    async () => {
      if (
        !(await confirmAction(
          'Clear the security log?',
          'This removes the encrypted access and security history stored for this Windows account.',
          'Clear log',
          true,
        ))
      )
        return
      await call('clearLog')
      entries = []
      draw()
    },
    'small',
    'Clear log',
  )
  const body = div('dialogBody', list)
  const exportBtn = btn(
    'Export log',
    Copy,
    async () => {
      const defaults = await call<{ log: string }>('paths')
      const path = field('text', 'Export file path', defaults.log)
      const passphrase = field('password', 'Vault passphrase (only if the vault is locked)')
      const content = div(
        'dialogBody',
        labeled('Export file', path),
        vault.protected && !vault.unlocked ? labeled('Vault passphrase', passphrase) : span('muted', ''),
        span('muted', 'The export is a plain JSON file. Store it somewhere private.'),
      )
      if (!(await panel('Export security log', content, 'Export', false, { validate: () => path.value.trim().length > 0 }))) return
      try {
        if (vault.protected && !vault.unlocked) {
          await call('vaultUnlock', { passphrase: passphrase.value })
          await refreshVault()
        }
        const result = await call<{ path: string; entries: number }>('exportLog', { path: path.value.trim() })
        toast('Exported ' + result.entries + ' events')
      } catch (e) {
        fail(e)
      }
    },
    'small',
    'Export log',
  )
  const head = div('row', filter, span('spacer'), exportBtn, clear)
  body.prepend(head)
  const draw = () => {
    const q = filter.value.trim().toLowerCase()
    const shown = entries
      .slice()
      .reverse()
      .filter((e) => JSON.stringify(e.event).toLowerCase().includes(q))
    list.replaceChildren()
    if (!shown.length)
      list.append(
        div(
          'empty',
          icon(History, 30),
          el('b', '', 'No events'),
          span('muted', 'Connections, saved logins and host key decisions will appear here.'),
        ),
      )
    for (const e of shown.slice(0, 300)) {
      const ev = e.event
      const target = [ev.user, ev.host].filter(Boolean).join('@') + (ev.port ? ':' + ev.port : '')
      list.append(
        div(
          'pin',
          div(
            'row',
            el('b', 'grow', (ev.kind === 'security' ? 'Security · ' : 'Access · ') + (ev.what || '')),
            span('muted', new Date(e.t).toLocaleString()),
          ),
          span('muted', (ev.ok === false ? 'Failed · ' : 'OK · ') + target),
        ),
      )
    }
  }
  filter.oninput = draw
  draw()
  await panel('Security log', body, 'Done', false, { cancel: '' })
}
async function vaultPanel() {
  if (raisePanel('vault')) return
  await refreshVault()
  const stateLine = span('muted', '')
  const drawState = () => {
    stateLine.textContent = vault.protected
      ? vault.unlocked
        ? 'A vault passphrase is set. The vault is unlocked for this session.'
        : 'A vault passphrase is set. The vault is locked; saved logins cannot be used until you unlock it.'
      : 'No vault passphrase is set. Windows DPAPI and the RSA vault key protect saved logins for this Windows account.'
  }
  drawState()
  const pass = field('password', 'Vault passphrase (at least 8 characters)')
  const pass2 = field('password', 'Repeat the passphrase')
  const lock = btn(
    'Lock vault',
    LockKeyhole,
    async () => {
      await call('vaultLock')
      closeZapx()
      await refreshVault()
      await syncLogins()
      drawState()
      toast('Vault locked')
    },
    'secondary small',
    'Lock vault',
  )
  const unlock = btn(
    'Unlock',
    LockKeyhole,
    async () => {
      if (!pass.value) return toast('Enter the vault passphrase.', true)
      try {
        await call('vaultUnlock', { passphrase: pass.value })
        pass.value = ''
        pass2.value = ''
        await refreshVault()
        await syncLogins()
        drawState()
        toast('Vault unlocked')
      } catch (e) {
        fail(e)
      }
    },
    'secondary small',
    'Unlock vault',
  )
  const setPass = btn(
    'Set or change passphrase',
    ShieldCheck,
    async () => {
      if (pass.value.length < 8) return toast('Use at least 8 characters.', true)
      if (pass.value !== pass2.value) return toast('The passphrases do not match.', true)
      try {
        await call('vaultSetPassphrase', { passphrase: pass.value })
        pass.value = ''
        pass2.value = ''
        await refreshVault()
        drawState()
        toast('Vault passphrase set')
      } catch (e) {
        fail(e)
      }
    },
    'secondary small',
    'Set passphrase',
  )
  const removePass = btn(
    'Remove passphrase',
    Trash2,
    async () => {
      if (!pass.value) return toast('Enter the current vault passphrase.', true)
      try {
        await call('vaultRemovePassphrase', { passphrase: pass.value })
        pass.value = ''
        pass2.value = ''
        await refreshVault()
        await syncLogins()
        drawState()
        toast('Vault passphrase removed')
      } catch (e) {
        fail(e)
      }
    },
    'secondary small',
    'Remove passphrase',
  )
  const lockMinutes = field('number', 'Auto-lock minutes (0 = off)', String(prefs.vaultLockMinutes ?? 0))
  const saveAuto = btn(
    'Save auto-lock',
    Clock3,
    async () => {
      await patchPrefs({ vaultLockMinutes: Math.max(0, Math.min(240, Number(lockMinutes.value) || 0)) })
      toast('Auto-lock updated')
    },
    'secondary small',
    'Save auto-lock',
  )
  const defaults = await call<{ backup: string }>('paths').catch(() => ({ backup: '' }))
  const backupPass = field('password', 'Backup passphrase (at least 8 characters)')
  const backupPath = field('text', 'Backup file path', defaults.backup)
  const exportBtn = btn(
    'Export encrypted backup',
    Copy,
    async () => {
      if (backupPass.value.length < 8) return toast('Use a backup passphrase of at least 8 characters.', true)
      try {
        const result = await call<{ path: string; logins: number }>('exportBackup', {
          passphrase: backupPass.value,
          path: backupPath.value.trim(),
        })
        backupPass.value = ''
        toast('Backup saved with ' + result.logins + ' encrypted logins')
        logEvent('security', 'Encrypted backup exported')
      } catch (e) {
        fail(e)
      }
    },
    'secondary small',
    'Export backup',
  )
  const importBtn = btn(
    'Import encrypted backup',
    Copy,
    async () => {
      const path = await pickKey('Choose MoonTerm backup file')
      if (!path) return
      const passphrase = field('password', 'Backup passphrase')
      const content = div(
        'dialogBody',
        span('muted', path),
        labeled('Backup passphrase', passphrase),
        span('muted', 'Importing replaces saved sessions, host keys and saved logins with the backup contents.'),
      )
      if (!(await panel('Import backup', content, 'Import', false, { validate: () => passphrase.value.length > 0 }))) return
      try {
        const result = await call<{ profiles: number }>('importBackup', { passphrase: passphrase.value, path })
        profiles = await call<Profile[]>('loginProfiles')
        await syncLogins()
        savedList()
        toast('Imported ' + result.profiles + ' sessions')
        logEvent('security', 'Encrypted backup imported')
      } catch (e) {
        fail(e)
      }
    },
    'secondary small',
    'Import backup',
  )
  const sshClient = field('text', 'Path to ssh.exe (leave empty for Windows OpenSSH)', prefs.sshClient || '')
  const saveClient = btn(
    'Save SSH client',
    ShieldCheck,
    async () => {
      await patchPrefs({ sshClient: sshClient.value.trim() })
      toast(sshClient.value.trim() ? 'Custom SSH client saved' : 'Using Windows OpenSSH')
    },
    'secondary small',
    'Save SSH client',
  )
  const body = div(
    'dialogBody',
    stateLine,
    div('row', lock, unlock),
    grid2(labeled('Vault passphrase', pass), labeled('Repeat passphrase', pass2)),
    div('row', setPass, removePass),
    span('muted', 'The passphrase locks the per-user RSA vault key. Without it, saved logins cannot be opened even inside this Windows account.'),
    grid2(labeled('Auto-lock minutes', lockMinutes), div('row', saveAuto)),
    grid2(labeled('Backup passphrase', backupPass), labeled('Backup file', backupPath)),
    div('row', exportBtn, importBtn),
    labeled('OpenSSH client (optional)', sshClient),
    div('row', saveClient),
    span('muted', 'Point this at an OpenSSH 10 ssh.exe to use post-quantum ML-KEM key exchange for terminal sessions too.'),
  )
  await panel('Vault and backup', body, 'Done', false, { cancel: '' })
}
function grid2(...children: HTMLElement[]) {
  return div('formGrid', ...children)
}
async function hostKeys() {
  if (raisePanel('hostKeys')) return
  type Key = Pin & { source: string; endpoint: string; marker: string }
  let pins = await call<Key[]>('hosts')
  const filter = field('search', 'Filter by host, algorithm or fingerprint')
  const list = div('pins')
  const body = div('dialogBody', filter, list)
  const draw = () => {
    list.replaceChildren()
    if (!pins.length)
      list.append(
        div(
          'empty',
          icon(ShieldCheck, 30),
          el('b', '', 'No trusted hosts'),
          span('muted', 'Verified server fingerprints will appear here.'),
        ),
      )
    for (const pin of pins.filter((p) =>
      (p.endpoint + p.fingerprint + p.algorithm).toLowerCase().includes(filter.value.toLowerCase()),
    )) {
      const endpoint = pin.endpoint
      const del = async () => {
        if (
          !(await confirmAction(
            'Forget MoonTerm host key?',
            endpoint +
              '\n\nThis also removes MoonTerm passwords for this address and port. Verify the fingerprint with the administrator before reconnecting. Existing OpenSSH records stay unchanged.',
            'Forget',
            true,
          ))
        )
          return
        await call('forget', { endpoint })
        profiles = await call<Profile[]>('loginProfiles')
        await syncLogins()
        pins = await call<Key[]>('hosts')
        draw()
      }
      const line = div(
        'row',
        el('b', 'grow', endpoint),
        btn('Copy fingerprint', Copy, () => {
          copy(pin.fingerprint, 'Fingerprint copied')
        }),
      )
      if (pin.source === 'MoonTerm') line.append(btn('Forget key', Trash2, del))
      list.append(
        div(
          'pin',
          line,
          span('muted', pin.algorithm + ' · ' + pin.source + ' ' + pin.marker),
          span(
            'muted',
            pin.added
              ? 'First seen ' + new Date(pin.added).toLocaleString()
              : 'First seen unknown · OpenSSH record',
          ),
          el('code', 'block', pin.fingerprint),
        ),
      )
    }
  }
  filter.oninput = draw
  draw()
  await panel('Host keys', body, 'Done', false, { cancel: '' })
}
function preview(id: string) {
  setTheme(id)
  tabs.forEach((t) => t.remote?.updateTheme(id))
}
let saves = Promise.resolve()
function patchPrefs(p: Partial<Prefs>) {
  const task = saves.then(async () => {
    prefs = withDefaults(await call<Prefs>('settings', { settings: { ...prefs, ...p } }))
    setClipboardClear(prefs.clipboardClearSeconds)
    appearance()
    if ('sidebarWidth' in p && active) {
      width = prefs.sidebarWidth
      side()
    }
    if (
      Object.keys(p).some(
        (k) =>
          !['sidebarWidth', 'bookmarks', 'scanUploads', 'scanDownloads', 'favorites'].includes(k),
      )
    ) {
      tabs.forEach((t) => t.remote?.apply(prefs))
      signal()
    }
  })
  saves = task.catch(() => {})
  return task
}
async function gallery() {
  if (raisePanel('themeGallery')) return
  await themeGallery(prefs, preview, patchPrefs)
}
systemTheme.addEventListener('change', () => {
  if (prefs) preview(prefs.theme)
})
function appearance() {
  preview(prefs.theme)
  const root = document.documentElement
  root.dataset.density = prefs.density
  root.dataset.motion = prefs.motion ? 'on' : 'off'
  root.dataset.artwork = prefs.artwork
  root.style.setProperty('--editor-size', prefs.editorSize + 'px')
  graphSettings(prefs.rateUnit === 'bits', prefs.monitorHistory)
}
function picker(options: string[], value: string) {
  const select = el('select')
  for (const option of options) select.append(new Option(option, option, false, value === option))
  return select
}
function settings() {
  return preferences(prefs, patchPrefs, () => openSafety(), help)
}
class Tab {
  minimized = false
  otherLayout = false
  restoreButton?: HTMLButtonElement
  readonly connection: ConnectionFields
  meter?: Activity
  paneTitle = span('truncate grow')
  paneRate = span('paneRate')
  expand = btn('Expand or restore pane', Maximize2, () => maximize(this))
  identity = div('paneIdentity', this.paneTitle, this.paneRate, this.expand)
  readonly page = div('page')
  readonly tab = div('sessionTab')
  readonly form = el('form', 'card')
  readonly host = field('text', 'Hostname or IP address')
  readonly port = field('number', '22', '22')
  readonly user = field('text', 'Username')
  readonly secret = field('password', 'Enter password')
  readonly remember = check('Remember on this PC', false)
  private loginMode: LoginMode = 'inherit'
  private editedMode = false
  accountEdited = false
  private automaticLogin = check('Automatic login', false)
  private rootNote = span('rootNote', '')
  private rootPane = div('rootPane', this.automaticLogin.node, this.rootNote)
  readonly savedBadge = span('savedBadge', icon(ShieldCheck, 14), 'Password saved')
  readonly forget = btn(
    'Forget password',
    Trash2,
    async () => {
      const p = this.profile
      if (
        !hasPassword(p) ||
        !(await confirmAction(
          'Forget saved password?',
          'Remove the MoonTerm password for ' +
            p.user +
            ' on ' +
            p.host +
            ':' +
            p.port +
            '? Your server account and open connections will stay unchanged.',
          'Forget password',
          true,
        ))
      )
        return
      const ids = await call<string[]>('forgetPassword', { profile: p })
      logEvent('security', 'Saved password removed', p)
      profiles = await call<Profile[]>('loginProfiles')
      await syncLogins(ids)
      toast('Saved password removed')
    },
    'small',
    'Forget password',
  )
  private readonly tabPassword = btn(
    'Open SSH only and type your password at the hidden terminal prompt. No password is saved.',
    Terminal,
    async () => {
      if (this.connecting || this.remote || this.secret.value || this.method !== 'password') return
      if (!['ssh', 'terminal'].includes(this.connection.transport) || !this.valid()) return
      this.editedMode = false
      this.setAuth('interactive')
      await this.start(false, true)
    },
    'small',
    'Enter password in tab',
  )
  readonly passwordTools = div('passwordTools', this.remember.node, this.savedBadge, this.forget, this.tabPassword)
  readonly key = field('text', 'Choose a private key file')
  readonly auth = picker(['SSH agent', 'Private key', 'Password', 'OpenSSH prompt'], 'SSH agent')
  readonly keyField = div('keyField')
  readonly passwordLabel = span('label', 'Password')
  private readonly loginHost = span('loginHost')
  private readonly loginBar = div(
    'loginBar',
    icon(LockKeyhole, 18),
    div('grow', el('b', '', 'Sign in to'), this.loginHost),
    btn('Edit connection', Pencil, () => this.showDetails(), 'small', 'Edit connection'),
  )
  readonly error = div('formError')
  readonly connect = btn(
    'Connect',
    null,
    () => this.form.requestSubmit(),
    'primary connect',
    'Connect',
  )
  readonly save = btn(
    'Save session',
    BookmarkPlus,
    () => this.persist(),
    'secondary',
    'Save session',
  )
  readonly title = el('h1', '', 'New connection')
  readonly pageTitle = div('title')
  readonly setup = div('setup')
  readonly reveal = btn('Show password', Eye, () =>
    this.showSecret(this.secret.type === 'password'),
  )
  profileId = crypto.randomUUID() as string
  name = ''
  method: Profile['auth'] = 'agent'
  session = ''
  remote?: Remote
  fingerprint = ''
  files = false
  connecting = false
  readonly events = new ConnectionLog()
  private progress = div('linkProgress')
  private phaseLabel = span('grow')
  private elapsed = span('muted mono')
  private since = 0
  private timer?: number
  private needsSecret = false
  private loginTerm?: XTerm
  private loginTermBox?: HTMLElement
  private loginOffer?: { user: string; secret: string }
  private pendingStart = ''
  private result?: { home?: string; fileError?: string }
  private drop = false
  constructor(profile?: Profile) {
    const control = (pic: Parameters<typeof icon>[0], input: HTMLInputElement, ...extra: Node[]) =>
      div('inputIcon', icon(pic, 17), input, ...extra)
    this.host.required = this.port.required = true
    this.host.maxLength = 255
    this.user.maxLength = 256
    this.port.min = '1'
    this.port.max = '65535'
    this.host.id = 'host-' + this.profileId
    this.key.spellcheck = false
    const browse = btn('Browse for key', FolderOpen, async () => {
      const key = await pickKey()
      if (key) {
        this.key.value = key
        this.key.title = key
        this.secret.focus()
      }
    })
    this.key.placeholder = 'Path to OpenSSH key'
    this.key.title = 'OpenSSH private key, not a PuTTY .ppk file'
    this.keyField.append(labeled('Private key file', control(KeyRound, this.key, browse)))
    this.auth.ariaLabel = 'Authentication'
    this.auth.onchange = () => {
      this.accountEdited = true
      this.loginMode = 'ask'
      this.editedMode = false
      this.loginRejected = false
      this.setAuth((['agent', 'key', 'password', 'interactive'] as const)[this.auth.selectedIndex])
    }
    this.automaticLogin.box.ariaLabel = 'Automatic login'
    this.automaticLogin.box.onchange = () => {
      this.loginMode = this.automaticLogin.box.checked ? 'auto' : 'ask'
      this.editedMode = true
      if (!hasPassword(this.profile)) this.remember.box.checked = false
      this.syncPassword()
    }
    const credentials = div(
      'credentials',
      this.keyField,
      el('label', 'field', this.passwordLabel, control(LockKeyhole, this.secret, this.reveal)),
      this.passwordTools,
    )
    this.remember.node.title =
      'Save the entered password for this session with Windows encryption when you click Save session or Connect.'
    this.secret.addEventListener('input', () => this.syncPassword())
    for (const field of [this.host, this.port, this.user])
      field.addEventListener('input', () => {
        this.remember.box.checked = false
        // Never carry a typed password across a change in destination or account.
        if (this.secret.value) {
          this.secret.value = ''
          this.showSecret(false)
        }
        if (field === this.user) this.accountEdited = true
        this.loginMode = 'ask'
        this.editedMode = false
        this.loginRejected = false
        this.syncPassword()
      })
    this.pageTitle.append(span('protocol', icon(Terminal, 16), 'SSH  +  SFTP'), this.title)
    const hero = div('hero', this.pageTitle)
    this.error.hidden = true
    this.progress.hidden = true
    this.progress.setAttribute('role', 'status')
    this.progress.append(icon(LoaderCircle, 15), this.phaseLabel, this.elapsed)
    this.connect.append(icon(ArrowRight))
    this.loginBar.hidden = true
    this.form.autocomplete = 'off'
    this.form.append(
      hero,
      div(
        'fields',
        this.loginBar,
        div('hostGrid', labeled('Host', control(Globe, this.host)), labeled('Port', this.port)),
        div(
          'formGrid',
          labeled('Username', control(UserRound, this.user)),
          div('field', span('label', 'Authentication'), this.auth),
        ),
        credentials,
        this.rootPane,
        this.progress,
        this.error,
      ),
      div('formActions', this.save, span('spacer'), this.connect),
    )
    this.form.onsubmit = (e) => {
      e.preventDefault()
      run(() => this.submit())
    }
    this.form.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.isComposing) {
        e.preventDefault()
        if (e.repeat || this.connecting) return
        if (
          e.target === this.user &&
          this.user.value.trim() &&
          this.method === 'password' &&
          !this.secret.value &&
          (!hasPassword(this.profile) || this.loginRejected)
        ) {
          this.secret.focus()
          return
        }
        if (e.target === this.host) this.connection.parseAddress()
        this.form.requestSubmit()
      }
    })
    const hint = div(
      'hint',
      icon(ShieldCheck, 15),
      'Password saving is optional. Key passphrases stay temporary.',
    )
    this.connection = new ConnectionFields(
      this.form,
      this.host,
      this.port,
      this.user,
      this.secret,
      this.connect,
      hint,
    )
    this.form.addEventListener('refreshLogin', () => this.syncPassword())
    const explore = btn(
      'Connection defaults',
      Gear,
      () => preferences(prefs, patchPrefs, () => openSafety(), help, 'Connections'),
      'small defaultsLink',
      'Defaults',
    )
    this.setup.append(div('center', this.form, div('formNote', hint, span('spacer'), explore)))
    this.page.append(this.setup)
    if (profile) this.fill(profile)
    else {
      this.setAuth('agent')
      this.connection.initialize(prefs)
    }
    this.tab.onclick = (e) => (e.ctrlKey ? includeTab(this) : select(this))
    this.tab.draggable = true
    this.tab.ondragstart = (e) => {
      dragging = this
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-moonterm-tab', 'tab')
      }
    }
    this.tab.ondragover = (e) => {
      if (dragging && dragging !== this) {
        e.preventDefault()
        this.tab.classList.add('dropTab')
      }
    }
    this.tab.ondragleave = () => this.tab.classList.remove('dropTab')
    this.tab.ondragend = () => {
      dragging = undefined
      for (const t of tabs) t.tab.classList.remove('dropTab')
    }
    this.tab.ondrop = (e) => {
      e.preventDefault()
      const dragged = dragging
      dragging = undefined
      this.tab.classList.remove('dropTab')
      if (!dragged || dragged === this) return
      const to = tabs.indexOf(this)
      tabs.splice(tabs.indexOf(dragged), 1)
      tabs.splice(to, 0, dragged)
      const next = tabs[to + 1]
      $('#tabs').insertBefore(dragged.tab, next?.tab || null)
      $('#pages').insertBefore(dragged.page, next?.page || null)
      select(dragged)
    }
    this.tab.ondblclick = () => maximize(this)
    this.tab.oncontextmenu = (e) => {
      e.preventDefault()
      menu(
        e,
        ...(this.remote && !this.remote.connected
          ? [
              item('Reconnect', RotateCw, () => this.reconnect()),
              item('Edit connection', Pencil, () => this.reconnect(true)),
            ]
          : []),
        ...(this.remote || this.since
          ? [item('Connection details', ListChecks, () => this.details())]
          : []),
        item(this.minimized ? 'Restore tab' : 'Minimize tab', Minus, () =>
          this.minimized ? select(this) : minimizeTab(this),
        ),
        item('Show only this tab', AppWindow, () => showOnlyTab(this)),
        item('Rename tab', Pencil, () => this.rename()),
        item('Duplicate session', Copy, () => duplicate(this)),
        item('Connections', Pulse, () => showFleet(this)),
        item(grid.includes(this) ? 'Remove from tiles' : 'Add to tiles', Grid2X2, () =>
          includeTab(this),
        ),
        item('Tile sessions', Grid2X2, () => {
          select(this)
          tile()
        }),
        item('Single pane', SquareDashed, () => {
          select(this)
          unsplit()
        }),
        item('Close tab', X, () => closeTab(this), true),
      )
    }
    this.page.addEventListener(
      'pointerdown',
      () => {
        if (active !== this) select(this, false)
      },
      true,
    )
    this.page.addEventListener('focusin', () => {
      if (active !== this) select(this, false)
    })
    this.tab.onauxclick = (e) => {
      if (e.button === 1) run(() => closeTab(this))
    }
    this.render()
  }
  async rename() {
    const label = await promptName(
      'Rename tab',
      this.name || this.profile.host || 'New session',
      'Rename',
    )
    if (!label?.trim()) return
    this.name = label.trim().slice(0, 100)
    this.title.textContent = this.name
    this.title.title = this.name
    if (this.meter) this.meter.profile = this.profile
    this.render()
  }
  loginRejected = false
  fill(p: Profile) {
    this.accountEdited = false
    this.loginRejected = false
    this.name = p.name
    this.title.textContent = p.name || 'New connection'
    this.title.title = p.name
    this.profileId = p.id
    this.host.value = p.host
    this.port.value = String(p.port)
    this.user.value = p.user
    this.key.value = p.key
    this.key.title = p.key
    this.setAuth(p.auth)
    this.loginMode = p.options?.loginMode ?? 'inherit'
    this.editedMode = false
    this.connection.restore(p)
    this.syncPassword()
    this.render()
  }
  get showingLogin() {
    return !this.loginBar.hidden
  }
  private showDetails() {
    this.loginBar.hidden = true
    this.form.classList.remove('signInCard')
    this.host.focus()
  }
  showLogin() {
    const p = this.profile
    if (p.options?.proxyAuth) return this.showDetails()
    this.loginHost.textContent = readable({ ...p, user: '' })
    this.loginBar.hidden = false
    this.form.classList.add('signInCard')
    this.focusLogin()
  }
  focusLogin() {
    if (this.connecting) {
      this.error.querySelector<HTMLButtonElement>('button[title="Reject"]')?.focus()
    } else if (!this.user.value.trim()) this.user.focus()
    else if (this.method === 'key' && (!this.key.value || /\.ppk$/i.test(this.key.value)))
      this.key.focus()
    else if (this.method === 'password' || this.method === 'key') this.secret.focus()
    else this.connect.focus()
  }
  showSecret(show: boolean) {
    this.secret.type = show ? 'text' : 'password'
    this.reveal.replaceChildren(icon(show ? EyeOff : Eye))
    this.reveal.title = show ? 'Hide secret' : 'Show secret'
    this.reveal.ariaLabel = this.reveal.title
  }
  setAuth(method: Profile['auth']) {
    if (method !== this.method && this.loginMode === 'auto') {
      this.loginMode = 'ask'
      this.editedMode = false
    }
    this.remember.box.checked = false
    this.method = method
    const key = method === 'key'
    this.auth.selectedIndex = ['agent', 'key', 'password', 'interactive'].indexOf(method)
    const creds = this.keyField.parentElement!
    creds.querySelector('.authInfo')?.remove()
    this.passwordLabel.parentElement!.hidden = !(key || method === 'password')
    if (method === 'agent' || method === 'interactive')
      creds.append(
        div(
          'authInfo',
          icon(method === 'agent' ? KeyRound : Terminal),
          span(
            '',
            method === 'agent'
              ? prefs.limitAgent
                ? 'Uses configured or default SSH keys. For a password, select Password above.'
                : 'Use your SSH agent or default OpenSSH identity.'
              : 'Sign in through the terminal. Use Retry SFTP separately with a configured key.',
          ),
        ),
      )
    if (method === 'agent' && this.name) {
      creds.querySelector('.authInfo')?.append(
        btn(
          'Use password',
          KeyRound,
          () => {
            this.setAuth('password')
            this.error.hidden = true
            if (!this.user.value) this.user.focus()
            else this.secret.focus()
          },
          'small loginShortcut',
          'Use password',
        ),
      )
    }
    this.keyField.hidden = !key
    this.keyField.parentElement?.classList.toggle('formGrid', key)
    this.passwordLabel.textContent = key ? 'Passphrase' : 'Password'
    this.secret.placeholder = key ? 'Optional for unencrypted keys' : 'Enter password'
    this.secret.value = ''
    this.showSecret(false)
    if (this.secret.type === 'password') this.secret.autocomplete = 'new-password'
    this.syncPassword()
  }
  syncPassword(savedChange = false) {
    const p = this.profile
    const account = !!p.user && secure(kind(p))
    this.rootPane.hidden = !account
    const stored = hasPassword(p)
    if (savedChange && !this.remote && !this.connecting && !this.editedMode && !this.secret.value) {
      const saved = profiles.find(
        (old) =>
          old.id === p.id &&
          old.user === p.user &&
          old.host.toLowerCase() === p.host.toLowerCase() &&
          old.port === p.port &&
          old.auth === p.auth &&
          old.key === p.key &&
          kind(old) === kind(p),
      )
      if (saved) this.loginMode = saved.options?.loginMode ?? 'inherit'
    }
    if (this.loginMode === 'auto' && !this.editedMode && p.auth === 'password' && !stored)
      this.loginMode = 'ask'
    const interactive =
      this.method === 'interactive' || (this.method === 'key' && !!this.secret.value)
    const checked = !interactive && account && this.loginMode === 'auto'
    this.automaticLogin.box.checked = checked
    this.automaticLogin.box.disabled = this.connecting || interactive
    this.rootPane.classList.toggle('enabled', checked)
    if (account) {
      this.rootNote.textContent = interactive
        ? 'Interactive sign-ins and key passphrases need your input.'
        : checked
          ? this.method === 'password' && !stored
            ? kind(p) === 'terminal'
              ? 'Saves the password for this Windows account after host-key approval, before terminal sign-in.'
              : 'After sign-in, save the encrypted password for ' + p.user + ' on this PC.'
            : 'Open this saved session to sign in as ' + p.user + '.'
          : this.loginMode === 'review'
            ? 'Paused after an unsuccessful connection. Check the account and sign-in method before enabling again.'
            : 'Sign in as ' + p.user + ' when you open this saved session.'
    }
    this.passwordTools.hidden = this.method !== 'password'
    this.tabPassword.hidden = !!this.secret.value || !['ssh', 'terminal'].includes(kind(p))
    if (this.passwordTools.hidden) return
    this.secret.placeholder =
      stored && !this.loginRejected ? 'Use saved password or type a replacement' : 'Enter password'
    this.savedBadge.hidden = this.forget.hidden = !stored
    this.remember.node.hidden = (stored && !this.secret.value) || (!stored && checked)
    if (this.remember.node.hidden) this.remember.box.checked = false
    this.remember.node.lastChild!.textContent = stored
      ? 'Update saved password'
      : 'Remember on this PC'
  }
  get wantsSave() {
    return (
      secure(this.connection.transport) &&
      this.method === 'password' &&
      (this.remember.box.checked ||
        (this.loginMode === 'auto' &&
          this.editedMode &&
          !!this.user.value.trim() &&
          !hasPassword(this.profile))) &&
      !!this.secret.value
    )
  }
  get profile(): Profile {
    return this.buildProfile(false)
  }
  private buildProfile(connecting: boolean): Profile {
    const host = this.host.value.trim().replace(/^\[(.+)\]$/, '$1')
    const p = this.connection.profile({
      host,
      port: Number(this.port.value),
      name: this.name,
      id: this.profileId,
      user: this.user.value.trim(),
      auth: this.method,
      key: this.method === 'key' ? this.key.value : '',
    }, connecting)
    if (p.options)
      p.options.loginMode = !secure(kind(p))
        ? 'inherit'
        : this.loginMode === 'review'
          ? 'review'
          : p.user
            ? p.auth === 'interactive' || (p.auth === 'key' && !!this.secret.value)
              ? 'ask'
              : this.loginMode
            : 'inherit'
    return p
  }
  valid(connecting = false) {
    this.error.hidden = true
    this.connection.parseAddress()
    if (!this.connection.validateProxy(connecting)) {
      if (this.showingLogin) this.showDetails()
      return false
    }
    if (!this.form.reportValidity()) return false
    if (!secure(this.connection.transport)) return true
    if (!this.user.value.trim()) {
      const loginInTerminal =
        ['ssh', 'terminal'].includes(this.connection.transport) &&
        (this.method === 'password' ||
          this.method === 'interactive' ||
          (!connecting && this.method === 'agent' && !this.key.value))
      if (!loginInTerminal) {
        this.problem('Enter a username for the selected authentication method.')
        this.user.focus()
        return false
      }
    }
    if (this.method === 'key' && /\.ppk$/i.test(this.key.value)) {
      this.problem('Choose a key in OpenSSH format. PuTTY .ppk files require conversion first.')
      return false
    }
    if (
      this.editedMode &&
      this.loginMode === 'auto' &&
      this.method === 'password' &&
      this.secret.value &&
      hasPassword(this.profile) &&
      !this.remember.box.checked
    ) {
      this.problem(
        'Select Update saved password to use the replacement for automatic login, or turn automatic login off.',
      )
      return false
    }
    if (
      (connecting || this.remember.box.checked || this.loginMode === 'auto') &&
      this.method === 'password' &&
      !this.secret.value &&
      (!hasPassword(this.profile) || this.loginRejected)
    ) {
      this.problem('Enter a password or select OpenSSH prompt.')
      return false
    }
    if (this.method === 'key' && !this.key.value) {
      this.problem('Select a private key file.')
      return false
    }
    return true
  }
  problem(message: string) {
    this.error.replaceChildren(icon(CircleAlert), span('grow', message))
    if (this.loginRejected && this.method === 'password' && this.connection.transport === 'ssh') {
      const key = message.includes('Choose a private key')
      const label = key ? 'Choose key' : 'OpenSSH prompt'
      this.error.append(
        btn(label, key ? KeyRound : Terminal, () => {
          this.setAuth(key ? 'key' : 'interactive')
          this.error.hidden = true
          if (key) this.key.focus()
          else this.auth.focus()
        }, 'small', label),
      )
    }
    if (this.loginRejected && this.method !== 'password' && !(this.method === 'agent' && this.name))
      this.error.append(
        btn(
          'Use password',
          KeyRound,
          () => {
            this.setAuth('password')
            this.error.hidden = true
            this.focusLogin()
          },
          'small',
          'Use password',
        ),
      )
    if (this.since)
      this.error.append(
        btn('Connection details', ListChecks, () => this.details(), 'small', 'Details'),
      )
    this.error.hidden = false
  }
  async persist() {
    if (!this.valid()) return
    const profile = this.profile
    const remember = this.wantsSave
    if (!(await nameSession(profile, remember))) return
    if (!(await this.approveLoginChange(profile))) return
    if (!this.matchesDraft(profile, remember)) return
    await this.saveDetails(profile, remember)
  }
  private matchesDraft(p: Profile, remember: boolean) {
    if (this.connecting || this.remote || !tabs.includes(this)) return false
    const current = this.profile
    if (
      remember !== this.wantsSave ||
      p.id !== current.id ||
      p.user !== current.user ||
      p.auth !== current.auth ||
      p.host !== current.host ||
      p.port !== current.port ||
      !sameRoute(p, current) ||
      kind(p) !== kind(current) ||
      p.options?.loginMode !== current.options?.loginMode ||
      p.key !== current.key
    ) {
      this.problem('The connection details changed. Review them and try again.')
      return false
    }
    return true
  }
  private async approveLoginChange(profile: Profile) {
    return (
      !passwordIds.has(profile.id) ||
      hasPassword(profile) ||
      (await confirmAction(
        'Change the saved login?',
        'Updating this session will remove its previous password from MoonTerm. The server account stays unchanged.',
        'Update session',
        true,
      ))
    )
  }
  private async saveDetails(profile: Profile, remember: boolean, secret = this.secret.value) {
    profiles = await call<Profile[]>('saveProfile', {
      profile,
      ...(remember ? { remember: true, secret } : {}),
    })
    if (remember) {
      this.secret.value = ''
      this.showSecret(false)
      this.remember.box.checked = false
    }
    await syncLogins()
    this.accountEdited = false
    this.connection.mark(profile)
    this.loginMode = profile.options?.loginMode ?? 'inherit'
    this.editedMode = false
    this.name = profile.name
    this.title.textContent = this.name
    this.title.title = this.name
    this.render()
    switchList(false)
    toast(
      this.loginMode === 'auto' && profile.user
        ? 'Automatic login saved for ' + readable(profile)
        : remember
          ? 'Session and password saved for this Windows account'
          : 'Session saved',
    )
  }
  render() {
    const label =
      this.name ||
      (this.remote &&
        (kind(this.profile) === 'local' ? readable(this.profile) : this.profile.host)) ||
      'New session'
    this.tab.title = this.remote ? label + ' · ' + readable(this.profile) : label
    if (this.remote) {
      const address = readable(this.profile)
      this.paneTitle.title = this.paneTitle.textContent = this.name
        ? this.name + ' · ' + address
        : address
      this.identity.classList.toggle('ended', !this.remote.connected)
    }
    const state = this.remote
      ? span('dot ' + (this.remote.connected ? 'online' : 'offlineDot'))
      : icon(this.connecting ? LoaderCircle : transports[this.connection.transport][1], 16)
    this.tab.replaceChildren(
      state,
      span('truncate', label),
      btn('Minimize tab', Minus, () => minimizeTab(this), 'icon tabMinus'),
      btn('Close tab', X, () => closeTab(this)),
    )
    this.tab.classList.toggle('active', this === active)
    this.tab.classList.toggle('filesLost', this.drop && !!this.remote?.connected)
    const scheme = this.profile.options?.palette
    this.tab.style.setProperty(
      '--tab-color',
      scheme ? resolveTheme(scheme).accent : 'var(--accent)',
    )
    this.identity.style.setProperty(
      '--tab-color',
      scheme ? resolveTheme(scheme).accent : 'var(--accent)',
    )
  }
  details() {
    return this.events.show(
      this.profile,
      this.meter,
      this.fingerprint,
      async () => this.remote?.recover(),
      () => this.reconnect(),
      () => this.buildProfile(true),
    )
  }
  phase(label: string) {
    this.events.record(label)
    this.phaseLabel.textContent = label
  }
  ring() {
    this.tab.classList.add('bell')
    setTimeout(() => this.tab.classList.remove('bell'), 1600)
  }
  async reconnect(edit = false, prompt = false) {
    if (!tabs.includes(this) || !this.remote || this.remote.connected || this.connecting) return
    const profile = this.profile
    const needsEntry =
      edit ||
      profile.options?.proxyAuth ||
      this.needsSecret ||
      (profile.auth === 'password' && !hasPassword(profile)) ||
      profile.auth === 'interactive' ||
      ['serial', 'local', 'rdp'].includes(kind(profile))
    let tab: Tab = this
    if (this.remote.docs.size || busyJobs(this.session) || this.remote.hasBlocks) {
      tab = newTab(profile)
      toast('Kept the previous tab with your files or command blocks.')
    } else {
      if (this.session) post('disconnect', { session: this.session })
      this.session = ''
      this.remote.dispose()
      this.remote = undefined
      this.meter = undefined
      this.identity.remove()
      this.page.append(this.setup)
      this.files = false
      this.secret.value = ''
      this.error.hidden = true
      this.showSecret(false)
      this.render()
      select(this)
    }
    const saved = profiles.find((p) => p.id === profile.id)
    if (prompt) tab.showLogin()
    else if (edit) tab.showDetails()
    else if (tab.loginRejected || (saved && opening(saved) === 'prompt') ||
             profile.options?.loginMode === 'review' || profile.auth === 'interactive') {
      if (saved && !tab.accountEdited && saved.user === profile.user && saved.auth === profile.auth &&
          saved.options?.loginMode !== profile.options?.loginMode) {
        tab.loginMode = saved.options?.loginMode ?? 'inherit'
      }
      tab.syncPassword()
      tab.showLogin()
    } else if (!needsEntry) {
      const unchanged = saved && saved.user === profile.user && saved.auth === profile.auth &&
        saved.host === profile.host && saved.port === profile.port && sameRoute(saved, profile)
      await tab.start(!!unchanged && secure(kind(profile)))
    } else if (tab.method === 'password' || tab.needsSecret) tab.secret.focus()
  }
  ended(reason: string, review: boolean) {
    logEvent('security', 'Session ended: ' + reason, this.profile, !review)
    if (review) {
      this.loginRejected = true
      this.loginMode = 'review'
      this.editedMode = false
      run(async () => {
        profiles = await call<Profile[]>('loginProfiles')
        await syncLogins()
      })
    }
    this.remote?.end(reason)
  }
  fileEnded(reason: string) {
    if (!this.remote?.connected) return
    this.drop = true
    this.result = undefined
    this.events.record('SFTP disconnected. SSH terminal retained.', true)
    this.remote.loseFiles(reason)
    this.render()
  }
  private finishFiles() {
    if (
      !this.result ||
      !this.remote?.connected ||
      this.drop ||
      !fileMode(this.connection.transport)
    )
      return
    const info = this.result
    this.result = undefined
    this.drop = !info.home
    this.events.record(info.home ? 'SFTP ready' : 'SFTP unavailable', !info.home)
    this.remote.setFiles(info.home, info.fileError)
    this.render()
  }
  private async repairFiles() {
    if (!this.remote?.connected || this.connection.transport !== 'ssh' || this.remote.files) return
    const session = this.session
    this.drop = false
    this.events.record('Requested a new file channel')
    try {
      const info = await call<{ home: string }>('retryFiles', { session })
      if (session !== this.session || !this.remote?.connected || this.drop) return
      this.result = info
      this.finishFiles()
      toast('SFTP reconnected')
    } catch (e) {
      if (session !== this.session || !this.remote?.connected) return
      this.drop = true
      this.render()
      this.events.record('File channel could not reconnect', true)
      throw e
    }
  }
  busy(value: boolean) {
    this.connecting = value
    clearInterval(this.timer)
    this.progress.hidden = !value
    if (value) {
      this.since = performance.now()
      this.elapsed.textContent = '0 s'
      this.timer = window.setInterval(
        () =>
          (this.elapsed.textContent = Math.floor((performance.now() - this.since) / 1000) + ' s'),
        500,
      )
    }
    this.form.querySelectorAll('input,button,select,textarea').forEach((n) => {
      ;(n as HTMLButtonElement).disabled = value
    })
    if (!value) this.syncPassword()
    this.connect.disabled = false
    if (!value && ['serial', 'local'].includes(this.connection.transport)) this.port.disabled = true
    this.connect.replaceChildren(
      value ? 'Cancel' : 'Connect',
      icon(value ? LoaderCircle : ArrowRight),
    )
    if (!value) this.connection.resetButton()
    this.connect.classList.toggle('waiting', value)
    this.connect.onclick = (e) => {
      e.preventDefault()
      if (this.connecting) this.cancel()
      else this.form.requestSubmit()
    }
    this.render()
    status()
  }
  cancel() {
    if (this.session) post('disconnect', { session: this.session })
    this.session = ''
    this.error.hidden = true
    this.verdict?.(false)
    this.events.record('Connection canceled', true)
    this.secret.value = ''
    this.showSecret(false)
    this.busy(false)
  }
  private verdict?: (ok: boolean) => void
  private async check(session: string, profile: Profile) {
    const probe = await call<{
      pin: Pin; old?: Pin; endpoint: string; state: string
      jump?: { endpoint: string; pin: Pin; old?: Pin }; jumpState: string
    }>('probe', {
      session,
      profile,
    })
    if (session !== this.session) {
      post('disconnect', { session })
      return false
    }
    if (probe.state === 'trusted' && (!probe.jump || probe.jumpState === 'trusted')) {
      this.events.record('Host key matched')
      logEvent('access', 'Host key matched', this.profile)
      return true
    }
    const changed = probe.state === 'changed' || probe.jumpState === 'changed'
    if (changed) {
      this.events.record('Host key mismatch. Sign-in stopped.', true)
      logEvent('security', 'Host key changed. Sign-in stopped.', this.profile, false)
    } else this.phase('Waiting for fingerprint review')
    const row = (name: string, pin: Pin) =>
      div('grow', el('b', '', name + ' · ' + pin.algorithm), el('code', 'block', pin.fingerprint))
    const content = div(
      'verify' + (changed ? ' changedKey' : ''),
      el(
        'b',
        '',
        changed
          ? 'Host key changed · Connection stopped'
          : 'Verify server identity · ' + probe.endpoint,
      ),
      span(
        '',
        changed
          ? 'Contact the administrator before trusting any replacement.'
          : 'Check this fingerprint through a trusted channel before connecting.',
      ),
      div(
        changed ? 'formGrid' : '',
        ...(probe.state === 'changed' && probe.old ? [row('Previous', probe.old)] : []),
        row('Received', probe.pin),
        ...(probe.jumpState === 'changed' && probe.jump?.old ? [row('Previous jump host', probe.jump.old)] : []),
        ...(probe.jump ? [row('Jump host ' + probe.jump.endpoint, probe.jump.pin)] : []),
      ),
    )
    this.error.replaceChildren(content)
    this.error.hidden = false
    content.scrollIntoView({ block: 'nearest' })
    if (changed) {
      this.secret.value = ''
      return false
    }
    const ok = await new Promise<boolean>((resolve) => {
      this.verdict = resolve
      content.append(
        div(
          'row',
          btn(
            'Trust and connect',
            ShieldCheck,
            () => resolve(true),
            'primary',
            'Trust and connect',
          ),
          btn('Reject', X, () => resolve(false), 'secondary', 'Reject'),
        ),
      )
      content.scrollIntoView({ block: 'nearest' })
    })
    this.verdict = undefined
    if (this.session !== session) return false
    this.events.record(ok ? 'Host key approved' : 'Host key rejected', !ok)
    logEvent('security', ok ? 'Host key approved' : 'Host key rejected', this.profile, ok)
    if (!ok) this.secret.value = ''
    this.error.hidden = true
    return ok
  }
  async start(automatic = false, tabPassword = false, fromTerminalLogin = false) {
    if (this.connecting || this.remote || !this.valid(true)) return
    if (!fromTerminalLogin) this.loginOffer = undefined
    const profile = this.profile
    this.pendingStart =
      ['ssh', 'terminal'].includes(kind(profile)) && profile.auth !== 'interactive'
        ? (profile.options?.startCommand || '').trim()
        : ''
    const remember = this.wantsSave
    const loginSetup = !!profile.user && secure(kind(profile)) && this.editedMode
    const saving = remember || loginSetup
    if (saving) {
      if (loginSetup && !profile.name) profile.name = readable(profile)
      if (!profile.name && !(await nameSession(profile, remember))) return
      if (!(await this.approveLoginChange(profile))) return
      if (!this.matchesDraft(profile, remember)) return
    }
    const session = (this.session = crypto.randomUUID())
    this.result = undefined
    this.drop = false
    this.fingerprint = ''
    this.events.latency = undefined
    this.busy(true)
    this.phase(
      secure(this.connection.transport)
        ? 'Checking SSH host key'
        : 'Opening ' + transports[this.connection.transport][3],
    )
    try {
      const transport = this.connection.transport
      const networkProfile = this.buildProfile(true)
      if ((secure(transport) && !(await this.check(session, networkProfile))) || session !== this.session) {
        post('disconnect', { session })
        return
      }
      // For sessions with SFTP we have a positive authentication signal before saving.
      const deferSave = saving && fileMode(transport)
      if (saving && !deferSave) await this.saveDetails(profile, remember)
      if (session !== this.session) return
      if (secure(transport))
        this.phase(
          transport === 'ssh' && profile.auth !== 'interactive'
            ? 'Checking sign-in and opening SFTP'
            : 'Starting OpenSSH',
        )
      this.needsSecret = !!this.secret.value
      const rememberAfterSignIn = deferSave && remember ? this.secret.value : ''
      const promise = call<{ home: string; fileError: string }>('connect', {
        profile: networkProfile,
        session,
        verified: true,
        tabPassword,
        automatic,
        limitAgent: prefs.limitAgent,
        useSaved: secure(transport) && !this.secret.value && hasPassword(this.profile),
        secret: secure(transport) ? this.secret.value : '',
      })
      this.secret.value = ''
      this.showSecret(false)
      const info = await promise
      if (session !== this.session) {
        post('disconnect', { session })
        return
      }
      this.loginRejected = false
      if (deferSave && !info.fileError) {
        try {
          await this.saveDetails(profile, remember, rememberAfterSignIn)
          if (remember) this.needsSecret = !hasPassword(this.profile)
        } catch (error) {
          fail(error)
        }
        if (session !== this.session) return
      }
      if (deferSave && info.fileError)
        toast('The file channel was unavailable. Sign-in settings were not saved.', true)
      if (transport === 'rdp') {
        this.session = ''
        toast('Opened Windows Remote Desktop')
        return
      }
      if (fileMode(transport)) {
        this.result = info
        this.finishFiles()
      }
    } catch (e) {
      if (session !== this.session) return
      post('disconnect', { session })
      this.session = ''
      this.events.record('Connection could not open', true)
      if (this.remote) (this.remote as Remote).end(String(e))
      else {
        const message = e instanceof Error ? e.message : String(e)
        logEvent('security', 'Connection failed: ' + message, profile, false)
        if (
          /too many authentication attempts|SSH sign-in was refused|Saved sign-in changed or paused/i.test(
            message,
          )
        ) {
          this.loginRejected = true
          if (/Automatic sign-in paused|Saved sign-in changed or paused/i.test(message)) {
            this.loginMode = 'review'
            this.editedMode = false
            profiles = await call<Profile[]>('loginProfiles')
            await syncLogins()
          }
          this.syncPassword()
        }
        if (profile.auth === 'agent' && message.includes('SSH sign-in was refused')) {
          this.problem('No SSH key was accepted for ' + readable(profile) +
            '. Select Password to type a password, or Private key to choose a key file.' +
            (message.includes('Automatic sign-in paused') ? ' Automatic sign-in paused.' : ''))
        } else this.problem(message)
      }
    } finally {
      if (this.session === session || !this.session) this.busy(false)
    }
  }
  async baud() {
    if (!this.remote?.connected || this.connection.transport !== 'serial') return
    const { f, node } = baudInput(this.profile.options!.baud)
    if (
      !(await panel(
        'Change serial speed',
        div(
          'dialogBody',
          node,
          span(
            'muted',
            'Changes the open port immediately. Match the device speed to keep the console readable. Saved profiles stay unchanged.',
          ),
        ),
        'Apply speed',
        false,
        { validate: () => f.reportValidity() },
      ))
    )
      return
    const applied = await call<number>('baud', { session: this.session, baud: Number(f.value) })
    this.connection.speedChanged(applied)
    this.render()
    if (this.meter) this.meter.profile = this.profile
    status()
    toast('Serial port set to ' + applied + ' baud')
  }
  mount(fingerprint: string) {
    if (this.remote) return
    this.fingerprint = fingerprint
    this.events.record(
      this.connection.transport === 'sftp' ? 'File session opened' : this.connection.transport === 'vnc' ? 'VNC session opened' : 'Terminal opened',
    )
    logEvent('access', 'Connected', this.profile)
    this.setup.remove()
    this.meter = new Activity(
      this.session,
      this.profile,
      () => select(this),
      () => duplicate(this),
    )
    this.meter.interval = prefs.monitorEvery
    this.meter.limit = prefs.monitorLimit
    this.remote = new Remote(
      this.session,
      prefs,
      readable(this.profile),
      () => {
        select(this)
        collapsed = false
        this.files = true
        side()
      },
      status,
      () => closeTab(this),
      () => this.reconnect(),
      this.meter,
      () => showFleet(this, true),
      () => this.baud(),
      () => this.details(),
      () => this.repairFiles(),
      () => this.ring(),
      secure(this.connection.transport) ? () => this.reconnect(true, true) : undefined,
      () => typeSavedPasswordFor(this),
      (text: string) => broadcastTo(this, text),
    )
    this.files =
      this.connection.transport === 'sftp' ||
      (prefs.fileSidebar && fileMode(this.connection.transport))
    this.page.append(this.identity, this.remote.node)
    this.render()
    if (active === this) side()
    this.remote.mount()
    this.offerLoginSave()
    this.finishFiles()
    status()
  }
  // Runs the optional post-login command once the shell starts producing output.
  afterData() {
    if (!this.pendingStart || !this.session) return
    const command = this.pendingStart
    this.pendingStart = ''
    window.setTimeout(() => {
      if (this.remote?.connected && this.session)
        post('input', { session: this.session, text: command + '\r' })
    }, 350)
  }
  terminalLoginAvailable() {
    return (
      ['ssh', 'terminal'].includes(this.connection.transport) &&
      (this.method === 'password' || this.method === 'interactive') &&
      !this.user.value.trim()
    )
  }
  private async submit() {
    if (this.connecting || this.remote) return
    if (this.terminalLoginAvailable()) return this.terminalLogin()
    return this.start()
  }
  // A host and port are enough to connect. The username and password are typed at a
  // terminal prompt in the tab, like a classic SSH client.
  async terminalLogin() {
    if (this.connecting || this.remote || this.loginTerm) return
    const host = this.host.value.trim().replace(/^\[(.+)\]$/, '$1')
    const port = Number(this.port.value)
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      this.error.hidden = true
      this.form.reportValidity()
      this.problem('Enter a hostname or IP address and a port between 1 and 65535.')
      return
    }
    const term = new XTerm({
      fontFamily: fontStack(prefs),
      fontSize: prefs.fontSize,
      cursorBlink: prefs.blink,
      cursorStyle: prefs.cursor,
      allowTransparency: false,
      theme: terminalPalette(resolveTheme(this.profile.options?.palette || prefs.theme)),
      disableStdin: false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const box = div('termLogin')
    this.loginTerm = term
    this.loginTermBox = box
    this.page.append(box)
    this.setup.hidden = true
    term.open(box)
    try {
      fit.fit()
    } catch {
      /* the box is measured again on the next frame */
    }
    term.focus()
    term.write('MoonTerm SSH  \u00b7  ' + host + ':' + port + '\r\n\r\n')
    term.write('login as: ')
    let stage: 'user' | 'pass' = 'user'
    let user = ''
    let pass = ''
    let closed = false
    const finish = async (cancel: boolean) => {
      if (closed) return
      closed = true
      term.dispose()
      box.remove()
      this.loginTerm = undefined
      this.loginTermBox = undefined
      this.setup.hidden = false
      if (cancel || !user || !pass) {
        this.host.focus()
        return
      }
      this.setAuth('password')
      this.user.value = user
      this.secret.value = pass
      this.editedMode = false
      this.loginRejected = false
      this.loginOffer = { user, secret: pass }
      await this.start(false, false, true)
    }
    term.onData((text) => {
      if (closed) return
      for (const ch of text) {
        if (ch === '\x03') {
          term.write('^C\r\n')
          finish(true)
          return
        }
        if (stage === 'user') {
          if (ch === '\r' || ch === '\n') {
            if (!user) continue
            term.write('\r\n')
            stage = 'pass'
            term.write(user + '@' + host + "'s password: ")
            continue
          }
          if (ch === '\x7f' || ch === '\b') {
            if (user) {
              user = user.slice(0, -1)
              term.write('\b \b')
            }
            continue
          }
          if (ch < ' ') continue
          user += ch
          term.write(ch)
        } else {
          if (ch === '\r' || ch === '\n') {
            term.write('\r\n')
            finish(false)
            return
          }
          if (ch === '\x7f' || ch === '\b') {
            if (pass) pass = pass.slice(0, -1)
            continue
          }
          if (ch < ' ') continue
          pass += ch
        }
      }
    })
    window.setTimeout(() => {
      if (this.loginTerm === term) {
        try {
          fit.fit()
        } catch {
          /* ignore */
        }
        term.focus()
      }
    }, 60)
  }
  private offerLoginSave() {
    const offer = this.loginOffer
    this.loginOffer = undefined
    if (!offer || !this.remote) return
    const bar = div(
      'saveLoginBar',
      icon(ShieldCheck, 16),
      span(
        'grow',
        'Save login for ' +
          offer.user +
          '@' +
          this.host.value.trim() +
          '? It is stored with RSA and AES encryption for this Windows account only.',
      ),
      btn(
        'Save login',
        ShieldCheck,
        async () => {
          bar.remove()
          try {
            const profile: Profile = { ...this.profile, user: offer.user, auth: 'password' }
            profiles = await call<Profile[]>('saveProfile', {
              profile,
              remember: true,
              secret: offer.secret,
            })
            await syncLogins()
            toast('Login saved. Only this Windows account can decrypt it.')
            logEvent('access', 'Login saved (encrypted)', profile)
          } catch (e) {
            toast(e instanceof Error ? e.message : String(e), true)
          }
        },
        'small primary',
        'Save login',
      ),
      btn('Not now', X, () => bar.remove(), 'small', 'Not now'),
    )
    this.remote.node.prepend(bar)
  }
}
function markMinimized(tab: Tab, value: boolean) {
  if (!value) tab.otherLayout = false
  tab.minimized = value
  tab.tab.hidden = value
  if (value) {
    tab.page.hidden = true
    const name = tab.name || tab.profile.host || 'New session'
    const b = btn(
      'Restore tab ' + name,
      Terminal,
      () => select(tab),
      'restoreChip restoreSession',
      name,
    )
    tab.restoreButton?.remove()
    tab.restoreButton = b
    $('#shelf').append(b)
  } else {
    tab.restoreButton?.remove()
    tab.restoreButton = undefined
  }
  layoutShelf()
}
function noTabs() {
  if (!tabs.length) return newTab()
  active = tabs[0]
  grid = []
  partner = expanded = undefined
  $('#pages').className = 'noVisibleTabs'
  $('#noTabs').hidden = false
  for (const t of tabs) {
    t.page.hidden = true
    t.tab.classList.remove('active', 'partner')
    t.page.classList.remove('focused')
  }
  refreshDividers()
  side()
  status()
}
function minimizeTab(tab: Tab) {
  if (tab.minimized) return
  const current = tab === active
  const fallback = tab === partner ? active : partner
  if (current || tab === partner) partner = undefined
  if (tab === expanded) expanded = undefined
  grid = grid.filter((t) => t !== tab)
  const next =
    (!current ? active : undefined) ||
    fallback ||
    grid[0] ||
    tabs.find((t) => t !== tab && !t.minimized)
  if (grid.length < 2) {
    grid = []
    if (!partner) expanded = undefined
  }
  markMinimized(tab, true)
  if (next) select(next, current)
  else noTabs()
}
function showOnlyTab(tab: Tab) {
  select(tab)
  return toolWindow(null)
}
function includeTab(tab: Tab) {
  if (active.minimized) return select(tab)
  if (tab.minimized) markMinimized(tab, false)
  expanded = undefined
  const set = grid.length ? [...grid] : partner ? [active, partner] : [active]
  if (set.includes(tab)) {
    if (set.length === 1) return
    set.splice(set.indexOf(tab), 1)
  } else if (set.length === 4) {
    toast('Four panes are already visible. Ctrl+click a tiled tab to remove it.')
    return
  } else set.push(tab)
  partner = undefined
  grid = set.length > 1 ? set : []
  select(set.includes(tab) ? tab : set.includes(active) ? active : set[0])
}
function maximize(tab: Tab) {
  if (!grid.length && !partner) return select(tab)
  if (expanded === tab) expanded = undefined
  else expanded = tab
  select(tab)
}
function duplicate(tab: Tab) {
  const p = tab.profile
  newTab({
    ...p,
    id: crypto.randomUUID(),
    options: p.options
      ? { ...p.options, loginMode: p.user ? 'ask' : 'inherit' }
      : undefined,
  })
}
function showFleet(tab = active, start = false) {
  if (start && tab.meter?.canWatch && !tab.meter.watching) tab.meter.begin()
  openFleet(tab.session, () => select(active))
  side()
}
function togglePC() {
  if (pcOpen()) select(active)
  else {
    openFleet(active.session, () => select(active), true)
    side()
  }
}
function toggleFleet() {
  if (fleetOpen() && !pcOpen()) select(active)
  else showFleet()
}
function newTab(profile?: Profile) {
  const tab = new Tab(profile)
  tabs.push(tab)
  $('#tabs').append(tab.tab)
  $('#pages').append(tab.page)
  select(tab)
  return tab
}
function select(tab: Tab, focus = true) {
  $('#noTabs').hidden = true
  if (tab.minimized) markMinimized(tab, false)
  leaveFleet()
  if (tab !== expanded) expanded = undefined
  if (grid.length && !grid.includes(tab)) {
    if (grid.length < 4) grid.push(tab)
    else grid[Math.max(0, grid.indexOf(active))] = tab
  }
  if (tab === partner && tab !== active) partner = active
  if (tab === partner) partner = undefined

  active = tab
  for (const t of tabs) {
    t.page.hidden = expanded
      ? tab !== t
      : grid.length
        ? !grid.includes(t)
        : t !== tab && t !== partner
    t.page.classList.toggle('focused', t === tab)
    t.expand.replaceChildren(icon(expanded === t ? Minimize2 : Maximize2, 14))
    t.tab.classList.toggle('partner', t === partner || (t !== tab && grid.includes(t)))
    t.tab.classList.toggle('active', t === tab)
  }
  $('#pages').className = expanded
    ? 'expanded'
    : grid.length
      ? 'split tile tile' + grid.length
      : partner
        ? 'split ' + split
        : ''
  refreshDividers()
  tab.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  side()
  status()
  if (!focus) return
  if (tab.remote) tab.remote.focus()
  else if (tab.showingLogin) tab.focusLogin()
  else if (tab.name && secure(tab.connection.transport) && !tab.user.value) tab.user.focus()
  else if (tab.name && secure(tab.connection.transport) && !tab.secret.closest('[hidden]'))
    tab.secret.focus()
  else if (tab.connection.transport === 'serial')
    tab.form.querySelector<HTMLInputElement>('[aria-label="COM port"]')?.focus()
  else if (tab.connection.transport === 'local') tab.connect.focus()
  else tab.host.focus()
}
async function closeTab(tab: Tab) {
  const remote = tab.remote
  if (remote?.connected || remote?.dirty || busyJobs(tab.session)) {
    const warnings = [
      remote?.dirty ? 'Unsaved file changes will be lost.' : '',
      busyJobs(tab.session) ? 'Active file transfers will stop.' : '',
      remote?.connected ? 'This closes the session for ' + readable(tab.profile) + '.' : '',
    ].filter(Boolean)
    if (!(await confirmAction('Close session?', warnings.join('\n'), 'Close session', true))) return
  }
  if (!tabs.includes(tab)) return
  if (expanded === tab || partner === tab) expanded = undefined
  if (tab === partner || tab === active) partner = undefined
  grid = grid.filter((t) => t !== tab)
  if (grid.length < 2) {
    grid = []
    expanded = undefined
  }
  if (tab.session) tab.cancel()
  tab.session = ''
  remote?.dispose()
  tab.page.remove()
  tab.tab.remove()
  tab.restoreButton?.remove()
  layoutShelf()
  const i = tabs.indexOf(tab)
  tabs.splice(i, 1)
  if (!tabs.length) newTab()
  else {
    const next =
      tab !== active && !active.minimized
        ? active
        : grid[0] || [...tabs.slice(i), ...tabs.slice(0, i)].find((t) => !t.minimized)
    if (next) select(next)
    else noTabs()
  }
}
async function askOnOpen(p: Profile) {
  if (!p.options) return
  profiles = await call('askLogin', { profile: p })
  await syncLogins()
  toast('This session will ask before signing in. Your saved password is unchanged.')
}
// Network activity starts only for an explicit selection of a single saved session.
// Restoring a layout, importing, opening groups and duplicating tabs use newTab() directly.
async function openSaved(id: string, action: 'open' | 'new' | 'edit' | 'prompt' = 'open') {
  const p = profiles.find((profile) => profile.id === id)
  if (!p) return
  const ssh = secure(kind(p))
  const behavior = action === 'edit' || action === 'prompt' ? action : opening(p)
  const canReuse = action === 'open' && ssh && behavior !== 'edit'
  let prompt: Tab | undefined
  if (canReuse) {
    // A changed username or sign-in method belongs to this draft, even when
    // it no longer matches the account stored under the same profile ID.
    const draft = tabs.find(t => t.profileId === id && t.accountEdited && !t.remote &&
      !t.connecting && t.profile.host === p.host && t.profile.port === p.port && sameRoute(t.profile, p))
    if (draft) {
      select(draft)
      draft.focusLogin()
      return
    }
    const matching = tabs.filter((t) => {
      if (t.profileId !== id) return false
      const current = t.profile
      if (!sameRoute(current, p)) return false
      if (
        t.showingLogin &&
        !t.remote &&
        (!p.user || t.loginRejected || (behavior !== 'connect' && current.user === p.user)) &&
        current.host.toLowerCase() === p.host.toLowerCase() &&
        current.port === p.port &&
        kind(current) === kind(p)
      )
        return true
      return (
        current.host.toLowerCase() === p.host.toLowerCase() &&
        current.port === p.port &&
        current.user === p.user &&
        kind(current) === kind(p) &&
        current.auth === p.auth &&
        current.key === p.key
      )
    })
    // Refocus an in-flight request or a live session, even after a rapid double click.
    const current = matching.find((t) => t.connecting || t.remote?.connected)
    if (current) {
      select(current)
      return
    }
    prompt = matching.find((t) => t.showingLogin && !t.remote)
    if (prompt) {
      select(prompt)
      if (
        !p.user ||
        prompt.secret.value ||
        prompt.loginRejected ||
        (prompt.profile.options?.loginMode ?? 'inherit') !== (p.options?.loginMode ?? 'inherit') ||
        behavior !== 'connect'
      )
        return
    }
  }
  const reuseBlank =
    action !== 'new' &&
    !fleetOpen() &&
    !active.minimized &&
    active.connection.transport === 'ssh' &&
    !active.remote &&
    !active.connecting &&
    !active.host.value &&
    !active.user.value &&
    !active.secret.value &&
    !active.key.value &&
    !active.profile.options?.proxy &&
    !active.name
  const tab = prompt ?? (reuseBlank ? active : newTab(p))
  if (!prompt && reuseBlank) {
    tab.fill(p)
    select(tab)
  }
  if (!ssh || behavior === 'edit') return
  if (!prompt && behavior !== 'connect' && p.options?.loginMode !== 'auto' && p.auth !== 'agent')
    tab.setAuth('agent')
  tab.showLogin()
  if (p.options?.proxyAuth || behavior !== 'connect' || !p.user.trim()) return
  if (p.auth === 'password' && !hasPassword(p)) return
  if (p.auth === 'key' && (!p.key || /\.ppk$/i.test(p.key))) {
    tab.valid(true)
    return
  }
  await tab.start(true)
}
function savedList() {
  const q = search.value.trim().toLowerCase()
  if (lastQuery !== q) {
    foldedSearchGroups.clear()
    lastQuery = q
  }
  const folds = q ? foldedSearchGroups : foldedGroups
  const words = q.split(/\s+/)
  const matchesSearch = (...fields: string[]) => {
    if (!q) return true
    const text = fields.join(' ').toLowerCase()
    return words.every((word) => text.includes(word))
  }
  pinFilter.hidden = viewTabs
  pinFilter.ariaPressed = String(pinnedOnly)
  pinFilter.title = pinFilter.ariaLabel = pinnedOnly
    ? 'Show all sessions'
    : 'Show pinned sessions only'
  library.classList.toggle('active', !viewTabs)
  opened.classList.toggle('active', viewTabs)
  library.setAttribute('aria-pressed', String(!viewTabs))
  opened.setAttribute('aria-pressed', String(viewTabs))
  search.placeholder = viewTabs ? 'Find an open tab' : 'Search sessions'
  search.ariaLabel = search.placeholder
  tally.textContent = String(profiles.length)
  tabCount.textContent = String(tabs.length)
  if (viewTabs) {
    saved.replaceChildren()
    for (const [i, t] of tabs.entries()) {
      const name = t.name || t.profile.host || 'New session'
      const endpoint = t.profile.host ? readable(t.profile) : transports[t.connection.transport][3]

      const status = t.minimized
        ? 'Minimized'
        : t.remote
          ? t.remote.connected
            ? 'Open'
            : 'Ended'
          : t.connecting
            ? 'Connecting'
            : 'Draft'
      if (!matchesSearch(name, endpoint, status, t.profile.options?.group || '')) continue
      const b = btn('Focus ' + name, null, () => select(t), 'profileBtn')
      b.append(
        span('numberKey', String(i + 1)),
        div('grow', div('truncate', name), div('muted truncate', status + ' · ' + endpoint)),
      )
      const action = btn('Tab options', Ellipsis, () =>
        t.tab.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: action.getBoundingClientRect().right,
            clientY: action.getBoundingClientRect().top,
          }),
        ),
      )
      saved.append(
        div(
          'profile openRow' +
            (active === t ? ' selected' : '') +
            (t.remote?.connected ? ' running' : ''),
          b,
          action,
        ),
      )
    }
    tabCount.textContent = String(saved.children.length)
    if (!saved.children.length) saved.append(div('empty', 'No matching tabs'))
    return
  }
  const shown = profiles
    .filter(
      (p) =>
        (!pinnedOnly || p.options?.favorite) &&
        matchesSearch(
          p.name,
          p.host,
          p.user,
          String(p.port),
          p.options?.group || '',
          transports[kind(p)][3],
        ),
    )
    .sort(
      (a, b) =>
        Number(!!b.options?.favorite) - Number(!!a.options?.favorite) ||
        (a.options?.group || '').localeCompare(b.options?.group || '') ||
        a.name.localeCompare(b.name),
    )
  tally.textContent = String(shown.length)
  saved.replaceChildren()
  if (!shown.length) {
    saved.append(
      div(
        'empty',
        div('emptySign', icon(Bookmark, 22)),
        el(
          'b',
          '',
          pinnedOnly ? 'No matching pins' : q ? 'No matching sessions' : 'No saved sessions',
        ),
        span(
          'muted',
          pinnedOnly
            ? 'Clear the star filter to see all sessions.'
            : q
              ? 'Try a different search.'
              : 'Save a connection to keep it here.',
        ),
        ...(q || pinnedOnly
          ? [btn('Clear filters', X, () => {
              pinnedOnly = false
              search.value = ''
              savedList()
              search.focus()
            }, 'small emptyImport', 'Clear filters')]
          : []),
      ),
    )
  }
  const online = new Set(tabs.filter((t) => t.remote?.connected).map((t) => t.profileId))
  const sections = new Map<string, Profile[]>()
  for (const p of shown) {
    const key = p.options?.favorite ? '*Pinned' : '-' + (p.options?.group || 'Ungrouped')
    if (!sections.has(key)) sections.set(key, [])
    sections.get(key)!.push(p)
  }
  for (const [section, matches] of sections) {
    const group = section.slice(1)
    const groupBtn = btn(
      'Toggle ' + group,
      folds.has(section) ? ChevronRight : ChevronDown,
      () => {
        if (folds.has(section)) folds.delete(section)
        else folds.add(section)
        savedList()
      },
      'groupToggle grow',
      group,
    )
    groupBtn.ariaExpanded = String(!folds.has(section))
    const head = div('savedGroup', groupBtn, span('muted', String(matches.length)))
    if (matches.length > 1)
      head.append(
        btn('Open group in disconnected tabs', PanelsTopLeft, () => {
          for (const p of matches) newTab(p)
        }),
      )
    saved.append(head)
    if (folds.has(section)) continue
    for (const profile of matches) {
      const open = () => openSaved(profile.id)
      const remove = async () => {
        if (
          !(await confirmAction(
            'Remove saved session?',
            'Remove ' +
              profile.name +
              ' from this PC? Open tabs and verified host keys will stay in place.',
            'Remove',
            true,
          ))
        )
          return
        profiles = await call('deleteProfile', { profile })
        await syncLogins()
      }
      const more = btn('Session actions', Ellipsis, () =>
        menu(
          more,
          item('Open in new tab', Plus, () => openSaved(profile.id, 'new')),
          ...(secure(kind(profile))
            ? [
                item('Show sign-in', LockKeyhole, () => openSaved(profile.id, 'prompt')),
                ...(profile.user && opening(profile) === 'connect'
                  ? [item('Ask before login', UserRound, () => askOnOpen(profile))]
                  : []),
                item('Edit connection', Settings2, () => openSaved(profile.id, 'edit')),
                item('Edit login', KeyRound, () => savedLogins(profile.id)),
              ]
            : []),
          item('Duplicate as new profile', Copy, () =>
            newTab({
              ...profile,
              id: crypto.randomUUID(),
              name: profile.name + ' copy',
              options: profile.options
                ? { ...profile.options, loginMode: profile.user ? 'ask' : 'inherit' }
                : undefined,
            }),
          ),
          item('Copy address', ClipboardList, () => {
            copy(readable(profile), 'Address copied')
          }),
          item(
            profile.options?.favorite ? 'Unpin session' : 'Pin session',
            profile.options?.favorite ? StarOff : Star,
            async () => {
              profiles = await call('saveProfile', {
                profile: {
                  ...profile,
                  options: { ...profile.options, favorite: !profile.options?.favorite },
                },
              })
              savedList()
            },
          ),
          item('Edit name and group', Pencil, async () => {
            const p = { ...profile }
            if (!(await nameSession(p))) return
            profiles = await call('saveProfile', { profile: p })
            savedList()
          }),
          item('Remove', Trash2, remove, true),
        ),
      )
      const row = div(
        'profile',
        btn(
          'Open ' + profile.name,
          profile.options?.favorite ? Star : transports[kind(profile)][1],
          open,
          'profileBtn',
        ),
        more,
      )
      row
        .querySelector('button')!
        .append(
          div('grow', div('truncate', profile.name), div('truncate muted', readable(profile))),
        )
      if (secure(kind(profile)) && profile.options?.loginMode === 'review') {
        const paused = span('rootState review', 'Review')
        paused.title = 'Automatic login paused after a refusal'
        row.querySelector('button')!.append(paused)
      } else if (
        profile.user &&
        profile.options?.loginMode === 'auto' &&
        (profile.auth !== 'password' || hasPassword(profile))
      ) {
        const mark = span('rootState', 'Auto')
        mark.title = 'Automatic login on click'
        row.querySelector('button')!.append(mark)
      }
      if (hasPassword(profile)) {
        const badge = span('savedIndicator', icon(LockKeyhole, 13))
        badge.title = 'Password saved for this session'
        row.querySelector('button')!.append(badge)
      }
      row.dataset.profile = profile.id
      row.classList.toggle('onlineProfile', online.has(profile.id))
      saved.append(row)
    }
  }
}
let priorTabState = ''
function refreshList() {
  const state = tabs
    .map((t) =>
      [t.profileId, t.name, t.minimized, t.remote?.connected, t.connecting, active === t].join('|'),
    )
    .join(';')
  if (priorTabState !== state) {
    priorTabState = state
    savedList()
  }
}
function side() {
  const t = active
  if (!t) return
  checkBroadcast()
  const switches = $('#sides')
  switches.replaceChildren()
  const displayFiles =
    !t.minimized && !!t.remote && fileMode(t.connection.transport) && !fleetOpen()
  if (displayFiles) {
    switches.append(
      btn(
        'Sessions',
        Server,
        () => {
          t.files = false
          side()
        },
        t.files ? '' : 'active',
        'Sessions',
      ),
      btn(
        'Remote files',
        FolderOpen,
        () => {
          t.files = true
          side()
        },
        t.files ? 'active' : '',
        'Files',
      ),
    )
  }
  $('#left').replaceChildren(displayFiles && t.files && t.remote ? t.remote.filePane : sidebar)
  $('#root').classList.toggle('collapsed', collapsed)
  $('#root').style.setProperty(
    '--width',
    Math.min(Math.max(width, displayFiles && t.files ? 306 : 220), innerWidth * 0.48) + 'px',
  )
}
function status() {
  if (!active) return
  checkBroadcast()
  refreshList()
  const count = tabs.filter((t) => t.remote?.connected).length
  const remote = active.remote
  const stat = active.connecting
    ? 'Connecting…'
    : remote
      ? remote.connected
        ? 'Connected'
        : 'Disconnected'
      : 'Ready'
  footer.replaceChildren(
    span(
      'state',
      span('dot ' + (remote && !remote.connected ? 'offlineDot' : 'online')),
      active.minimized ? 'Minimized' : stat,
    ),
    span('divider'),
  )
  if (remote) {
    const endpoint = readable(active.profile)
    const t = active.connection.transport
    const host =
      t === 'serial'
        ? btn('Change serial speed', Cable, () => active.baud(), 'footerBtn', endpoint)
        : !secure(t)
          ? span('row', icon(transports[t][1], 14), endpoint)
          : btn(
              'View host fingerprint',
              ShieldCheck,
              () =>
                panel(
                  'SSH host key',
                  div('dialogBody', el('b', '', endpoint), el('code', 'block', active.fingerprint)),
                  'Done',
                  false,
                  { cancel: '' },
                ),
              'footerBtn',
              endpoint,
            )
    footer.append(
      host,
      span('spacer'),
      span('liveRate mono'),
      span('divider'),
      span('', t === 'sftp' ? 'SFTP' : t === 'vnc' ? 'VNC' : 'UTF-8'),
      span('divider'),
      span('mono', t === 'sftp' ? count + ' live' : t === 'vnc' ? 'Desktop' : remote.term.cols + ' × ' + remote.term.rows),
    )
    rate()
  } else {
    footer.append(
      span('row', icon(Network, 14), count + ' active ' + (count === 1 ? 'session' : 'sessions')),
      span('spacer'),
      span('', `MoonTerm ${version}`),
    )
  }
}
function rate() {
  for (const t of tabs) {
    const a = t.meter
    if (!a || t.page.hidden || (!partner && !grid.length)) continue
    const h = a.watching && !a.stale && a.linux ? a.host.latest : undefined
    const r = h ? h.rate : a.traffic.latest
    t.paneRate.textContent = !a.connected
      ? 'Closed'
      : a.stale
        ? 'Stale'
        : (h ? 'CPU ' + pct(h.cpu) + '  ' : '') + '↓ ' + speed(r?.rx) + '  ↑ ' + speed(r?.tx)
    t.identity.classList.toggle('alert', !!a.alert)
    t.paneRate.title = h ? 'Linux server interface rates' : 'Session data rates'
  }
  const el = footer.querySelector<HTMLElement>('.liveRate'),
    a = active?.meter
  if (!el || !a) return
  const live = a.watching && a.linux && !a.stale
  const current = live ? a.host.latest?.rate : a.traffic.latest
  el.textContent = a.connected
    ? (live ? 'CPU ' + pct(a.host.latest?.cpu) : 'Session') +
      '   ↓ ' +
      speed(current?.rx) +
      '   ↑ ' +
      speed(current?.tx)
    : 'Session ended'
  el.title = live
    ? [
        'Linux server · all interfaces except loopback',
        'CPU ' + pct(a.host.latest?.cpu),
        'Memory ' + pct(a.host.latest?.memory),
        'Root disk ' + pct(a.host.latest?.disk),
        a.alert,
      ]
        .filter(Boolean)
        .join('\n')
    : 'MoonTerm payload · terminal, blocks and file transfers'
}
onActivity(rate)
async function exit() {
  if (inToolWindow()) await returnWorkspace()
  const dirty = tabs.filter((t) => t.remote?.dirty).length
  const live = tabs.filter((t) => t.remote?.connected || t.connecting).length
  if (runningSetup()) {
    toast('Please wait for ClamAV setup to finish.', true)
    post('exit', { ok: false })
    return
  }
  const ok =
    !(dirty || live || busyJobs() || runningChecks()) ||
    (await confirmAction(
      'Close MoonTerm?',
      [
        live ? 'All ' + live + ' active or connecting session(s) will close.' : '',
        dirty ? 'Unsaved edits will be lost.' : '',
        busyJobs() ? 'File transfers will stop.' : '',
        runningChecks() ? 'File checks will stop.' : '',
      ]
        .filter(Boolean)
        .join('\n'),
      'Close MoonTerm',
      true,
    ))
  if (ok) await flushPanels()
  post('exit', { ok })
}
listen((e) => {
  if (e.kind === 'returnWorkspace') return run(returnWorkspace)
  if (e.kind === 'migrationProgress') return migrationProgress(e)
  if (e.kind === 'aiProgress') return aiProgress(e)
  if (e.kind === 'exit') return run(exit)
  if (e.kind === 'avReport' || e.kind === 'avStage') {
    safetyEvent(e)
    if (e.kind === 'avStage') report(e)
    return
  }
  if (e.kind === 'progress') return report(e)
  if (e.kind === 'noop') return
  const tab = tabs.find((t) => t.session === e.session)
  if (!tab) return
  switch (e.kind) {
    case 'terminal':
      tab.mount(e.fingerprint)
      break
    case 'data':
      tab.remote?.receive(e.bytes)
      tab.afterData()
      break
    case 'fileEnded':
      tab.fileEnded(e.reason)
      break
    case 'ended':
      tab.events.record(e.reason, true)
      tab.ended(e.reason, !!e.review)
      post('disconnect', { session: tab.session })
      tab.render()
      status()
      break
  }
})
function showSearch() {
  switchList(false)
  collapsed = false
  active.files = false
  side()
  search.focus()
  search.select()
}
function toggle() {
  if ($('#root').classList.contains('slim')) {
    $('#root').classList.toggle('sidebarOpen')
    return
  }
  collapsed = !collapsed
  side()
  active.remote?.focus()
}
function cyclePane(direction: number) {
  const panes = tabs.filter((t) => !t.page.hidden)
  const index = panes.indexOf(active)
  if (index < 0 || panes.length < 2) return
  select(panes[(index + direction + panes.length) % panes.length])
}
function tile() {
  if (active.minimized) select(active)
  expanded = undefined
  const current = active
  partner = undefined
  grid = []
  if (tabs.filter((t) => !t.minimized).length === 1) newTab()
  grid = tabs.filter((t) => t !== current && !t.minimized).slice(0, 3)
  grid.push(current)
  grid.sort((a, b) => tabs.indexOf(a) - tabs.indexOf(b))
  select(current)
}
function splitView(direction: string) {
  if (active.minimized) select(active)
  expanded = undefined
  grid = []
  const current = active
  if (partner) {
    split = direction
    select(active)
    return
  }
  const other = tabs.find((t) => t !== current && !t.minimized)
  if (!other) newTab()
  partner = other || current
  split = direction
  select(active)
}
function unsplit() {
  expanded = undefined
  grid = []
  partner = undefined
  select(active)
}
const panelOpeners: Record<string, () => unknown> = {
  zapxHub: openZapx,
  aiHub: assistant,
  migrationHub: migrate,
  loginHub: () => savedLogins(),
  settingsHub: settings,
  themeGallery: gallery,
  avPanel: () => openSafety(),
  jobs: openTransfers,
  shortcuts: help,
}
function applyLayout(layout: Layout, startup = false) {
  if (!layout.profiles?.length) return
  expanded = undefined
  grid = []
  partner = undefined
  const pool = new Set(tabs)
  const selected = layout.profiles.map((profile) => {
    // Reuse a live tab only when it still represents the saved endpoint.
    const match = [...pool].find((t) => {
      const p = t.profile
      return (
        profile.id &&
        p.id === profile.id &&
        kind(p) === kind(profile) &&
        p.host === profile.host &&
        p.port === profile.port &&
        p.user === profile.user &&
        p.name === profile.name
      )
    })
    if (match) {
      pool.delete(match)
      return match
    }
    return newTab({ ...profile, id: profile.id || crypto.randomUUID() })
  })
  // Switching layouts never closes a live connection or discards an editor or draft.
  for (const t of pool) {
    t.otherLayout = true
    if (!t.minimized) markMinimized(t, true)
  }
  // Match the saved pane order even if the user has since dragged the tabs.
  const order = [...selected, ...pool]
  if (order.some((t, i) => t !== tabs[i])) {
    tabs.splice(0, tabs.length, ...order)
    for (const t of tabs) {
      $('#tabs').append(t.tab)
      $('#pages').append(t.page)
    }
  }
  for (const [i, t] of selected.entries()) {
    t.otherLayout = false
    const minimized = layout.minimized?.includes(i) ?? false
    if (t.minimized !== minimized) markMinimized(t, minimized)
  }
  if (layout.sidebar) {
    collapsed = !!layout.sidebar.collapsed
    width = Math.min(540, Math.max(220, layout.sidebar.width || 260))
  }
  const current = selected[layout.index] || selected[0]
  const nearest = !current.minimized ? current : selected.find((t) => !t.minimized)
  grid = (layout.grid || []).map((i) => selected[i]).filter((t) => t && !t.minimized)
  if (grid.length < 2) grid = []
  split = layout.split
  const other = selected[layout.partner]
  partner = other && !other.minimized ? other : undefined
  balance(layout.proportions)
  if (nearest) select(nearest)
  else noTabs()
  if (layout.desk) restorePanels(layout.desk, panelOpeners, startup)
}
async function saveLayout(given?: string, replace = false) {
  const name = (given ?? (await promptName('Save window layout', '', 'Save'))).trim()
  if (!name) return false
  if (name.length > 80) {
    toast('Use a layout name up to 80 characters.', true)
    return false
  }
  const rest = layouts.filter((l) => l.name.toLowerCase() !== name.toLowerCase())
  if (
    !replace &&
    rest.length !== layouts.length &&
    !(await confirmAction('Update layout?', name, 'Update'))
  )
    return false
  const desk = snapshot()
  desk.open = desk.open.filter((k) => Object.hasOwn(panelOpeners, k))
  desk.minimized = desk.minimized.filter((k) => Object.hasOwn(panelOpeners, k))
  const current = tabs.filter((t) => !t.otherLayout)
  const next: Layout = {
    name,
    profiles: current.map((t) => t.profile),
    index: Math.max(0, current.indexOf(active)),
    partner: partner ? current.indexOf(partner) : -1,
    grid: grid.map((t) => current.indexOf(t)),
    proportions: proportions(),
    split,
    minimized: current.flatMap((t, i) => (t.minimized ? [i] : [])),
    sidebar: { width, collapsed },
    desk,
  }
  layouts = await call('layouts', { layouts: [next, ...rest] })
  selectDesk(desk.id)
  toast(
    prefs.startup === 'restore'
      ? 'Saved ' + name + ' · Opens disconnected on launch'
      : 'Saved ' + name,
  )
  return true
}
function workspaces() {
  if (raisePanel('workspaceHub')) return
  const input = field('text', 'Layout name')
  input.ariaLabel = 'Layout name'
  input.maxLength = 80
  const save = btn(
    'Save new layout',
    Plus,
    async () => {
      if (!input.value.trim()) {
        input.focus()
        return
      }
      save.disabled = true
      try {
        if (await saveLayout(input.value)) {
          input.value = ''
          draw()
        }
      } finally {
        save.disabled = false
      }
    },
    'primary',
    'Save as',
  )
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      if (!e.repeat) save.click()
    }
  }
  const list = div('deskList')
  const body = div(
    'dialogBody workspaceHub',
    div(
      'deskIntro',
      icon(LayoutTemplate, 20),
      div(
        'grow',
        el('b', '', 'Save this workspace'),
        el(
          'p',
          'muted',
          'Keep your tabs, splits, sidebar and panel positions. Restored sessions start disconnected.',
        ),
      ),
    ),
    div('deskSave', input, save),
    list,
    el(
      'p',
      'deskHint muted',
      'Switching layouts moves other tabs to the bottom bar. Open connections and unsaved work stay available until you close them.',
    ),
  )
  let close: () => void
  function draw() {
    list.replaceChildren()
    if (!layouts.length)
      list.append(div('deskEmpty', 'No layouts yet. Name your first layout above.'))
    for (const [i, l] of layouts.entries()) {
      const first = i === 0 && prefs.startup === 'restore'
      const n = l.desk?.open.length || 0
      const count = l.profiles.length
      const info = [
        count + ' tab' + (count === 1 ? '' : 's'),
        l.grid?.length ? l.grid.length + ' panes' : l.partner >= 0 ? 'Split' : 'Single pane',
        n + ' tool' + (n === 1 ? '' : 's'),
      ].join('  ·  ')
      const load = btn(
        'Open layout ' + l.name,
        null,
        () => {
          close()
          applyLayout(l)
        },
        'secondary',
        'Open',
      )
      const card = div(
        'deskCard',
        div(
          'deskLine',
          div(
            'grow',
            div(
              'deskName',
              el('b', 'truncate', l.name),
              ...(first ? [span('deskStart', 'On launch')] : []),
            ),
            span('muted', info),
          ),
          load,
        ),
      )
      const actions = div('deskActions')
      const confirm = (remove: boolean) => {
        const yes = btn(
          remove ? 'Remove layout' : 'Update layout',
          null,
          async () => {
            yes.disabled = true
            try {
              if (remove)
                layouts = await call('layouts', { layouts: layouts.filter((x) => x !== l) })
              else await saveLayout(l.name, true)
              draw()
            } finally {
              yes.disabled = false
            }
          },
          remove ? 'danger' : 'primary',
          remove ? 'Remove' : 'Update',
        )
        actions.replaceChildren(
          span('grow', remove ? 'Remove saved layout?' : 'Replace with the current workspace?'),
          btn('Keep layout', null, draw, 'small', 'Cancel'),
          yes,
        )
      }
      actions.append(
        btn('Update ' + l.name, RotateCw, () => confirm(false), 'small', 'Update'),
        btn(
          'Rename ' + l.name,
          Pencil,
          async () => {
            const name = (await promptName('Rename layout', l.name, 'Rename')).trim()
            if (!name || name === l.name) return
            if (
              name.length > 80 ||
              layouts.some(
                (other) => other !== l && other.name.toLowerCase() === name.toLowerCase(),
              )
            )
              return toast('Choose a unique name up to 80 characters.', true)
            layouts = await call('layouts', {
              layouts: layouts.map((x) => (x === l ? { ...x, name } : x)),
            })
            draw()
          },
          'small',
          'Rename',
        ),
        btn(
          first ? 'Start with a new session' : 'Use ' + l.name + ' on launch',
          Star,
          async () => {
            if (!first)
              layouts = await call('layouts', { layouts: [l, ...layouts.filter((x) => x !== l)] })
            await patchPrefs({ startup: first ? 'blank' : 'restore' })
            draw()
          },
          'small',
          first ? 'Start blank' : 'Use on launch',
        ),
        span('spacer'),
        btn('Remove ' + l.name, Trash2, () => confirm(true)),
      )
      card.append(actions)
      list.append(card)
    }
  }
  draw()
  return panel('Workspace layouts', body, 'Done', false, {
    cancel: '',
    search: true,
    bindClose: (fn) => {
      close = fn
    },
  })
}
async function snippet(snip?: Snippet) {
  const result = await editSnippet(active.profile.host, snip)
  if (!result) return
  snippets = await call('snippets', {
    snippets: [...snippets.filter((s) => s.id !== result.id), result],
  })
  toast('Snippet saved')
}
async function runSnippet(s: Snippet) {
  const tab = active
  if (tab.connection.transport !== 'ssh' && tab.connection.transport !== 'terminal') {
    toast('Command blocks require a shell over SSH.')
    return
  }
  if (!tab.remote?.connected) {
    toast('Open the target session first.')
    return
  }
  if (s.host && s.host !== tab.profile.host) {
    toast('This snippet belongs to ' + s.host)
    return
  }
  const code = await expand(s)
  if (code) {
    select(tab)
    tab.remote.showBlocks(code)
  }
}
function commands() {
  const actions: Command[] = []
  const add = (label: string, doIt: () => unknown, group = 'Action', key?: string) =>
    actions.push({
      label,
      do: () => {
        if (fleetOpen() && ['Pane', 'File', 'Files'].includes(group)) select(active)
        return doIt()
      },
      group,
      key,
    })
  add('New session', () => newTab(), 'Action', 'Ctrl+Shift+N')
  add('ZapX servers · VPS, dedicated and games', openZapx, 'Connect')
  add('AI assistant · local Qwen, Crowbot, web reader and notebook', assistant, 'AI', 'F6')
  add('Virtual machines · create from ISO', virtualMachines, 'Local')
  add('This PC · local traffic, apps, adapters and specs', togglePC, 'Monitor', 'F7')
  add('Connections and live traffic', toggleFleet, 'Monitor', 'F8')
  add('Rename tab', () => active.rename())
  if (active.remote) add('Connection details', () => active.details(), 'Connect', 'Ctrl+Shift+I')
  if (active.remote && !active.remote.connected)
    add('Reconnect ended session', () => active.reconnect(), 'Connect', 'Ctrl+Shift+R')
  if (active.remote?.connected && !active.remote.files && active.connection.transport === 'ssh')
    add('Retry SFTP', () => active.remote?.recover(), 'Connect')
  if (grid.length || partner)
    add(
      expanded ? 'Restore split panes' : 'Expand current pane',
      () => maximize(active),
      'Layout',
      'Ctrl+Shift+M',
    )
  add('Duplicate session', () => duplicate(active), 'Action', 'Ctrl+Shift+T')
  if (!expanded && (grid.length || partner)) {
    add('Focus next pane', () => cyclePane(1), 'Layout', 'Ctrl+Shift+PgDn')
    add('Focus previous pane', () => cyclePane(-1), 'Layout', 'Ctrl+Shift+PgUp')
  }
  add('Tile up to four sessions', tile, 'Layout', 'Ctrl+Shift+G')
  for (const t of Object.keys(transports) as (keyof typeof transports)[])
    add('New ' + transports[t][3], () => newTab().connection.choose(t), 'Connect')
  if (active.meter?.canWatch) add('Monitor Linux server', () => showFleet(active, true), 'Monitor')
  if (active.connection.transport === 'serial' && active.remote?.connected)
    add('Change serial speed', () => active.baud())
  add('Split side by side', () => splitView('columns'), 'Layout', 'Ctrl+Shift+D')
  add('Split above and below', () => splitView('rows'), 'Layout')
  if (partner || grid.length) add('Return to one pane', unsplit, 'Layout')
  add('Save current layout', () => saveLayout(), 'Layout')
  add('Workspace layouts', workspaces, 'Layout', 'Ctrl+Shift+Space')
  add('Minimize tab', () => minimizeTab(active), 'Tab')
  add('Minimize MoonTerm', () => call('minimizeWindow'), 'Layout')
  add('Show only focused panel or tab', () => toolWindow(), 'Layout', 'Ctrl+Shift+Enter')
  add(
    'Open AI assistant in its own window',
    () => {
      void assistant().catch(fail)
      return toolWindow()
    },
    'AI',
  )
  if (grid.length || partner) add('Balance panes', () => balance(), 'Layout')
  add('New snippet', () => snippet(), 'Snippets')
  if (active.remote) {
    if (active.connection.transport !== 'sftp')
      add('Terminal', () => active.remote?.select(), 'Pane')
    if (['ssh', 'terminal'].includes(active.connection.transport))
      add('Command blocks', () => active.remote?.showBlocks(), 'Pane', 'Ctrl+Shift+J')
    if (active.remote.files)
      add('Dual-pane file transfer', () => active.remote?.showLocal(), 'Pane')
    if (active.remote.files)
      add('Refresh remote files', () => active.remote?.files?.load(), 'Files', 'F5')
    if (active.remote.files) {
      add('Copy remote folder path', () => active.remote?.files?.copyPath(), 'Files')
      add('Previous remote folder', () => active.remote?.files?.navigate(-1), 'Files')
      add('Next remote folder', () => active.remote?.files?.navigate(1), 'Files')
    }
    for (const [path, doc] of active.remote.docs)
      add(path, () => active.remote?.select(doc), 'File')
  }
  add('Search saved sessions', showSearch)
  add('Saved logins · change usernames or sign-in methods', () => savedLogins(), 'Connect')
  add(
    'Import profiles · MobaXterm, PuTTY, KiTTY, WinSCP, OpenSSH',
    migrate,
    'Connect',
    'Ctrl+Shift+U',
  )
  add('Paste session addresses', importList, 'Connect')
  add(
    'Search open tabs',
    () => {
      showSearch()
      switchList(true)
      search.focus()
    },
    'Tab',
  )
  add('Host key dashboard', hostKeys)
  add(
    'ClamAV · scan local files and folders, install and update',
    () => openSafety(),
    'Files',
    'F9',
  )
  add('Calculate SHA-256 checksum', () => openSafety(), 'Files')
  if (active.remote?.files)
    add('SFTP folder bookmarks and history', () => active.remote?.files?.places(), 'Files')
  add('Transfers', () => transferButton.click())
  add('Theme gallery', gallery, 'Appearance', 'Ctrl+Shift+Y')
  if (active.remote?.viewingTerminal) {
    add(
      active.remote.canType ? 'Pause terminal input' : 'Resume typing',
      () => active.remote?.pauseInput(),
      'Pane',
      'Ctrl+Shift+L',
    )
    add('Copy visible terminal', () => active.remote?.copyScreen(), 'Pane')
    add('Zoom in', () => active.remote?.zoom(1), 'Pane')
    add('Zoom out', () => active.remote?.zoom(-1), 'Pane')
    add('Reset terminal zoom', () => active.remote?.zoom(0), 'Pane')
  }
  add('Settings and appearance', settings, 'Action', 'Ctrl+,')
  add('Toggle sidebar', toggle)
  add('Keyboard shortcuts', help)
  add('Close current session', () => closeTab(active))
  for (const t of tabs) add(t.name || t.profile.host || 'New session', () => select(t), 'Tab')
  for (const p of profiles) add(p.name + ' · ' + p.host, () => openSaved(p.id), 'Host')
  for (const snippetItem of snippets) {
    if (!snippetItem.host || snippetItem.host === active.profile.host)
      add(snippetItem.name, () => runSnippet(snippetItem), 'Snippet')
    add('Edit ' + snippetItem.name, () => snippet(snippetItem), 'Snippet')
    add(
      'Remove ' + snippetItem.name,
      async () => {
        if (await confirmAction('Remove snippet?', snippetItem.name, 'Remove', true))
          snippets = await call('snippets', { snippets: snippets.filter((s) => s !== snippetItem) })
      },
      'Snippet',
    )
  }
  for (const layout of layouts) {
    add('Open ' + layout.name, () => applyLayout(layout), 'Layout')
    add(
      'Forget ' + layout.name,
      async () => {
        if (await confirmAction('Remove layout?', layout.name, 'Remove', true))
          layouts = await call('layouts', { layouts: layouts.filter((l) => l !== layout) })
      },
      'Layout',
    )
  }
  palette(actions)
}
function init() {
  const create = btn(
    'New session (Ctrl+Shift+N)',
    Plus,
    () => newTab(),
    'primary new',
    'New session',
  )
  let highlighted: HTMLButtonElement | undefined
  search.oninput = () => {
    highlighted = undefined
    savedList()
  }
  search.onkeydown = (e) => {
    if (e.isComposing) return
    const choices = Array.from(saved.querySelectorAll<HTMLButtonElement>('.profileBtn'))
      .filter(button => button.getClientRects().length)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!choices.length) return
      const i = highlighted ? choices.indexOf(highlighted) : -1
      highlighted?.classList.remove('searchChoice')
      const next = e.key === 'ArrowDown' ? i + 1 : i < 0 ? choices.length - 1 : i - 1
      highlighted = choices[(next + choices.length) % choices.length]
      highlighted.classList.add('searchChoice')
      highlighted.scrollIntoView({ block: 'nearest' })
    }
    if (e.key === 'Escape') {
      search.value = ''
      savedList()
    }
    if (e.key === 'Enter' && !e.isComposing && !e.repeat) {
      e.preventDefault()
      const choice = highlighted && choices.includes(highlighted) ? highlighted : choices[0]
      choice?.click()
    }
  }
  library.append(tally)
  opened.append(tabCount)
  const addMenu = btn(
    'Start a local shell tab',
    ConsoleIcon,
    () => newTab().connection.choose('local'),
    'secondary localBtn',
    'Local',
  )
  sidebar.append(
    div('startRow', create, addMenu),
    btn('Browse ZapX servers', Cloud, openZapx, 'zapxOpen', 'ZapX servers'),
    div('inputIcon', icon(Search, 16), search, pinFilter),
    div('libraryNav', library, opened),
    saved,
    div(
      'loginLinks',
      btn('Import profiles', FolderInput, migrate, 'migrationOpen', 'Import profiles'),
      btn('Saved logins', KeyRound, () => savedLogins(), 'migrationOpen loginOpen', 'Logins'),
    ),
  )
  $('#toggle').append(btn('Toggle sidebar (Ctrl+Shift+B)', PanelLeft, toggle))
  $('#tabs').onwheel = (e) => {
    if (!e.deltaX) {
      $('#tabs').scrollLeft += e.deltaY
      e.preventDefault()
    }
  }
  $('#add').append(btn('New session', Plus, () => newTab()))
  const splitMenu = btn('Split view and layouts', Columns2, () =>
    menu(
      splitMenu,
      item('Side by side', Columns2, () => splitView('columns')),
      item('Above and below', Rows2, () => splitView('rows')),
      item('Tile up to four sessions', Grid2X2, tile),
      item('Single pane', SquareDashed, unsplit),
      item('Balance panes', PanelsTopLeft, () => balance()),
      item('Save layout', LayoutTemplate, () => saveLayout()),
      item('Workspace layouts', WorkspaceIcon, workspaces),
      item('Minimize MoonTerm', Minus, () => call('minimizeWindow')),
    ),
  )
  const bar = btn('Command palette (Ctrl+K)', Cmd, commands, 'tool commandBtn', 'Commands')
  bar.append(keys('Ctrl+K'))
  $('#tools').append(
    btn('This PC (F7)', Monitor, togglePC, 'tool pcToggle', 'This PC'),
    btn('Connections (F8)', Pulse, toggleFleet, 'tool fleetToggle', 'Connections'),
    bar,
    splitMenu,
    btn('Broadcast typing to the other tiled tabs', Radio, toggleBroadcast, 'icon broadcastBtn'),
    btn('Workspace layouts', LayoutTemplate, workspaces, 'icon workspaceBtn'),
    btn('Show only focused panel or tab', AppWindow, () => toolWindow(), 'icon popWindowBtn'),
    transferButton,
    span('divider'),
    btn('Settings', Gear, settings),
  )
  $('#utilities').append(
    item('Virtual machines', Monitor, virtualMachines),
    btn('ClamAV & file checks', ShieldPlus, () => openSafety(), 'plain avLaunch', 'ClamAV'),
    item('Themes', Palette, gallery),
    item('Snippets', Braces, () => (snippets.length ? commands() : snippet())),
    item('Host keys', ShieldCheck, hostKeys),
    item('Security log', History, securityLog),
    btn('Vault and backup', LockKeyhole, vaultPanel, 'plain', 'Vault'),
    btn('Keyboard shortcuts', Keyboard, help, 'plain', 'Shortcuts'),
    item('AI assistant', Sparkles, assistant),
    item('Settings', Gear, settings),
  )

  $('.broadcastBtn').ariaPressed = 'false'
  const resizer = $('#resizer')
  resizer.onpointerdown = (e) => {
    resizer.setPointerCapture(e.pointerId)
    document.body.classList.add('sizing')
  }
  resizer.onpointermove = (e) => {
    if (!resizer.hasPointerCapture(e.pointerId)) return
    width = Math.min(540, Math.max(220, e.clientX - $('#root').getBoundingClientRect().left))
    side()
  }
  resizer.onlostpointercapture = () => {
    document.body.classList.remove('sizing')
    run(() => patchPrefs({ sidebarWidth: width }))
  }
  window.addEventListener('resize', () => side())
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.target instanceof Element && e.target.closest('.vncScreen,.vncCredentials')) return
      if (
        e.ctrlKey &&
        e.key.toLowerCase() === 'r' &&
        !document.querySelector('.xterm:focus-within')
      ) {
        e.preventDefault()
      }
      if (document.querySelector('.palette')) return
      if (!e.isComposing && e.ctrlKey && e.shiftKey && e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) run(() => (inToolWindow() ? returnWorkspace() : toolWindow()))
        return
      }
      if (inToolWindow() && document.body.classList.contains('onlyPanel')) return
      if (e.ctrlKey && e.shiftKey && e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) run(workspaces)
        return
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'k' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        commands()
        return
      }
      if (e.key === 'F6') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) run(assistant)
        return
      }
      if (document.querySelector('.drawer:not([hidden]):focus-within')) return
      if (e.ctrlKey && e.shiftKey && e.code === 'Minus') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat && !inToolWindow()) minimizeTab(active)
        return
      }
      const key = e.key.toLowerCase()
      if (key === 'escape' && document.querySelector('.inlineConfirm:focus-within')) return
      if (e.ctrlKey && e.shiftKey && ['i', 'r', 'u'].includes(key)) {
        e.preventDefault()
        e.stopPropagation()
        if (key === 'u') run(migrate)
        else if (key === 'r') run(() => active.reconnect())
        else if (active.remote) run(() => active.details())
        return
      }
      if (e.ctrlKey && key === ',') {
        e.preventDefault()
        e.stopPropagation()
        run(settings)
        return
      }
      if (e.ctrlKey && e.shiftKey && ['l', 'y'].includes(key)) {
        e.preventDefault()
        e.stopPropagation()
        if (key === 'y') run(gallery)
        else if (!fleetOpen()) active.remote?.pauseInput()
        return
      }
      if (
        e.ctrlKey &&
        !e.altKey &&
        ['+', '=', '-', '0'].includes(key) &&
        active.remote?.viewingTerminal &&
        !fleetOpen() &&
        document.querySelector('.focused .xterm:focus-within')
      ) {
        e.preventDefault()
        e.stopPropagation()
        active.remote.zoom(key === '0' ? 0 : key === '-' ? -1 : 1)
        return
      }
      if (key === 'f9') {
        e.preventDefault()
        e.stopPropagation()
        run(() => openSafety())
        return
      }
      if (
        !e.isComposing &&
        e.ctrlKey &&
        e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !expanded &&
        (grid.length || partner) &&
        !fleetOpen() &&
        (key === 'pageup' || key === 'pagedown')
      ) {
        e.preventDefault()
        e.stopPropagation()
        cyclePane(key === 'pagedown' ? 1 : -1)
        return
      }
      if (key === 'f7' || (key === 'escape' && pcOpen())) {
        e.preventDefault()
        e.stopPropagation()
        togglePC()
        return
      }
      if (key === 'f8' || (key === 'escape' && fleetOpen())) {
        e.preventDefault()
        e.stopPropagation()
        toggleFleet()
        return
      }
      if (e.ctrlKey && !e.shiftKey && /^[1-9]$/.test(key)) {
        e.preventDefault()
        e.stopPropagation()
        const t = tabs[Number(key) - 1]
        if (t) select(t)
        return
      }
      if (e.ctrlKey && e.shiftKey && ['n', 'w', 'k', 'b', 'd', 'j', 'g', 't', 'm'].includes(key)) {
        if (key === 'm') maximize(active)
        if (key === 'g') tile()
        if (key === 't') duplicate(active)
        e.preventDefault()
        e.stopPropagation()
        if (key === 'd') splitView('columns')
        if (key === 'j') {
          if (fleetOpen()) select(active)
          active.remote?.showBlocks()
        }
        if (key === 'n') newTab()
        if (key === 'w') run(() => closeTab(active))
        if (key === 'k') showSearch()
        if (key === 'b') toggle()
      } else if (e.ctrlKey && key === 'tab') {
        e.preventDefault()
        e.stopPropagation()
        const open = tabs.filter((t) => !t.minimized)
        if (open.length)
          select(open[(open.indexOf(active) + (e.shiftKey ? -1 : 1) + open.length) % open.length])
      } else if (!fleetOpen() && e.ctrlKey && key === 's' && active.remote?.current) {
        e.preventDefault()
        e.stopPropagation()
        run(() => active.remote?.current?.save())
      } else if (key === 'f5') {
        e.preventDefault()
        e.stopPropagation()
        if (!fleetOpen()) run(() => active.remote?.files?.load())
      }
    },
    true,
  )
  $('#noTabs').append(btn('New session', Plus, () => newTab(), 'secondary', 'New session'))
  window.addEventListener('pointerdown', () => (lastActivity = Date.now()), true)
  window.addEventListener('keydown', () => (lastActivity = Date.now()), true)
  window.setInterval(async () => {
    if (!vault.protected || !vault.unlocked) return
    if (prefs.vaultLockMinutes > 0 && Date.now() - lastActivity > prefs.vaultLockMinutes * 60000) {
      await call('vaultLock').catch(() => {})
      closeZapx()
      await refreshVault()
      await syncLogins()
      toast('Vault locked after inactivity')
    }
  }, 15000)
  setupDividers($('#pages'))
  width = prefs.sidebarWidth
  collapsed = prefs.startCollapsed
  if (prefs.startup === 'restore' && layouts.length && layouts[0].profiles.length)
    applyLayout(layouts[0], true)
  else newTab()
  savedList()
}
call<{
  profiles: Profile[]
  passwordIds: string[]
  settings: Prefs
  snippets: Snippet[]
  layouts: Layout[]
  panels: SavedPanels
}>('ready')
  .then((result) => {
    profiles = result.profiles
    passwordIds = new Set(result.passwordIds)
    prefs = withDefaults(result.settings)
    setClipboardClear(prefs.clipboardClearSeconds)
    refreshVault()
      .then(() => syncLogins())
      .catch(() => {})
    configureScanner(prefs, patchPrefs)
    configureBookmarks(() => prefs, patchPrefs)
    snippets = result.snippets
    layouts = result.layouts
    setupPanels(result.panels, { call, fail, side })
    appearance()
    init()
  })
  .catch((err) =>
    $('#pages').append(div('empty', el('h2', '', 'Could not open MoonTerm'), String(err))),
  )
