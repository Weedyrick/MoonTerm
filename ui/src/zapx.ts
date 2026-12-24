import { Cloud, ExternalLink, Server, ShieldCheck } from 'lucide'
import {
  btn,
  call,
  div,
  el,
  field,
  icon,
  labeled,
  panel,
  span,
  type Prefs,
  type Profile,
} from './common'
import { defaults } from './connections'
import { raisePanel } from './panels'
import { manageServer } from './zapxManage'

let dismiss: (() => void) | undefined
export function closeZapx() {
  dismiss?.()
}

type ServerInfo = {
  id: string
  game?: string
  name: string
  region: string
  status: string
  host: string | null
  windows: boolean
}

export function zapxProfile(
  server: ServerInfo,
  transport: 'ssh' | 'sftp' | 'rdp',
  prefs: Prefs,
): Profile {
  if (!server.host) throw new Error('No server address available.')
  return {
    id: crypto.randomUUID(),
    name: server.name || server.host,
    host: server.host,
    port: transport === 'rdp' ? 3389 : prefs.sshPort,
    transport,
    user: transport === 'rdp' ? '' : prefs.defaultUser,
    auth: 'agent',
    key: '',
    options: {
      ...defaults,
      group: 'ZapX',
      timeout: prefs.timeout,
      keepAlive: prefs.keepAlive,
      missed: prefs.missed,
      family: prefs.family,
      compression: prefs.compression,
    },
  }
}

export async function zapx(prefs: Prefs, open: (profile?: Profile) => void) {
  if (raisePanel('zapxHub')) return
  const kind = el('select')
  kind.append(
    new Option('VPS', 'vps'),
    new Option('Dedicated servers', 'dedicated'),
    new Option('Game servers', 'game'),
  )
  const key = field('password', 'zapx_…')
  key.maxLength = 512
  const search = field('search', 'Filter by name, IP, region or status')
  search.ariaLabel = 'Filter ZapX servers'
  const status = span('muted', 'Select a server type and enter your personal API key.')
  status.setAttribute('role', 'status')
  const list = div('zapxList')
  let servers: ServerInfo[] = []
  let sessionKey = ''
  let dispose = () => {}
  const detail = div('zapxDetail')
  let close: () => void
  function render() {
    dispose()
    const query = search.value.trim().toLowerCase()
    const visible = servers.filter((s) =>
      [s.name, s.host, s.region, s.status].some((v) => v?.toLowerCase().includes(query)),
    )
    status.textContent = servers.length
      ? visible.length + ' of ' + servers.length + ' servers · Review settings before connecting'
      : 'No servers of this type are visible to this key.'
    list.replaceChildren()
    for (const s of visible) {
      const actions = div('zapxActions')
      if (s.host) {
        const modes = s.windows ? (['rdp', 'ssh', 'sftp'] as const) : (['ssh', 'sftp', 'rdp'] as const)
        for (const mode of modes) {
          const label = mode.toUpperCase()
          actions.append(
            btn(
              'Review ' + label + ' for ' + s.host,
              null,
              () => {
                if (!list.isConnected) return
                const profile = zapxProfile(s, mode, prefs)
                close()
                open(profile)
              },
              mode === modes[0] ? 'primary' : 'secondary',
              label,
            ),
          )
        }
      }
      if (s.id)
        actions.append(
          btn(
            'Manage ' + s.name,
            Server,
            () => {
              if (!sessionKey || !actions.isConnected) return
              dispose()
              list.hidden = search.hidden = true
              status.textContent = 'Server management'
              dispose = manageServer(
                detail,
                s,
                kind.value,
                () => sessionKey,
                () => {
                  list.hidden = search.hidden = false
                  render()
                },
              )
            },
            'secondary',
            'Manage',
          ),
        )
      list.append(
        div(
          'zapxCard',
          div(
            'row',
            icon(Server),
            el('strong', 'grow truncate', s.name || 'Unnamed server'),
            span('zapxBadge', s.status || 'Unknown'),
          ),
          el('code', '', s.game || s.host || 'No IP assigned'),
          span('muted', s.region),
          actions,
        ),
      )
    }
  }
  function reset() {
    sessionKey = ''
    dispose()
    list.hidden = false
    servers = []
    search.value = ''
    search.hidden = true
    list.replaceChildren()
    status.classList.remove('red')
    status.textContent = 'Enter your personal API key to load servers.'
  }
  kind.onchange = reset
  key.oninput = reset
  search.hidden = true
  search.oninput = render
  async function fetchServers(verifyOnly = false) {
    if (load.disabled || !key.isConnected) return
    reset()
    const token = key.value.trim()
    key.value = ''
    if (!/^zapx_[!-~]{1,507}$/.test(token)) {
      status.textContent = 'Enter a ZapX API key starting with zapx_.'
      key.focus()
      return
    }
    verify.disabled = load.disabled = key.disabled = kind.disabled = true
    status.textContent = verifyOnly ? 'Checking API access…' : 'Loading servers…'
    try {
      if (verifyOnly) {
        await call('zapxAction', { kind: kind.value, token, action: 'verify' })
        status.textContent = 'API key verified by ZapX. Enter it again to load servers.'
        return
      }
      const result = await call<ServerInfo[]>('zapxInventory', { kind: kind.value, token })
      if (!list.isConnected) return
      sessionKey = result.length ? token : ''
      servers = result
      search.hidden = !servers.length
      render()
      if (servers.length) search.focus()
    } catch (error) {
      status.classList.add('red')
      status.textContent = error instanceof Error ? error.message : 'Unable to load ZapX servers.'
    } finally {
      verify.disabled = load.disabled = key.disabled = kind.disabled = false
    }
  }
  const load = btn('Load ZapX servers', Cloud, () => fetchServers(), 'primary', 'Load servers')
  const verify = btn(
    'Check personal key with ZapX',
    ShieldCheck,
    () => fetchServers(true),
    'secondary',
    'Test key',
  )
  key.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing && !e.repeat) {
      e.preventDefault()
      load.click()
    }
  }
  const body = div(
    'dialogBody zapxHub',
    div(
      'zapxIntro',
      icon(ShieldCheck, 22),
      div(
        '',
        el('strong', '', 'ZapX account access'),
        el(
          'p',
          '',
          'Use a personal key from Settings → API Access. Grant only the permissions you need. Close this panel to forget the key.',
        ),
      ),
    ),
    labeled('Server type', kind),
    labeled('Personal API key', key),
    div(
      'zapxActions',
      load,
      verify,
      btn(
        'Open ZapX API guide in browser',
        ExternalLink,
        () => call('zapxHelp'),
        'secondary',
        'API guide',
      ),
      btn(
        'Set up a session without an API key',
        null,
        () => {
          close()
          open()
        },
        'secondary',
        'Manual setup',
      ),
    ),
    status,
    search,
    list,
    detail,
  )
  await panel('ZapX servers', body, 'Close', false, {
    search: true,
    cancel: '',
    bindClose: (fn) => {
      dismiss = close = fn
    },
  })
  if (dismiss === close!) dismiss = undefined
  key.value = ''
  reset()
}
