import {
  ShieldCheck,
  ShieldAlert,
  ShieldPlus,
  RefreshCw,
  Download,
  FolderOpen,
  File,
  Hash,
  Copy,
  CircleStop,
  X,
  Activity,
  History,
  Clock3,
  ExternalLink,
  Eye,
} from 'lucide'
import {
  call,
  post,
  span,
  div,
  el,
  btn,
  icon,
  panel,
  field,
  check,
  copy,
  toast,
  run,
  fail,
  size,
  type Prefs,
} from './common'
import { raisePanel } from './panels'
import { mountLocal } from './workspace'

type Target = { path: string; session?: string; host?: string; folder?: boolean }
type Status = {
  installed: boolean
  path: string
  version: string
  fresh: boolean
  certs?: string | null
  winget: boolean
  database: string
  system: boolean
  ready: boolean
  modified?: number
  url: string
}
type Outcome = {
  state: 'clear' | 'incomplete' | 'detected' | 'hash' | 'error' | 'canceled'
  detail?: string
  sha256?: string
  size?: number
  seconds?: number
}
type Job = { id: string; target: Target; task: string; when: number; stage: string; report?: Outcome }
const labels = {
  clear: 'No detections',
  incomplete: 'Incomplete scan',
  detected: 'Detection reported',
  hash: 'SHA-256 ready',
  error: 'Failed',
  canceled: 'Canceled',
}
const jobs: Job[] = []
let status: Status | undefined
let uploads = false,
  downloads = false
let patch: (p: Partial<Prefs>) => Promise<void>
let setup = ''
let writeStatus = () => {},
  redraw = () => {}
let currentBody: HTMLElement | undefined
let updateStatusAfterSetup = ''
let setTarget: ((next: Target) => void) | undefined
export function configureScanner(prefs: Prefs, save: typeof patch) {
  uploads = !!prefs.scanUploads
  downloads = !!prefs.scanDownloads
  patch = save
}
export const guarded = (up: boolean) => (up ? uploads : downloads)
export const runningChecks = () => !!setup || jobs.some((j) => !j.report)
export function runningSetup() {
  return setup
}
const source = (t: Target) => (t.session ? (t.host || 'SFTP') + ' · ' + t.path : t.path)
const name = (t: Target) => t.path.split(/[\\/]/).pop() || t.path
function create(id: string, target: Target, task: string) {
  const job: Job = { id, target, task, when: Date.now(), stage: 'Preparing' }
  jobs.unshift(job)
  for (let i = jobs.length - 1; i >= 30; i--) if (jobs[i].report) jobs.splice(i, 1)
  redraw()
  return job
}
export function startGuard(id: string, local: string, upload: boolean) {
  create(id, { path: local }, upload ? 'Before upload' : 'Before download')
}
export function safetyEvent(e: { kind: string; job: string; report?: Outcome; message?: string }) {
  const j = jobs.find((x) => x.id === e.job)
  if (!j || j.report) return
  if (e.kind === 'avStage' && e.message) j.stage = e.message
  if (e.report) j.report = e.report
  redraw()
}
export function failGuard(id: string, message: string) {
  const j = jobs.find((x) => x.id === id)
  if (!j || j.report) return
  j.report = { state: message === 'Canceled.' ? 'canceled' : 'error', detail: message }
  redraw()
}
async function checkFile(t: Target, hash: boolean) {
  const job = create(
    crypto.randomUUID(),
    t,
    hash ? 'Checksum' : t.session ? 'SFTP scan' : t.folder ? 'Folder scan' : 'File scan',
  )
  try {
    job.report = await call<Outcome>(hash ? 'checksum' : 'scan', {
      job: job.id,
      path: t.path,
      session: t.session || '',
      folder: !!t.folder,
    })
    toast(labels[job.report.state] + ' · ' + name(t), !['clear', 'hash'].includes(job.report.state))
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    job.report = { state: message === 'Canceled.' ? 'canceled' : 'error', detail: message }
    if (job.report.state === 'error') toast(message, true)
  } finally {
    redraw()
  }
}
function describe(target: Target) {
  return div(
    'scanFileCaption',
    icon(target.folder ? FolderOpen : File, 17),
    span('truncate grow', source(target)),
  )
}
async function details(j: Job) {
  const report = j.report!
  const body = div(
    'dialogBody avDetail',
    describe(j.target),
    div(
      'row',
      span('outcome ' + report.state, labels[report.state]),
      span('muted', j.task + ' · ' + new Date(j.when).toLocaleTimeString()),
    ),
  )
  if (report.sha256) {
    const compare = field('text', 'Paste expected SHA-256')
    compare.spellcheck = false
    compare.maxLength = 130
    const match = div('hashMatch')
    compare.oninput = () => {
      const v = compare.value.trim().toLowerCase()
      match.textContent = !v
        ? ''
        : !/^[a-f0-9]{64}$/.test(v)
          ? 'Enter a 64-character hex digest.'
          : v === report.sha256
            ? 'Checksums match'
            : 'Checksums differ'
      match.classList.toggle('negative', v !== report.sha256)
    }
    body.append(
      div(
        'row',
        el('strong', 'grow', 'SHA-256 · ' + size(report.size || 0)),
        btn('Copy SHA-256', Copy, async () => {
          await copy(report.sha256!, 'Checksum copied')
        }),
      ),
      el('code', 'block digest', report.sha256),
      compare,
      match,
    )
  }
  if (report.detail) {
    body.append(
      el('pre', 'avOutput', report.detail),
      btn(
        'Copy report',
        Copy,
        async () => {
          await copy(report.detail!, 'Report copied')
        },
        'secondary small',
        'Copy report',
      ),
    )
  }
  if (report.state === 'clear')
    body.append(
      span(
        'muted',
        'No detections were reported for the content ClamAV scanned. This cannot guarantee a file is safe.',
      ),
    )
  await panel('File check report', body, 'Done', false, { cancel: '' })
}
async function chooseLocal(folder: boolean) {
  let value = '',
    base = ''
  const local = mountLocal({
    picking: true,
    folder: (path) => {
      base = path
    },
    choose: (p) => {
      if (folder) return
      value = p
      local.node.closest('.drawer')?.querySelector<HTMLButtonElement>('.dialogActions .primary')?.click()
    },
  })
  local.node.classList.add('picker')
  const ok = await panel(
    folder ? 'Browse to the folder to scan' : 'Choose a local file',
    local.node,
    folder ? 'Use this folder' : 'Choose',
    false,
    { validate: () => !!(folder ? base : value) },
  )
  local.destroy()
  if (ok) setTarget?.({ path: folder ? base : value, folder })
}
async function reload() {
  try {
    status = await call<Status>('avStatus')
    writeStatus()
  } catch (e) {
    fail(e)
  }
}
async function manage(action: 'install' | 'update') {
  if (setup || !status) return
  const install = action === 'install'
  const question = install ? 'Install ClamAV for Windows?' : 'Update virus signatures?'
  const description = install
    ? 'WinGet will request Cisco.ClamAV for Windows x64 from the winget source. Review the installer and any Windows permission prompt. After setup, get signatures here.'
    : 'FreshClam will contact the official signature servers and write definitions in this location. A first download can require several hundred megabytes.'
  const info = div(
    'dialogBody',
    el('p', '', description),
    el(
      'code',
      'block',
      install
        ? 'winget install --id Cisco.ClamAV --exact --source winget --interactive --no-upgrade --disable-interactivity --architecture x64'
        : status.database,
    ),
    span(
      'muted',
      install
        ? 'No antivirus service will be started by MoonTerm.'
        : 'This uses a separate update configuration. A system database may require your administrator’s updater.',
    ),
  )
  if (!(await panel(question, info, install ? 'Start installer' : 'Run FreshClam'))) return
  setup = install ? 'Waiting for the Windows installer…' : 'Downloading official signatures…'
  updateStatusAfterSetup = ''
  writeStatus()
  try {
    await call(action, { confirmed: true })
    toast(install ? 'Installer finished' : 'Signature update finished')
  } catch (e) {
    updateStatusAfterSetup = e instanceof Error ? e.message : String(e)
    toast(
      updateStatusAfterSetup.split('\n')[0].slice(0, 195) || 'ClamAV setup failed. See the report.',
      true,
    )
  } finally {
    setup = ''
    await reload()
    writeStatus()
  }
}
export async function openSafety(initial?: Target) {
  if (currentBody?.isConnected) {
    raisePanel('avPanel')
    if (initial) setTarget?.(initial)
    currentBody.scrollTop = 0
    return
  }
  let target: Target = initial || { path: '' }
  const body = div('avPanel')
  currentBody = body
  const done = panel('ClamAV & file checks', body, 'Done', false, { cancel: '' })
  const summary = div('avSummary')
  const chosen = div('scanTarget')
  const toggles = div('scanPrefs')
  const history = div('avJobs')
  const count = span('muted')
  const head = div(
    'row',
    icon(History, 16),
    el('strong', 'grow', 'Recent checks'),
    count,
    btn(
      'Clear finished reports',
      X,
      () => {
        for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].report) jobs.splice(i, 1)
        redraw()
      },
      'small',
      'Clear finished',
    ),
  )
  const jobsBox = div('avSection', head, history)
  const input = field('text', 'Paste a local file or folder path')
  input.spellcheck = false
  const folder = check('Folder', false)
  const location = span('truncate grow')
  const row = div('row avPath', input, folder.node)
  const file = btn('Browse for file', File, () => chooseLocal(false), 'secondary small', 'File')
  const dir = btn('Browse for folder', FolderOpen, () => chooseLocal(true), 'secondary small', 'Folder')
  const help = div('muted')
  const scan = btn('Scan with ClamAV', ShieldCheck, () => start(false), 'primary', 'Scan with ClamAV')
  const hash = btn('Calculate SHA-256', Hash, () => start(true), 'secondary', 'SHA-256')
  const clear = btn('Clear file selection', X, () => setTarget?.({ path: '' }))
  const note = el(
    'span',
    'muted',
    'Files stay on this PC. The scanner never deletes, moves or repairs a source.',
  )
  const adjust = () => {
    const remote = !!target.session
    row.hidden = remote
    location.textContent = remote ? source(target) : 'Local inspection'
    location.title = remote ? location.textContent : ''
    clear.hidden = !remote
    if (!remote) {
      target.path = input.value.trim().replace(/^"(.*)"$/, '$1')
      target.folder = folder.box.checked
    }
    help.textContent = remote
      ? 'A scan reads one SFTP file into a temporary local copy and removes the copy afterward. SHA-256 reads over SFTP without saving a copy.'
      : target.folder
        ? 'Scans this folder recursively. Large scans can take time.'
        : 'Single-file scans accept up to 256 MiB. Checksums work without ClamAV.'
    scan.disabled = !target.path || !status?.installed || !status.ready || !!setup
    hash.disabled = !target.path || !!target.folder
  }
  async function start(hashOnly: boolean) {
    adjust()
    const t = { ...target }
    if (!t.path) return
    if (
      t.folder &&
      !hashOnly &&
      !(await panel(
        'Scan folder and subfolders?',
        div(
          'dialogBody',
          el('code', 'block', t.path),
          span(
            'muted',
            'ClamAV will read this folder and its subfolders. The scan can be canceled from Recent checks.',
          ),
        ),
        'Start scan',
      ))
    )
      return
    run(() => checkFile(t, hashOnly))
  }
  setTarget = (next) => {
    target = { ...next }
    input.value = next.session ? '' : next.path
    folder.box.checked = !!next.folder
    adjust()
  }
  input.oninput = adjust
  folder.box.onchange = adjust
  chosen.append(
    div('row', icon(FolderOpen, 16), location, clear, file, dir),
    row,
    help,
    div('row', scan, hash),
  )
  const up = check('Scan before uploads', uploads)
  const down = check('Scan before saving downloads', downloads)
  const change = async () => {
    up.box.disabled = down.box.disabled = true
    try {
      await patch({ scanUploads: up.box.checked, scanDownloads: down.box.checked })
      uploads = up.box.checked
      downloads = down.box.checked
      toast('Transfer checks saved')
    } catch (e) {
      up.box.checked = uploads
      down.box.checked = downloads
      fail(e)
    } finally {
      writeStatus()
    }
  }
  up.box.onchange = down.box.onchange = () => {
    void change()
  }
  toggles.append(
    el('strong', '', 'SFTP protection'),
    div('row', up.node, down.node),
    span(
      'muted',
      'Transfers with checks enabled stop on detections, errors, stale signatures or incomplete scans. Existing source files stay in place.',
    ),
  )
  writeStatus = () => {
    summary.replaceChildren()
    const st = status
    if (!st) {
      summary.append(span('muted', 'Looking for ClamAV in Program Files…'))
      return
    }
    const available = st.installed && st.ready && !!st.version
    const age = st.modified ? Math.max(0, Date.now() - st.modified) : 0
    const iconEl = div(
      'avBadge' + (available ? '' : ' absent'),
      icon(available ? ShieldCheck : ShieldPlus, 24),
    )
    const title = st.installed ? st.version.split('/')[0] || 'ClamAV needs attention' : 'Install ClamAV'
    const label = st.installed
      ? st.ready
        ? (st.system ? 'System' : 'MoonTerm') +
          ' database · ' +
          (st.modified ? 'Updated ' + new Date(st.modified).toLocaleString() : 'Date unavailable')
        : 'Signature database required'
      : 'Optional Windows x64 scanner · Choose the default Program Files location.'
    summary.append(
      div(
        'row',
        iconEl,
        div('grow', el('h2', '', title), div('muted', label)),
        btn('Recheck ClamAV', RefreshCw, reload),
      ),
    )
    if (age > 7 * 86400000)
      summary.append(
        div(
          'avWarning',
          'The daily signature file is over a week old. Update signatures before scanning.',
        ),
      )
    const actions = div('row')
    if (st.installed) {
      const update = btn(
        'Update signatures',
        Download,
        () => manage('update'),
        st.ready ? 'secondary small' : 'primary small',
        st.ready ? 'Update signatures' : 'Get signatures',
      )
      update.disabled = !!setup || !st.fresh
      actions.append(
        update,
        btn(
          'Database details',
          Eye,
          () =>
            panel(
              'ClamAV locations',
              div(
                'dialogBody',
                span('muted', st.version),
                el('code', 'block', st.path),
                el('code', 'block', st.database),
                span('muted', 'Signature verification certificates'),
                el('code', 'block', st.certs || 'ClamAV default'),
                span(
                  'muted',
                  'The update tool uses a temporary FreshClam configuration. Existing ClamAV settings stay in place.',
                ),
              ),
              'Done',
              false,
              { cancel: '' },
            ),
          'small',
          'Details',
        ),
      )
    } else {
      const install = btn(
        'Install ClamAV',
        Download,
        () => manage('install'),
        'primary small',
        'Install with WinGet',
      )
      install.disabled = !!setup || !st.winget
      actions.append(install)
      if (!st.winget)
        summary.append(
          div('avWarning', 'WinGet was not found. Use the official Windows installer and recheck here.'),
        )
    }
    actions.append(
      span('spacer'),
      btn(
        'Official ClamAV downloads',
        ExternalLink,
        () => call('avDownloads'),
        'small',
        'Official downloads',
      ),
      btn(
        'Copy official ClamAV download URL',
        Copy,
        async () => {
          await copy(st.url, 'Official download URL copied')
        },
        'icon',
        '',
      ),
    )
    summary.append(actions)
    if (setup) summary.append(div('row scanning', icon(Activity, 16), setup))
    if (updateStatusAfterSetup) summary.append(el('pre', 'avOutput avWarning', updateStatusAfterSetup))
    if (!st.fresh && st.installed)
      summary.append(
        div('avWarning', 'FreshClam is missing. Repair the ClamAV installation to get signatures.'),
      )
    for (const box of [up.box, down.box]) box.disabled = !box.checked && !available
    adjust()
  }
  redraw = () => {
    history.replaceChildren()
    count.textContent = jobs.length ? String(jobs.length) : ''
    if (!jobs.length)
      history.append(div('muted', 'Scan results and checksums stay in memory until you close MoonTerm.'))
    for (const j of jobs) {
      const status = j.report?.state
      const caption = status ? labels[status] : j.stage
      const detail = span('outcome ' + (status || 'running'), caption)
      const left = div(
        'grow',
        div('truncate', name(j.target)),
        div('row', detail, span('muted', j.task)),
      )
      left.title = source(j.target)
      const action = status
        ? btn('View report', Eye, () => details(j), 'secondary small', 'Report')
        : btn(
            'Cancel file check',
            CircleStop,
            () => post('cancelTransfer', { job: j.id }),
            'secondary small',
            'Cancel',
          )
      history.append(
        div(
          'avJob',
          icon(
            status === 'clear' ? ShieldCheck : status === 'hash' ? Hash : status ? ShieldAlert : Clock3,
          ),
          left,
          action,
        ),
      )
    }
    document.querySelector('.avLaunch')?.classList.toggle('scanning', runningChecks())
  }
  body.append(summary, chosen, toggles, jobsBox, note)
  setTarget(target)
  redraw()
  writeStatus()
  run(reload)
  await done
  currentBody = undefined
  setTarget = undefined
  redraw = () => {
    document.querySelector('.avLaunch')?.classList.toggle('scanning', runningChecks())
  }
  writeStatus = () => {}
}
