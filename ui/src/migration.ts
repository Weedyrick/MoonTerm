import {
  HardDrive,
  Square,
  BookmarkPlus,
  FileInput,
  FolderOpen,
  ShieldCheck,
  Server,
  CircleAlert,
  Pencil,
  ScanSearch,
  ClipboardList,
  Terminal,
  Monitor,
  PanelsTopLeft,
  Cable,
  Users,
  Database,
  FolderInput,
} from 'lucide'
import {
  el,
  div,
  span,
  icon,
  btn,
  call,
  check,
  field,
  panel,
  labeled,
  toast,
  type Profile,
  type Prefs,
} from './common'
import { raisePanel } from './panels'
import { importProfiles } from './imports'
import { pickKey, pickSessionFolder } from './workspace'
import { secure, kind, readable } from './connections'

type Entry = {
  source: string
  origin?: string
  profile: Profile
  notes: string[]
  unresolved: boolean
  portable: string | null
  chosen: boolean
}
type Stats = { folders: number; files: number; unreadable: number; limited: boolean }
type Preview = { rows: Entry[]; warnings: string[]; skipped: Record<string, number>; stats?: Stats }
const scanEvents = new Map<string, (data: Stats & { profiles: number }) => void>()
export const migrationProgress = (event: Stats & { profiles: number; job: string }) =>
  scanEvents.get(event.job)?.(event)
async function portablePicker() {
  const folder = field('text', 'Folder or drive path')
  folder.ariaLabel = 'Folder or drive path'
  const drives = el('select')
  drives.ariaLabel = 'Drive'
  drives.add(new Option('Choose a drive', ''))
  for (const path of await call<string[]>('migrationDrives')) drives.add(new Option(path, path))
  drives.onchange = () => {
    if (drives.value) folder.value = drives.value
  }
  folder.oninput = () => (drives.value = '')
  const client = el('select')
  client.ariaLabel = 'Portable app'
  for (const [id, label] of [
    ['all', 'All three apps'],
    ['moba', 'MobaXterm'],
    ['putty', 'PuTTY'],
    ['kitty', 'KiTTY'],
  ])
    client.add(new Option(label, id))
  const browse = btn(
    'Browse folders',
    FolderOpen,
    async () => {
      const path = await pickSessionFolder()
      if (path) {
        folder.value = path
        drives.value = ''
      }
    },
    'secondary',
    'Browse folders',
  )
  const error = div('migrationError')
  const body = div(
    'dialogBody portablePicker',
    div('migrationHeading', icon(HardDrive), el('b', '', 'Search a folder and its subfolders')),
    el(
      'p',
      'muted',
      'Pick a drive, browse to a folder or paste its path. For a faster search choose the folder containing your portable apps.',
    ),
    div('formGrid', labeled('Portable app', client), labeled('Local drive', drives)),
    div('importPath', folder, browse),
    el(
      'p',
      'muted',
      'Looks for MobaXterm settings and exports, PuTTY / KiTTY registry exports and KiTTY Sessions folders. Files stay in place. You can stop the search at any time.',
    ),
    error,
  )
  const ok = await panel('Find portable sessions', body, 'Start scan', false, {
    search: true,
    validate: () => {
      error.textContent = folder.value.trim() ? '' : 'Choose a drive or folder to search.'
      return !!folder.value.trim()
    },
  })
  if (ok) return { path: folder.value.trim().replace(/^"|"$/g, ''), client: client.value }
}
const login = (r: Entry) => secure(kind(r.profile))
const bytes = (s: string) => new TextEncoder().encode(s).length
const ppk = (p: Profile) => p.auth === 'key' && p.key.toLowerCase().endsWith('.ppk')
const protocols = {
  ssh: 'SSH + SFTP',
  terminal: 'SSH',
  sftp: 'SFTP',
  serial: 'Serial',
  tcp: 'TCP',
  telnet: 'Telnet',
  vnc: 'VNC',
  rdp: 'RDP',
  local: 'Local',
}
const authText = (p: Profile) =>
  p.auth === 'key'
    ? p.key.split(/[\\/]/).at(-1)!
    : p.auth === 'password'
      ? 'Ask on connect'
      : 'SSH agent'
function status(r: Entry) {
  if (!login(r)) return ''
  if (r.unresolved) return 'Choose login method'
  return ''
}
function keyOptions(bulk: boolean, p: Profile, portable: Entry[]) {
  const mode = el('select')
  mode.ariaLabel = 'Authentication method'
  for (const [id, label] of [
    ['keep', 'Keep each login method'],
    ['agent', 'Windows OpenSSH agent'],
    ['key', 'Key file on this PC'],
    ['password', 'Ask for password when connecting'],
  ]) {
    if (!bulk && id === 'keep') continue
    mode.add(new Option(label, id))
  }
  if (portable.length)
    mode.add(new Option('Map MobaXterm drive (' + portable.length + ' paths)', 'drive'))
  mode.value = bulk ? 'keep' : portable.length ? 'drive' : p.auth
  const drive = field('text', 'Drive letter')
  drive.maxLength = 1
  const paths = el('p', 'muted')
  const driveLine = div('migrationDrive', drive, paths)
  drive.oninput = () => update()
  const key = field('text', 'Local key path', bulk ? '' : p.key)
  const choose = btn('Choose a key file', FolderOpen, async () => {
    const selected = await pickKey()
    if (selected) key.value = selected
    update()
  })
  const keyLine = div('importPath', key, choose)
  const note = el('p', 'muted')
  function update() {
    driveLine.hidden = mode.value !== 'drive'
    if (mode.value === 'drive')
      paths.textContent =
        portable
          .slice(0, 3)
          .map((r) => (drive.value.toUpperCase() || '?') + r.portable)
          .join('\n') + (portable.length > 3 ? '\n…' : '')
    keyLine.hidden = mode.value !== 'key'
    note.textContent =
      mode.value === 'drive'
        ? 'Replaces the portable drive placeholder only. Other profiles keep their login methods. Check each path before connecting.'
        : mode.value === 'key'
          ? key.value.toLowerCase().endsWith('.ppk')
            ? 'A PPK path can be kept as a reminder. Link an OpenSSH copy before connecting.'
            : 'MoonTerm stores the file path only. The original key stays in place.'
          : mode.value === 'password'
            ? 'Enter the password once in MoonTerm and choose Remember on this PC to keep it for that session.'
            : 'Import keeps usernames and key paths. Passwords stay in the original app.'
  }
  mode.onchange = key.oninput = update
  update()
  return { mode, key, drive, nodes: [labeled('Authentication', mode), keyLine, driveLine, note] }
}
async function edit(rows: Entry[], bulk: boolean) {
  const first = rows[0].profile
  const name = field('text', 'Session name', first.name)
  const group = field(
    'text',
    bulk ? 'Keep each group' : 'Session group',
    bulk ? '' : first.options!.group,
  )
  const user = field('text', bulk ? 'Keep each username' : 'Username', bulk ? '' : first.user)
  const { mode, key, drive, nodes } = keyOptions(
    bulk,
    first,
    rows.filter((r) => r.unresolved && r.portable),
  )
  const hasLogin = rows.some(login)
  const body = div('dialogBody migrationEdit')
  if (!bulk) {
    body.append(
      div(
        'migrationTrust',
        icon(Server),
        span('', rows[0].source + '   ·   ' + protocols[kind(first)] + '   ·   ' + readable(first)),
      ),
      labeled('Session name', name),
    )
    const o = first.options!
    body.append(
      el(
        'p',
        'muted',
        kind(first) === 'serial'
          ? [
              o.bits + ' data bits',
              o.parity + ' parity',
              o.stops + ' stop',
              o.flow + ' flow control',
            ].join('   ·   ')
          : [
              o.family + ' IP',
              o.timeout + 's timeout',
              ...(hasLogin
                ? [
                    o.keepAlive + 's keepalive',
                    o.compression ? 'Compression on' : 'Compression off',
                    o.term,
                    o.directory,
                  ]
                : []),
            ]
              .filter(Boolean)
              .join('   ·   '),
      ),
    )
  } else
    body.append(
      el(
        'p',
        'muted',
        'Blank fields keep their current values. Login options apply to the selected SSH and SFTP sessions.',
      ),
    )
  body.append(labeled('Group', group))
  if (hasLogin)
    body.append(labeled(bulk ? 'Username' : 'Username · optional until you connect', user), ...nodes)
  const error = div('migrationError')
  body.append(error)
  const validate = () => {
    let problem = ''
    if (!bulk && (!name.value.trim() || bytes(name.value) > 300))
      problem = 'Enter a session name up to 300 bytes.'
    else if (bytes(group.value) > 128) problem = 'Use a shorter group name.'
    else if (hasLogin && (/^-|[:\r\n\t]/.test(user.value.trim()) || bytes(user.value) > 255))
      problem = 'Enter a valid username.'
    else if (
      hasLogin &&
      mode.value === 'key' &&
      (!/^[A-Za-z]:[\\/].+/.test(key.value.trim()) ||
        /[%*?<>"|]/.test(key.value) ||
        key.value.includes('..'))
    )
      problem = 'Choose a key path on a local drive.'
    else if (mode.value === 'drive' && !/^[A-Za-z]$/.test(drive.value))
      problem = 'Enter one drive letter for the portable key paths.'
    error.textContent = problem
    return !problem
  }
  if (
    !(await panel(
      bulk ? 'Edit ' + rows.length + ' selected profiles' : 'Review profile',
      body,
      'Apply changes',
      false,
      { validate },
    ))
  )
    return false
  for (const r of rows) {
    const p = r.profile
    if (!bulk) p.name = name.value.trim()
    if (!bulk || group.value.trim()) p.options!.group = group.value.trim()
    if (!login(r)) continue
    if (!bulk || user.value.trim()) p.user = user.value.trim()
    if (mode.value !== 'keep') {
      if (mode.value === 'drive') {
        if (!(r.unresolved && r.portable)) continue
        p.auth = 'key'
        p.key = drive.value.toUpperCase() + r.portable
      } else {
        p.auth = mode.value as Profile['auth']
        p.key = mode.value === 'key' ? key.value.trim() : ''
      }
      r.unresolved = false
      r.notes = r.notes.filter((n) => !n.includes('key') && !n.includes('PPK'))
    }
  }
  return true
}

export async function editLogins(profiles: Profile[], savedIds: Set<string>, focusId?: string) {
  if (raisePanel('loginHub')) return
  const sessions = profiles.filter((p) => secure(kind(p)))
  if (!sessions.length) {
    toast('Save or import an SSH session first.')
    return
  }
  const query = field('search', 'Search by session, host or username')
  query.ariaLabel = 'Search saved logins'
  const chosen = new Set<string>(focusId ? [focusId] : [])
  const all = check('Select visible', false)
  const missing = check('Missing username', false)
  const counter = span('muted')
  const list = div('loginList')
  const user = field('text', 'Keep current usernames')
  user.maxLength = 255
  const replace = check('Replace existing usernames', Boolean(focusId))
  const mode = el('select')
  mode.ariaLabel = 'Saved login method'
  for (const [v, label] of [
    ['keep', 'Keep each method'],
    ['password', 'Password'],
    ['agent', 'SSH agent'],
  ])
    mode.add(new Option(label, v))
  const warning = check('Remove affected saved passwords from MoonTerm', false)
  const hint = el('p', 'muted')
  const error = div('migrationError')
  const visible = () =>
    sessions.filter(
      (p) =>
        (!missing.box.checked || !p.user) &&
        [p.name, p.user, p.host, p.port, p.options?.group]
          .join(' ')
          .toLowerCase()
          .includes(query.value.trim().toLowerCase()),
    )
  const selected = () => sessions.filter((p) => chosen.has(p.id))
  const changesUser = (p: Profile) =>
    !!user.value.trim() && (!p.user || replace.box.checked) && p.user !== user.value.trim()
  const changesAuth = (p: Profile) => mode.value !== 'keep' && mode.value !== p.auth
  const refresh = () => {
    const matches = visible(),
      count = matches.filter((p) => chosen.has(p.id)).length
    all.box.checked = !!count && count === matches.length
    all.box.indeterminate = !!count && count < matches.length
    counter.textContent = chosen.size + ' selected'
    const changing = selected().filter((p) => changesUser(p) || changesAuth(p))
    const removed = changing.filter((p) => savedIds.has(p.id)).length
    const unlinked = changing.filter((p) => p.auth === 'key' && changesAuth(p)).length
    hint.textContent =
      (changing.length
        ? changing.length +
          (changing.length === 1 ? ' session will change. ' : ' sessions will change. ')
        : '') +
      (unlinked
        ? unlinked + (unlinked === 1 ? ' key path will be unlinked. ' : ' key paths will be unlinked. ')
        : '') +
      (mode.value === 'password'
        ? 'Open each session to enter its password and choose Remember on this PC.'
        : 'Open tabs and server accounts stay unchanged.')
    warning.node.hidden = !removed
    warning.box.checked = false
    error.textContent = ''
  }
  function draw() {
    list.replaceChildren()
    for (const p of visible()) {
      const box = field('checkbox', '')
      box.checked = chosen.has(p.id)
      box.onchange = () => {
        if (box.checked) chosen.add(p.id)
        else chosen.delete(p.id)
        refresh()
      }
      const method = savedIds.has(p.id)
        ? 'Password saved'
        : p.auth === 'interactive'
          ? 'SSH prompt'
          : p.auth === 'password'
            ? 'Password'
            : authText(p)
      const row = el(
        'label',
        'loginChoice',
        box,
        div(
          'grow',
          el('b', 'truncate', p.name),
          div('muted truncate', (p.user || 'No username') + ' · ' + p.host + ':' + p.port),
        ),
        span('loginMethod truncate', method),
      )
      row.title = p.name + ' · ' + method
      list.append(row)
      if (focusId === p.id) row.dataset.focus = 'yes'
    }
    if (!list.childElementCount) list.append(div('muted', 'No matching sessions.'))
    refresh()
  }
  all.box.onchange = () => {
    for (const p of visible()) {
      if (all.box.checked) chosen.add(p.id)
      else chosen.delete(p.id)
    }
    draw()
  }
  query.oninput = missing.box.onchange = draw
  user.oninput = replace.box.onchange = mode.onchange = refresh
  const clear = btn(
    'Clear selection',
    null,
    () => {
      chosen.clear()
      draw()
    },
    'small',
    'Clear',
  )
  const body = div(
    'dialogBody loginHub',
    div(
      'migrationTrust',
      icon(ShieldCheck),
      span('', 'Update MoonTerm profiles without reimporting. Each session keeps its own password.'),
    ),
    query,
    div('loginControls', all.node, missing.node, counter, clear),
    list,
    div('formGrid', labeled('Username', user), labeled('Sign-in method', mode)),
    replace.node,
    hint,
    warning.node,
    error,
  )
  draw()
  const pending = panel('Saved logins', body, 'Update logins', false, {
    search: true,
    validate: () => {
      if (!chosen.size || chosen.size > 1000) error.textContent = 'Select between 1 and 1,000 sessions.'
      else if (/^-|[:\r\n\t]/.test(user.value.trim()) || bytes(user.value.trim()) > 255)
        error.textContent = 'Enter a valid username.'
      else if (!selected().some((p) => changesUser(p) || changesAuth(p)))
        error.textContent = 'Choose a new method or enter a different username.'
      else if (!warning.node.hidden && !warning.box.checked)
        error.textContent = 'Confirm removing the affected saved passwords first.'
      else return true
      return false
    },
  })
  list.querySelector<HTMLElement>('[data-focus]')?.scrollIntoView({ block: 'nearest' })
  if (!(await pending)) return
  return call<Profile[]>('updateLogins', {
    ids: [...chosen],
    user: user.value.trim(),
    replaceUsers: replace.box.checked,
    auth: mode.value,
    confirmForget: warning.box.checked,
  })
}

export async function migrateProfiles(prefs: Prefs, current: Profile[]) {
  if (raisePanel('migrationHub') || raisePanel('addressList')) return
  const hub = div('migrationHub')
  const picker = div('migrationSources')
  const file = field('text', 'Local export path')
  const feedback = div('migrationFeedback')
  feedback.ariaLive = 'polite'
  const review = div('migrationReview')
  const list = div('migrationList')
  const count = el('b')
  const search = field('search', 'Filter by name, host, group or username')
  const filter = el('select')
  filter.ariaLabel = 'Show profiles'
  for (const [id, label] of [
    ['all', 'All profiles'],
    ['pending', 'Needs review'],
    ['picked', 'Selected'],
  ])
    filter.add(new Option(label, id))
  const all = field('checkbox', '')
  all.title = all.ariaLabel = 'Select visible profiles'
  const changes = btn(
    'Edit selected profiles',
    Users,
    async () => {
      const picked = rows.filter((r) => r.chosen)
      if (picked.length && (await edit(picked, true))) render()
    },
    'secondary',
    'Edit selected',
  )
  let rows: Entry[] = []
  const notices = new Set<string>()
  let working = false
  let visible: Entry[] = []
  const reserved = new Set(current.map((p) => p.name.trim().toLowerCase()))
  const sourceButtons: HTMLButtonElement[] = []
  function reason(r: Entry, claimed: Set<string>) {
    const name = r.profile.name.toLowerCase()
    if (reserved.has(name) || claimed.has(name)) return 'Name in use'
    return status(r)
  }
  function update() {
    const picked = rows.filter((r) => r.chosen)
    const claimed = new Set<string>()
    let invalid = 0,
      collisions = false
    for (const r of picked) {
      const issue = reason(r, claimed)
      if (issue) invalid++
      if (issue === 'Name in use') collisions = true
      claimed.add(r.profile.name.toLowerCase())
    }
    all.disabled = !visible.length
    all.checked = visible.length > 0 && visible.every((r) => r.chosen)
    all.indeterminate = !all.checked && visible.some((r) => r.chosen)
    changes.disabled = !picked.length || working
    reset.hidden = changes.hidden = !rows.length
    paste.hidden = !!rows.length
    count.textContent =
      rows.length === 0
        ? working
          ? 'Scanning…'
          : 'Choose a source to get started'
        : picked.length +
          ' of ' +
          rows.length +
          ' selected' +
          (invalid ? '  ·  ' + invalid + ' need review' : '')
    count.classList.toggle('migrationError', !!invalid)
    confirm.disabled = !!invalid || !picked.length || working
    confirm.textContent =
      rows.length && picked.length === rows.length
        ? 'Import all (' + rows.length + ')'
        : picked.length
          ? 'Import selected (' + picked.length + ')'
          : 'Import selected'
    confirm.ariaLabel = confirm.textContent
    everything.textContent = rows.length && picked.length === rows.length ? 'Deselect all' : 'Select all'
    everything.ariaLabel = everything.title = everything.textContent
    readyOnly.hidden = !invalid
    rename.hidden = !collisions
    for (const [id, label] of clients) {
      const r = rows.filter((row) => row.source === label)
      const note = indicators.get(id)!
      const b = note.closest('button')!
      const selected = r.filter((row) => row.chosen).length
      b.setAttribute('aria-pressed', String(!!selected))
      if (r.length) updateBadge(id, selected + ' / ' + r.length + ' selected', selected > 0)
    }
  }
  function render() {
    review.hidden = !rows.length
    hub.classList.toggle('hasPreview', !!rows.length)
    const q = search.value.toLowerCase().trim()
    list.replaceChildren()
    visible = []
    const names = new Set<string>()
    const frag = document.createDocumentFragment()
    for (const r of rows) {
      const p = r.profile
      const name = p.name.toLowerCase()
      const issue = reason(r, names)
      names.add(name)
      const warning = issue || (ppk(p) ? 'PPK reference' : r.notes[0] || '')
      if ((filter.value === 'pending' && !warning) || (filter.value === 'picked' && !r.chosen)) continue
      if (
        q &&
        ![name, p.user, p.host, p.options!.group, p.key, r.source, kind(p)].some((v) =>
          v.toLowerCase().includes(q),
        )
      )
        continue
      visible.push(r)
      const box = field('checkbox', '')
      box.ariaLabel = 'Select ' + p.name
      box.checked = !!r.chosen
      const details = btn(
        'Review ' + p.name,
        Pencil,
        async () => {
          if (await edit([r], false)) {
            render()
          }
        },
        'icon',
      )
      const tag = span('migrationTag', protocols[kind(p)])
      const label = el(
        'label',
        'migrationLabel',
        box,
        div('migrationIdentity', el('b', '', p.name), span('', readable(p))),
        div(
          'migrationMeta',
          span('', [r.source, p.options!.group].filter(Boolean).join(' · ')),
          span(
            '',
            r.unresolved
              ? r.portable
                ? '?' + r.portable
                : 'Key path unresolved'
              : login(r)
                ? authText(p)
                : protocols[kind(p)],
          ),
        ),
      )
      label.title = [r.source, r.origin, p.options!.group, p.key, ...r.notes].filter(Boolean).join(' · ')
      const badge = warning
        ? span('migrationWarning', icon(CircleAlert, 14), warning)
        : login(r) && !p.user
          ? span('migrationTag', 'Ask on open')
          : tag
      const item = div('migrationRow', label, badge, details)
      item.classList.toggle('picked', !!r.chosen)
      box.onchange = () => {
        r.chosen = box.checked
        item.classList.toggle('picked', box.checked)
        if (filter.value === 'picked') render()
        else update()
      }
      frag.append(item)
    }
    if (!visible.length) frag.append(div('migrationBlank', 'No profiles match this filter.'))
    list.append(frag)
    update()
  }
  all.onchange = () => {
    for (const r of visible) r.chosen = all.checked
    render()
  }
  filter.onchange = search.oninput = render
  const reset = btn(
    'Clear preview',
    null,
    () => {
      rows = []
      file.value = ''
      for (const [id] of clients) updateBadge(id, 'Checking…', false)
      notices.clear()
      seen.clear()
      scanned.clear()
      expand(false)
      scanResult.replaceChildren()
      void detect()
      search.value = ''
      filter.value = 'all'
      feedback.replaceChildren()
      render()
    },
    'small',
    'Clear',
  )
  const everything = btn(
    'Select all',
    null,
    () => {
      const choose = rows.some((r) => !r.chosen)
      for (const r of rows) r.chosen = choose
      filter.value = 'all'
      search.value = ''
      render()
    },
    'small',
    'Select all',
  )
  const readyOnly = btn(
    'Select ready',
    null,
    () => {
      selectReady(rows)
      render()
    },
    'small',
    'Select ready',
  )
  const rename = btn(
    'Rename conflicts',
    null,
    () => {
      const names = new Set(reserved)
      for (const r of rows) {
        if (!r.chosen) continue
        const original = r.profile.name
        let i = 2
        while (names.has(r.profile.name.toLowerCase()))
          r.profile.name = Array.from(original).slice(0, 68).join('') + ' (' + i++ + ')'
        names.add(r.profile.name.toLowerCase())
      }
      render()
    },
    'small',
    'Rename conflicts',
  )
  const actions = div('migrationActions', count, changes, reset)
  function expand(on: boolean) {
    hub.classList.toggle('reviewOnly', on)
    focusList.title = focusList.ariaLabel = focusList.textContent = on ? 'Show sources' : 'Expand list'
    focusList.setAttribute('aria-expanded', String(on))
    hub.scrollTop = 0
  }
  const focusList = btn(
    'Expand list',
    null,
    () => expand(!hub.classList.contains('reviewOnly')),
    'small',
    'Expand list',
  )
  review.append(
    div('migrationTools', all, everything, search, filter, focusList),
    div('migrationRepair', rename, readyOnly),
    list,
  )
  const clients = [
    ['moba', 'MobaXterm', Monitor],
    ['putty', 'PuTTY', PanelsTopLeft],
    ['kitty', 'KiTTY', Cable],
    ['winscp', 'WinSCP', Database],
    ['openssh', 'OpenSSH', Terminal],
  ] as const
  const indicators = new Map<string, HTMLElement>()
  const scanned = new Set<string>()
  const scanResult = div('migrationResult')
  scanResult.ariaLive = 'polite'
  const updateBadge = (id: string, message: string, found: boolean) => {
    const label = indicators.get(id)!
    label.textContent = message
    label.classList.toggle('detected', found)
  }
  async function detect() {
    const found = await call<Record<string, boolean>>('migrationSources').catch(() => null)
    if (!hub.isConnected) return
    for (const [id, label] of clients) {
      if (!scanned.has(id) && !rows.some((r) => r.source === label))
        updateBadge(
          id,
          found ? (found[id] ? 'Found on PC' : 'Not detected') : 'Click to scan',
          !!found?.[id],
        )
    }
  }
  // Remember the source fields before any local changes, excluding the random preview ID.
  const seen = new Set<string>()
  const stamp = (entry: Entry) =>
    JSON.stringify([entry.source, { ...entry.profile, id: '' }, entry.portable])
  let job = '',
    stopped = false
  const stop = async () => {
    if (!working || stopped) return
    stopped = true
    scanResult.textContent = 'Stopping scan…'
    stopBtn.disabled = true
    if (job) await call('cancelTransfer', { job })
  }
  const stopBtn = btn('Stop scan', Square, stop, 'secondary', 'Stop scan')
  stopBtn.hidden = true
  function selectReady(subset: Entry[]) {
    const group = new Set(subset)
    const names = new Set([
      ...reserved,
      ...rows.filter((r) => r.chosen && !group.has(r)).map((r) => r.profile.name.toLowerCase()),
    ])
    for (const r of subset) {
      r.chosen = !reason(r, names) && !ppk(r.profile)
      if (r.chosen) names.add(r.profile.name.toLowerCase())
    }
  }
  function toggleClient(id: string, label: string) {
    if (working) {
      if (job) return stop()
      return
    }
    const matches = rows.filter((r) => r.source === label)
    if (!matches.length) return load(id)
    const unselect = matches.some((r) => r.chosen)
    if (unselect) for (const r of matches) r.chosen = false
    else selectReady(matches)
    const n = matches.filter((r) => r.chosen).length
    scanResult.textContent =
      label +
      ' · ' +
      (unselect
        ? 'Deselected. Click again to select ready sessions.'
        : n + ' selected' + (!n ? ' · Check names and login methods.' : ''))
    search.value = ''
    filter.value = 'all'
    render()
  }
  async function load(source: string, portable?: { path: string; client: string }) {
    if (working || !hub.isConnected) return
    if (source === 'file' && !file.value.trim()) {
      file.focus()
      return toast('Choose a session file.', true)
    }
    working = true
    stopped = false
    stopBtn.disabled = false
    stopBtn.hidden = false
    review.inert = true
    reset.disabled = true
    for (const b of sourceButtons) b.disabled = true
    update()
    const targets = source === 'all' ? clients.map(([id]) => id) : [source]
    const pending: { id: string; label: string; data: Preview }[] = []
    const errors: string[] = []
    const before = rows.length
    let repeated = 0,
      total = 0,
      clipped = false
    const counts = (p: Stats) =>
      p.folders.toLocaleString() + ' folders · ' + p.files.toLocaleString() + ' candidate files'
    try {
      for (const id of targets) {
        if (stopped || !hub.isConnected) break
        const label =
          clients.find((c) => c[0] === id)?.[1] || (id === 'portable' ? 'Portable search' : 'File')
        scanResult.textContent = 'Looking for sessions · ' + label
        job = crypto.randomUUID()
        scanEvents.set(job, (e) => {
          if (!stopped) scanResult.textContent = counts(e) + ' · ' + e.profiles + ' sessions found'
        })
        try {
          const data = await call<Preview>('migrationPreview', {
            source: id,
            job,
            path: id === 'file' ? file.value.trim().replace(/^"|"$/g, '') : '',
            ...portable,
          })
          pending.push({ id, label, data })
        } catch (e) {
          if (!stopped)
            errors.push(label + ' · ' + (e instanceof Error ? e.message : 'Could not read sessions.'))
        } finally {
          scanEvents.delete(job)
          job = ''
        }
      }
      if (stopped || !hub.isConnected) {
        scanResult.textContent = 'Scan stopped. Your previous preview is unchanged.'
        return
      }
      const names = new Set([
        ...reserved,
        ...rows.filter((r) => r.chosen).map((r) => r.profile.name.toLowerCase()),
      ])
      for (const { id, label, data } of pending) {
        total += data.rows.length
        if (id === 'file') file.value = ''
        else if (id !== 'portable') {
          scanned.add(id)
          updateBadge(id, data.rows.length + ' found', data.rows.length > 0)
        }
        for (const r of data.rows) {
          const fingerprint = stamp(r)
          if (seen.has(fingerprint)) {
            repeated++
            continue
          }
          if (rows.length >= 1000) {
            clipped = true
            continue
          }
          seen.add(fingerprint)
          r.chosen = !reason(r, names) && !ppk(r.profile)
          if (r.chosen) names.add(r.profile.name.toLowerCase())
          rows.push(r)
        }
        for (const [why, n] of Object.entries(data.skipped))
          notices.add(label + ' · ' + n + ' skipped · ' + why)
        for (const line of data.warnings) notices.add(line)
      }
      if (clipped) notices.add('Preview full. Save or clear this batch before adding more.')
      const n = rows.length - before
      const title = source === 'all' ? 'All apps' : pending[0]?.label || 'Search'
      const stats = pending[0]?.data.stats
      scanResult.textContent =
        (stats
          ? counts(stats) + (stats.unreadable ? ' · ' + stats.unreadable + ' unavailable' : '')
          : title) +
        ' · ' +
        (!total
          ? errors.length
            ? 'Scan could not finish.'
            : 'No supported sessions. Try another folder or file.'
          : n +
            ' added to preview' +
            (repeated ? ' · ' + repeated + ' already listed' : '') +
            (clipped ? ' · Preview full' : ''))
      feedback.replaceChildren(
        ...errors.map((t) => div('migrationError', t)),
        ...[...notices].map((t) => div('', t)),
      )
      if (n) {
        search.value = ''
        filter.value = 'all'
      }
      render()
      if (!before) {
        list.scrollTop = 0
        if (n && window.innerHeight <= 680 && source !== 'file') expand(true)
      }
    } finally {
      for (const b of sourceButtons) b.disabled = false
      stopBtn.hidden = true
      reset.disabled = false
      review.inert = false
      working = false
      update()
    }
  }
  for (const [id, name, pic] of clients) {
    const indicator = span('migrationFound', 'Checking…')
    const b = btn('Scan ' + name, pic, () => toggleClient(id, name), 'migrationClient')
    b.setAttribute('aria-describedby', 'detected-' + id)
    indicator.id = 'detected-' + id
    b.append(div('migrationSourceText', el('b', '', name), indicator))
    indicators.set(id, indicator)
    picker.append(b)
    sourceButtons.push(b)
  }
  const scanAll = btn('Scan all apps', ScanSearch, () => load('all'), 'primary', 'Scan all apps')
  let closePicker: () => void
  let manual = false
  const paste = btn(
    'Paste addresses',
    ClipboardList,
    () => {
      manual = true
      closePicker()
    },
    'secondary',
    'Paste addresses',
  )
  const portable = btn(
    'Scan folder or drive',
    HardDrive,
    async () => {
      const selection = await portablePicker()
      if (selection) await load('portable', selection)
    },
    'secondary',
    'Scan folder or drive',
  )
  sourceButtons.push(scanAll, paste, portable)
  const browse = btn(
    'Browse session files',
    FolderOpen,
    async () => {
      const path = await pickKey('Choose a session export or SSH config')
      if (path) {
        file.value = path
        await load('file')
      }
    },
    'secondary',
    'Browse',
  )
  const preview = btn('Preview file', FileInput, () => load('file'), 'secondary', 'Preview file')
  file.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      preview.click()
    }
  }
  sourceButtons.push(browse, preview)
  const fromFile = div(
    'migrationFile',
    div('migrationHeading', icon(FolderInput), el('b', '', 'Use a file instead'), paste),
    el(
      'p',
      'muted',
      'Browse for a portable session file, .mxtsessions, .moba, .ini, .reg or an OpenSSH config. Up to 8 MiB.',
    ),
    div('importPath', file, browse, preview),
  )
  hub.append(
    div(
      'migrationNative',
      div('migrationHeading', icon(BookmarkPlus), el('b', '', 'Find saved sessions'), portable, scanAll),
      el(
        'p',
        'muted',
        'Click an app to select its ready sessions. Click it again to deselect. You can supply missing usernames when you open the session.',
      ),
      picker,
      div('scanActivity', scanResult, stopBtn),
    ),
    fromFile,
    div(
      'migrationTrust',
      icon(ShieldCheck),
      span(
        '',
        'Use Edit selected to set usernames and choose Password. Enter it once in MoonTerm to remember it. Importing never opens a connection.',
      ),
    ),
    feedback,
    review,
  )
  review.hidden = true
  let confirm: HTMLButtonElement
  while (true) {
    const result = panel('Import profiles', hub, 'Save selected', false, {
      search: true,
      validate: () => !confirm.disabled,
      bindClose: (close) => {
        closePicker = close
      },
    })
    const footer = hub.parentElement!.querySelector<HTMLElement>('.dialogActions')!
    confirm = footer.querySelector<HTMLButtonElement>('.primary')!
    footer.prepend(actions)
    update()
    if (!rows.length) void detect()
    scanAll.focus()
    if (!(await result)) {
      if (working) await stop()
      if (!manual) return
      manual = false
      const saved = await importProfiles(prefs, current)
      if (saved) return saved
      continue
    }
    const profiles = rows.filter((r) => r.chosen).map((r) => r.profile)
    try {
      return await call<Profile[]>('migrationSave', { profiles })
    } catch (err) {
      feedback.replaceChildren(
        span(
          'migrationError',
          err instanceof Error ? err.message : 'Could not save the selected profiles.',
        ),
      )
    }
  }
}
