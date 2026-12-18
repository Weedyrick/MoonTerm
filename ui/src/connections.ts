import {
  Cable,
  Globe,
  Monitor,
  Network,
  SquareTerminal,
  FolderOpen,
  Server,
  SlidersHorizontal,
  ChevronDown,
  RefreshCw,
  TriangleAlert,
  ShieldCheck,
  Radio,
  ArrowRight,
  Star,
} from 'lucide'
import {
  div,
  el,
  span,
  icon,
  call,
  btn,
  field,
  labeled,
  check,
  panel,
  toast,
  type Transport,
  type Profile,
  type LinkOptions,
  type Prefs,
} from './common'

import { themeNames } from './themes'
export const transports = {
  ssh: ['SSH', SquareTerminal, 22, 'Secure shell + SFTP'],
  terminal: ['SSH', SquareTerminal, 22, 'Secure shell'],
  sftp: ['SFTP', FolderOpen, 22, 'Secure file transfer'],
  serial: ['Serial', Cable, 1, 'Serial console'],
  telnet: ['Telnet', Globe, 23, 'Telnet console'],
  tcp: ['TCP', Network, 23, 'Raw TCP stream'],
  local: ['Local', Server, 1, 'Local shell'],
  rdp: ['RDP', Monitor, 3389, 'Remote desktop'],
} as const
export const kind = (p: Profile) => p.transport || 'ssh'
export const secure = (t: Transport) => t === 'ssh' || t === 'sftp' || t === 'terminal'
export const fileMode = (t: Transport) => t === 'ssh' || t === 'sftp'
export const readable = (p: Profile) => {
  const t = kind(p)
  if (t === 'serial') return p.host.toUpperCase() + ' · ' + (p.options?.baud || 115200) + ' baud'
  if (t === 'local')
    return p.options?.shell === 'cmd'
      ? 'Command Prompt'
      : p.options?.shell === 'wsl'
        ? 'WSL'
        : 'PowerShell'
  const name = p.host.includes(':') ? '[' + p.host + ']' : p.host
  return (secure(t) && p.user ? p.user + '@' : '') + name + ':' + p.port
}
export const defaults: LinkOptions = {
  timeout: 15,
  keepAlive: 30,
  missed: 3,
  compression: false,
  family: 'auto',
  directory: '',
  term: 'xterm-256color',
  lineEnd: 'cr',
  localEcho: false,
  backspace: 'del',
  baud: 115200,
  bits: 8,
  parity: 'none',
  stops: 1,
  flow: 'none',
  shell: 'powershell',
  desktop: 'window',
  group: '',
  favorite: false,
  palette: '',
  localForwards: '',
  remoteForwards: '',
  dynamicForwards: '',
  jump: '',
  startCommand: '',
}
const speeds = [
  110, 300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 28800, 38400, 57600, 115200, 128000, 230400,
  256000, 460800, 921600, 1000000, 1500000, 2000000, 3000000, 4000000,
]
function select(options: Record<string, string>) {
  const node = el('select')
  for (const [key, title] of Object.entries(options)) node.append(new Option(title, key))
  return node
}
function number(min: number, max: number, value: number) {
  const f = field('number', '', String(value))
  f.min = String(min)
  f.max = String(max)
  f.step = '1'
  f.required = true
  return f
}
export function baudInput(initial: number) {
  const f = number(50, 4000000, initial)
  const list = el('datalist')
  list.id = 'speed-' + crypto.randomUUID()
  f.setAttribute('list', list.id)
  f.ariaLabel = 'Baud rate'
  for (const n of speeds) list.append(new Option(String(n), String(n)))
  return { f, node: labeled('Baud rate', div('rateField', f, list)) }
}
export async function nameSession(p: Profile, remember = false) {
  const name = field('text', 'Display name', p.name || readable(p))
  name.maxLength = 100
  name.required = true
  const group = field('text', 'e.g. Production', p.options?.group || '')
  group.maxLength = 50
  const favorite = check('Pin to the top', !!p.options?.favorite)
  const content = div(
    'dialogBody',
    labeled('Session name', name),
    labeled('Group', group),
    favorite.node,
    span(
      'muted',
      remember
        ? 'This password will be encrypted for your Windows account and saved separately for this session.'
        : 'Only session settings will be saved. Password saving is optional in the connection form.',
    ),
  )
  if (
    !(await panel(p.name ? 'Update session' : 'Save session', content, 'Save', false, {
      validate: () => name.reportValidity() && name.value.trim().length > 0,
    }))
  )
    return false
  p.name = name.value.trim()
  p.options = { ...defaults, ...p.options, group: group.value.trim(), favorite: favorite.box.checked }
  return true
}
export class ConnectionFields {
  private strip = div('transportPicker')
  private row = div('transportFields')
  private extra = el('details', 'extraOptions')
  private protocol: HTMLElement
  private hostRow: HTMLElement
  private userRow: HTMLElement
  private credentials: HTMLElement
  private hint: HTMLElement
  private shared = div('optionBody')
  private serialPort = field('text', 'COM3', '')
  private names = el('datalist')
  private speed = baudInput(115200)
  private timeout = number(3, 120, 15)
  private alive = number(0, 3600, 30)
  private missed = number(1, 20, 3)
  private compression = check('Compress SSH traffic', false)
  private withFiles = check('Open SFTP with the terminal', true)
  private folder = field('text', 'Server home')
  private bits = select({ 5: '5', 6: '6', 7: '7', 8: '8' })
  private parity = select({ none: 'None', even: 'Even', odd: 'Odd' })
  private stops = select({ 1: '1', 2: '2' })
  private flow = select({ none: 'None', hardware: 'RTS / CTS', software: 'XON / XOFF' })
  private lineEnd = select({ cr: 'CR', crlf: 'CR + LF', lf: 'LF' })
  private backspace = select({ del: 'DEL · 127', bs: 'BS · 8' })
  private echo = check('Local echo', false)
  private family = select({ auto: 'Automatic', ipv4: 'IPv4 only', ipv6: 'IPv6 only' })
  private term = select({
    'xterm-256color': 'xterm-256color',
    xterm: 'xterm',
    vt100: 'vt100',
    linux: 'linux',
  })
  private local = select({
    powershell: 'Windows PowerShell',
    cmd: 'Command Prompt',
    wsl: 'Default WSL distribution',
  })
  private palette = select({ '': 'Use workspace theme', ...themeNames })
  private desktop = select({ window: 'Windowed', full: 'Full screen', multi: 'All monitors' })
  private jump = field('text', 'user@bastion:22 (optional)')
  private localForwards = el('textarea')
  private remoteForwards = el('textarea')
  private dynamicForwards = el('textarea')
  private startCommand = field('text', 'Optional command to run after login')
  private note = span('muted')
  private sshPort = 22
  private last: Transport = 'ssh'
  private portFor(kind: Transport) {
    return secure(kind) ? this.sshPort : transports[kind][2]
  }
  initialize(prefs: Prefs) {
    this.sshPort = prefs.sshPort
    const mode = prefs.defaultMode as Transport
    this.port.value = String(this.portFor(mode))
    this.user.value = prefs.defaultUser
    this.timeout.value = String(prefs.timeout)
    this.alive.value = String(prefs.keepAlive)
    this.missed.value = String(prefs.missed)
    this.family.value = prefs.family
    this.compression.box.checked = prefs.compression
    this.speed.f.value = String(prefs.defaultBaud)
    this.local.value = prefs.localShell
    this.choose(mode)
  }
  private group = ''
  private favorite = false
  get transport(): Transport {
    return this.last === 'ssh' && !this.withFiles.box.checked ? 'terminal' : this.last
  }
  constructor(
    private form: HTMLFormElement,
    private host: HTMLInputElement,
    private port: HTMLInputElement,
    private user: HTMLInputElement,
    private secret: HTMLInputElement,
    private connect: HTMLButtonElement,
    hint: HTMLElement,
  ) {
    this.hint = hint
    this.protocol = form.querySelector('.protocol')!
    this.hostRow = form.querySelector('.hostGrid')!
    this.userRow = form.querySelector('.formGrid')!
    this.credentials = form.querySelector('.credentials')!
    this.names.id = 'ports-' + crypto.randomUUID()
    for (const [area, placeholder] of [
      [this.localForwards, '8080:127.0.0.1:80 (one per line)'],
      [this.remoteForwards, '9000:localhost:9000 (one per line)'],
      [this.dynamicForwards, '1080 (one per line)'],
    ] as const) {
      area.placeholder = placeholder
      area.rows = 2
      area.spellcheck = false
    }
    this.jump.spellcheck = false
    this.startCommand.spellcheck = false
    this.serialPort.ariaLabel = 'COM port'
    this.serialPort.setAttribute('list', this.names.id)
    this.serialPort.pattern = '[Cc][Oo][Mm][1-9][0-9]{0,4}'
    this.serialPort.required = true
    for (const t of Object.keys(transports) as Transport[]) {
      if (t === 'terminal') continue
      const [label, pic] = transports[t]
      const b = btn(transports[t][3], pic, () => this.choose(t), 'transport', label)
      b.dataset.transport = t
      this.strip.append(b)
    }
    this.extra.append(
      el(
        'summary',
        '',
        icon(SlidersHorizontal, 15),
        'Connection settings',
        span('spacer'),
        icon(ChevronDown, 15),
      ),
      this.shared,
    )
    this.form.querySelector('.hero')!.after(this.strip)
    this.credentials.after(this.row, this.extra)
    this.withFiles.box.onchange = () => {
      this.draw()
      this.form.dispatchEvent(new Event('refreshLogin'))
    }
    this.host.onchange = () => this.parseAddress()
    this.host.addEventListener('paste', () => setTimeout(() => this.parseAddress(), 0))
    this.bits.value = '8'
    this.choose('ssh')
  }
  parseAddress() {
    if (this.last === 'local' || this.last === 'serial') return
    const str = this.host.value.trim()
    const m =
      /^(?:(ssh|sftp|tcp|telnet|rdp):\/\/)?(?:([^@\s:/]+)@)?(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9._-]+)(?::([0-9]{1,5}))?(\/[^?#]*)?$/i.exec(
        str,
      )
    if (!m) return
    const mode = (m[1]?.toLowerCase() || this.last) as Transport
    if ((m[2] && !secure(mode)) || (m[5] && m[5] !== '/' && mode !== 'sftp')) return
    if (m[1] && mode !== this.last) this.choose(mode)
    if (m[2] && this.user.value !== m[2]) {
      this.user.value = m[2]
      this.user.dispatchEvent(new Event('input', { bubbles: true }))
    }
    this.host.value = m[3].replace(/^\[(.*)\]$/, '$1')
    if (m[4]) this.port.value = m[4]
    if (m[5] && mode === 'sftp') {
      this.folder.value = m[5]
      this.extra.open = true
    }
  }
  private async scan() {
    const list = await call<string[]>('ports')
    this.names.replaceChildren(...list.map((p) => new Option(p, p)))
    if (!this.serialPort.value && list.length === 1) this.serialPort.value = list[0]
    this.note.textContent = list.length
      ? 'Detected ports · ' + list.join(' · ')
      : 'No COM ports detected. Enter a port or refresh after plugging in a device.'
  }
  choose(transport: Transport, restore = false) {
    const t = transport === 'terminal' ? 'ssh' : transport
    if (!(t in transports)) return
    if (!restore && this.last !== t) {
      if (this.port.value === String(this.portFor(this.last)) || !this.port.value)
        this.port.value = String(this.portFor(t))
      this.secret.value = ''
      this.lineEnd.value = t === 'telnet' ? 'crlf' : 'cr'
      this.backspace.value = t === 'serial' ? 'bs' : 'del'
      this.echo.box.checked = false
      this.extra.open = false
    }
    this.withFiles.box.checked = transport !== 'terminal'
    this.last = t
    this.draw()
    this.form.dispatchEvent(new Event('refreshLogin'))
    if (t === 'serial') this.scan().catch((e) => (this.note.textContent = e.message))
  }
  private draw() {
    const t = this.transport
    const ssh = secure(t),
      serial = t === 'serial',
      local = t === 'local',
      raw = t === 'tcp' || t === 'telnet'
    const address = !(serial || local)
    const [label, pic, , desc] = transports[t]
    this.protocol.replaceChildren(icon(pic, 16), desc.toUpperCase())
    this.form.querySelector<HTMLElement>('.formError')!.hidden = true
    this.form.dataset.transport = t
    this.strip.querySelectorAll('button').forEach((b) => {
      const current = b.dataset.transport === this.last
      b.classList.toggle('selected', current)
      b.setAttribute('aria-pressed', String(current))
    })
    this.hostRow.hidden = !address
    this.userRow.hidden = this.credentials.hidden = !ssh
    const auth = this.userRow.querySelector('select')!
    auth.options[3].disabled = t === 'sftp'
    if (t === 'sftp' && auth.selectedIndex === 3) {
      auth.selectedIndex = 0
      auth.dispatchEvent(new Event('change'))
    }
    this.host.required = this.port.required = address
    // SSH and terminal sessions may leave the username empty; Connect then asks for it in the tab.
    this.user.required = t === 'sftp'
    this.port.disabled = !address
    this.host.placeholder = ssh ? 'Hostname, IP or user@host:port' : 'Hostname or IP address'
    this.host.title = 'Paste an SSH, SFTP, TCP, Telnet or RDP address. Review before connecting.'
    this.row.replaceChildren()
    this.shared.replaceChildren()
    this.row.hidden = ssh
    this.extra.hidden = t === 'rdp'
    const grid = (...children: HTMLElement[]) => div('optionGrid', ...children)
    if (serial) {
      const control = div(
        'inputIcon',
        icon(Cable, 17),
        this.serialPort,
        this.names,
        btn('Refresh COM ports', RefreshCw, () => this.scan()),
      )
      this.row.append(
        div('formGrid', labeled('COM port', control), this.speed.node),
        this.note,
        grid(
          labeled('Data bits', this.bits),
          labeled('Parity', this.parity),
          labeled('Stop bits', this.stops),
          labeled('Flow control', this.flow),
        ),
      )
    }
    if (local)
      this.row.append(
        labeled('Local shell', this.local),
        div('authInfo', icon(SquareTerminal), 'Opens on this PC under your Windows account.'),
      )
    if (t === 'rdp')
      this.row.append(
        labeled('Display', this.desktop),
        div('authInfo', icon(Monitor), 'Windows Remote Desktop opens separately and handles sign-in.'),
      )
    if (raw)
      this.row.append(
        div(
          'clearWarning',
          icon(TriangleAlert),
          label + ' traffic is unencrypted. Use a trusted network and avoid sensitive input.',
        ),
      )
    if (ssh) {
      this.shared.append(
        grid(
          labeled('Timeout (s)', this.timeout),
          labeled('Keepalive (s)', this.alive),
          labeled('Missed replies', this.missed),
        ),
        grid(
          labeled('Address family', this.family),
          ...(t !== 'sftp' ? [labeled('Terminal type', this.term)] : []),
        ),
      )
      if (t !== 'sftp') this.shared.append(this.withFiles.node)
      if (fileMode(t)) this.shared.append(labeled('SFTP start directory', this.folder))
      this.shared.append(
        labeled('Jump host', this.jump),
        grid(
          labeled('Local forwards (-L)', this.localForwards),
          labeled('Remote forwards (-R)', this.remoteForwards),
        ),
        grid(
          labeled('Dynamic forwards (-D)', this.dynamicForwards),
          labeled('Run after login', this.startCommand),
        ),
        span('muted', 'Forward rules: [bind:]port:host:hostport or [bind:]port for dynamic. Empty means off.'),
      )
      this.shared.append(this.compression.node, span('muted', 'Set keepalive to 0 to disable it.'))
    } else if (raw)
      this.shared.append(
        grid(
          labeled('Timeout (s)', this.timeout),
          labeled('Address family', this.family),
          ...(t === 'telnet' ? [labeled('Terminal type', this.term)] : []),
        ),
      )
    if (serial || raw)
      this.shared.append(
        grid(labeled('Enter sends', this.lineEnd), labeled('Backspace', this.backspace)),
        this.echo.node,
      )
    if (t !== 'sftp' && t !== 'rdp') this.shared.append(labeled('Terminal theme', this.palette))
    this.hint.replaceChildren(
      icon(ssh ? ShieldCheck : Radio, 15),
      ssh
        ? 'Password saving is optional. Key passphrases stay temporary.'
        : serial
          ? 'Opening a serial port may reset some devices.'
          : local
            ? 'Local shell profiles only start on request.'
            : t === 'rdp'
              ? 'MoonTerm does not handle your Windows password.'
              : 'Single-host connection · No automatic retries',
    )
    this.resetButton()
  }
  resetButton() {
    this.connect.replaceChildren(
      this.transport === 'local' ? 'Start shell' : this.transport === 'rdp' ? 'Open RDP' : 'Connect',
      icon(ArrowRight),
    )
  }
  restore(p: Profile) {
    const o = { ...defaults, ...p.options }
    this.group = o.group
    this.favorite = o.favorite
    this.timeout.value = String(o.timeout)
    this.alive.value = String(o.keepAlive)
    this.missed.value = String(o.missed)
    this.compression.box.checked = o.compression
    this.family.value = o.family
    this.term.value = o.term
    this.lineEnd.value = o.lineEnd
    this.echo.box.checked = o.localEcho
    this.backspace.value = o.backspace
    this.folder.value = o.directory
    this.speed.f.value = String(o.baud)
    this.bits.value = String(o.bits)
    this.parity.value = o.parity
    this.stops.value = String(o.stops)
    this.flow.value = o.flow
    this.local.value = o.shell
    this.desktop.value = o.desktop
    this.palette.value = o.palette
    this.jump.value = o.jump || ''
    this.localForwards.value = o.localForwards || ''
    this.remoteForwards.value = o.remoteForwards || ''
    this.dynamicForwards.value = o.dynamicForwards || ''
    this.startCommand.value = o.startCommand || ''
    if (kind(p) === 'serial') this.serialPort.value = p.host.toUpperCase()
    if (kind(p) === 'local' || kind(p) === 'serial') this.host.value = ''
    this.choose(kind(p), true)
  }
  mark(p: Profile) {
    this.group = p.options?.group || ''
    this.favorite = !!p.options?.favorite
  }
  speedChanged(baud: number) {
    this.speed.f.value = String(baud)
  }
  profile(base: Profile): Profile {
    const transport = this.transport
    const options: LinkOptions = {
      timeout: Number(this.timeout.value) || defaults.timeout,
      keepAlive: Number(this.alive.value),
      missed: Number(this.missed.value) || defaults.missed,
      compression: this.compression.box.checked,
      family: this.family.value,
      directory: fileMode(transport) ? this.folder.value.trim() : '',
      term: this.term.value,
      lineEnd: this.lineEnd.value,
      localEcho: this.echo.box.checked,
      backspace: this.backspace.value,
      baud: Number(this.speed.f.value) || defaults.baud,
      bits: Number(this.bits.value),
      parity: this.parity.value,
      stops: Number(this.stops.value),
      flow: this.flow.value,
      shell: this.local.value,
      desktop: this.desktop.value,
      group: this.group,
      favorite: this.favorite,
      palette: this.palette.value,
      localForwards: secure(transport) ? this.localForwards.value.trim() : '',
      remoteForwards: secure(transport) ? this.remoteForwards.value.trim() : '',
      dynamicForwards: secure(transport) ? this.dynamicForwards.value.trim() : '',
      jump: secure(transport) ? this.jump.value.trim() : '',
      startCommand: ['ssh', 'terminal'].includes(transport) ? this.startCommand.value.trim() : '',
    }
    const host =
      transport === 'serial'
        ? this.serialPort.value.trim().toUpperCase()
        : transport === 'local'
          ? options.shell
          : base.host
    return {
      ...base,
      host,
      port: transport === 'serial' || transport === 'local' ? 1 : base.port,
      transport,
      options,
      ...(secure(transport) ? {} : { user: '', auth: 'agent', key: '' }),
    }
  }
}
