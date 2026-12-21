import { Check, TriangleAlert, FolderInput, ShieldCheck } from 'lucide'
import {
  div,
  span,
  el,
  icon,
  field,
  labeled,
  panel,
  call,
  type Prefs,
  type Profile,
  type Transport,
} from './common'
import { defaults, readable, transports, secure } from './connections'
export async function importProfiles(prefs: Prefs, saved: Profile[]) {
  if (document.querySelector('.addressList')) return
  const input = el('textarea')
  input.ariaLabel = 'Server addresses'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.maxLength = 32768
  input.placeholder =
    'Web 01 | admin@web.example.org:2222\nBackups | sftp://ops@files.example.org/archive\nvnc://studio.example.org:5900\nrdp://desktop.example.org'
  const group = field('text', 'Optional group')
  group.maxLength = 40
  const user = field('text', 'For SSH or SFTP', prefs.defaultUser)
  user.maxLength = 128
  const table = div('importRows'),
    count = span('muted')
  const body = div(
    'dialogBody addressList',
    div('row', icon(FolderInput, 20), el('strong', '', 'Add multiple saved sessions')),
    span(
      'muted',
      'Use one address per line. Add a name before | if you like. Supports SSH, SFTP, VNC, RDP, TCP and Telnet. Omit all passwords and private keys.',
    ),
    input,
    div('formGrid', labeled('Group', group), labeled('Default SSH user', user)),
    count,
    table,
    div(
      'importHelp',
      icon(ShieldCheck),
      span(
        '',
        'SSH uses your agent or default identity. Review sign-in on each tab. Importing never connects to a server.',
      ),
    ),
  )
  let profiles: Profile[] = [],
    invalid = 0
  const rebuild = () => {
    profiles = []
    invalid = 0
    table.replaceChildren()
    const lines = input.value
      .split(/\r?\n/)
      .map((x, i) => ({ n: i + 1, x: x.trim() }))
      .filter((v) => v.x && !v.x.startsWith('#'))
    if (lines.length > 100) {
      count.textContent = 'Import at most 100 addresses at a time.'
      return
    }
    const names = new Set(saved.map((s) => s.name.toLowerCase()))
    for (const { n, x } of lines) {
      const parse = () => {
        const parts = x.split('|')
        const address = parts.pop()!.trim()
        const alias = parts[0]?.trim() || ''
        if (parts.length > 1 || alias.length > 100 || /[\x00-\x1f]/.test(alias))
          return 'Invalid display name'
        const m =
          /^(?:(ssh|sftp|tcp|telnet|vnc|rdp):\/\/)?(?:([^@\s:/]+)@)?(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9._-]+)(?::(\d{1,5}))?(\/[^?#]*)?$/i.exec(
            address,
          )
        if (!m || m[3].startsWith('-')) return 'Use a single hostname or address without a password'
        const transport = (m[1]?.toLowerCase() || 'ssh') as Transport
        const port = m[4] ? Number(m[4]) : secure(transport) ? prefs.sshPort : transports[transport][2]
        const host = m[3].replace(/^\[(.*)\]$/, '$1')
        if (!port || port > 65535) return 'Port must be between 1 and 65535'
        if (m[5] && transport !== 'sftp' && m[5] !== '/') return 'Only SFTP accepts a folder'
        if (!secure(transport) && m[2]) return 'Remove the username from this address'
        const username = secure(transport) ? m[2] || user.value.trim() : ''
        if (secure(transport) && (!username || /[\s:@/]/.test(username) || username.startsWith('-')))
          return 'Enter a valid SSH user'
        const profile: Profile = {
          host,
          port,
          user: username,
          id: crypto.randomUUID(),
          name: '',
          auth: 'agent',
          key: '',
          transport,
          options: {
            ...defaults,
            group: group.value.trim(),
            timeout: prefs.timeout,
            keepAlive: prefs.keepAlive,
            missed: prefs.missed,
            family: prefs.family,
            compression: prefs.compression,
            directory: transport === 'sftp' ? m[5] || '' : '',
            lineEnd: transport === 'telnet' ? 'crlf' : 'cr',
          },
        }
        profile.name = alias || readable(profile)
        if (profile.name.length > 100) return 'Choose a shorter display name'
        if (names.has(profile.name.toLowerCase()))
          return 'Duplicate name. Add a different display name before |'
        names.add(profile.name.toLowerCase())
        profiles.push(profile)
        return ''
      }
      const msg = parse()
      if (msg) {
        invalid++
        table.append(div('row red', icon(TriangleAlert, 14), 'Line ' + n + ' · ' + msg))
      } else {
        const p = profiles.at(-1)!
        table.append(
          div(
            'row',
            icon(Check, 15),
            span('truncate grow', p.name),
            span('muted truncate', transports[p.transport!][0] + ' · ' + readable(p)),
          ),
        )
      }
    }
    count.textContent =
      profiles.length +
      ' ready to save' +
      (invalid ? ' · Fix ' + invalid + ' invalid ' + (invalid === 1 ? 'entry' : 'entries') : '')
  }
  input.oninput = group.oninput = user.oninput = rebuild
  rebuild()
  const result = panel('Import session list', body, 'Save sessions', false, {
    search: true,
    validate: () => {
      rebuild()
      return !invalid && profiles.length > 0
    },
  })
  input.focus()
  if (await result) return await call<Profile[]>('importProfiles', { profiles })
}
