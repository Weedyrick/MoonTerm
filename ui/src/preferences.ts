import { version } from '../package.json'
import {
  Monitor,
  Cable,
  SquareTerminal,
  Files,
  Activity,
  Search,
  RotateCcw,
  ShieldCheck,
  Gauge,
  Keyboard,
  type IconNode,
} from 'lucide'
import { el, div, btn, span, field, icon, panel, additions, toast, type Prefs } from './common'
import { raisePanel } from './panels'
import { resolveTheme, themeNames } from './themes'

const factory: Prefs = {
  ...additions,
  fontSize: 14,
  scrollback: 10000,
  cursor: 'block',
  blink: true,
  hidden: false,
  copy: false,
  theme: 'dark',
  density: 'normal',
  ligatures: false,
}
export const fontStack = (prefs: Prefs) => '"' + prefs.font + '", "JetBrains Mono", Consolas, monospace'
export const withDefaults = (value: Prefs) => ({ ...factory, ...value })
type Group = 'Workspace' | 'Connections' | 'Terminal' | 'Files & editor' | 'Monitoring'
type Choice = Record<string, string>
type Spec = [keyof Prefs, string, string, Choice | [number, number] | 'switch' | 'text']
const list = (arr: number[], suffix = '') => Object.fromEntries(arr.map((n) => [String(n), n + suffix]))
const groups: [Group, IconNode, string, Spec[]][] = [
  [
    'Workspace',
    Monitor,
    'Choose how MoonTerm looks and opens.',
    [
      [
        'theme',
        'Color theme',
        'Applies to the workspace and terminals without a custom palette.',
        themeNames,
      ],
      [
        'density',
        'Interface density',
        'Adjust spacing in lists and toolbars.',
        { normal: 'Comfortable', compact: 'Compact' },
      ],
      [
        'artwork',
        'Connection header',
        'Change the artwork on connection forms.',
        { mountains: 'Moonrise', aurora: 'Northern lights', plain: 'Minimal' },
      ],
      [
        'startup',
        'On launch',
        'Restored tabs always start disconnected.',
        { restore: 'Last saved layout', blank: 'New session' },
      ],
      [
        'sidebarWidth',
        'Sidebar width',
        'In pixels. Dragging the sidebar also saves its width.',
        [220, 540],
      ],
      ['startCollapsed', 'Hide sidebar on launch', 'Toggle it with Ctrl+Shift+B.', 'switch'],
      ['motion', 'Interface animations', 'Turn off decorative transitions and motion.', 'switch'],
    ],
  ],
  [
    'Connections',
    Cable,
    'Choose how saved sessions open and set defaults for new connections.',
    [
      [
        'savedOpen',
        'Opening a saved SSH or SFTP session',
        'Applies when you select one session. Groups and restored workspaces always open disconnected.',
        { connect: 'Connect when ready', prompt: 'Ask every time', edit: 'Review connection settings' },
      ],
      [
        'defaultMode',
        'New session type',
        'A new tab opens the selected form. It never connects automatically.',
        {
          ssh: 'SSH + SFTP',
          terminal: 'SSH terminal only',
          sftp: 'SFTP',
          serial: 'Serial',
          telnet: 'Telnet',
          tcp: 'Raw TCP',
          local: 'Local shell',
          vnc: 'VNC',
          rdp: 'Remote Desktop',
        },
      ],
      [
        'limitAgent',
        'Limit SSH agent keys',
        'Only offer default or configured OpenSSH identities. This helps avoid too many authentication failures. Turn off for other agent keys.',
        'switch',
      ],
      ['defaultUser', 'SSH username', 'Optional. Passwords and passphrases are excluded.', 'text'],
      ['sshPort', 'SSH and SFTP port', 'Used unless the address includes a port.', [1, 65535]],
      [
        'family',
        'Address family',
        'Applies to SSH, SFTP, VNC, Telnet and TCP.',
        { auto: 'Automatic', ipv4: 'IPv4 only', ipv6: 'IPv6 only' },
      ],
      [
        'timeout',
        'Connect timeout',
        'Seconds to wait for a connection, including the host key check.',
        [3, 120],
      ],
      [
        'keepAlive',
        'SSH keepalive',
        'Seconds between probes on idle SSH links. Set to 0 to turn off.',
        [0, 3600],
      ],
      ['missed', 'Unanswered keepalives', 'How many unanswered probes OpenSSH tolerates.', [1, 20]],
      ['compression', 'SSH compression', 'Ask OpenSSH to compress network traffic.', 'switch'],
      [
        'defaultBaud',
        'Serial baud rate',
        'Your device and driver must support the speed.',
        [50, 4000000],
      ],
      [
        'localShell',
        'Local shell',
        'Runs only when you choose Start shell.',
        { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'Default WSL' },
      ],
    ],
  ],
  [
    'Terminal',
    SquareTerminal,
    'Changes apply to open terminals. Each tab keeps its own zoom.',
    [
      [
        'font',
        'Monospace font',
        'Unavailable fonts fall back to the bundled JetBrains Mono.',
        {
          'JetBrains Mono': 'JetBrains Mono',
          'Cascadia Mono': 'Cascadia Mono',
          Consolas: 'Consolas',
          'Lucida Console': 'Lucida Console',
        },
      ],
      ['fontSize', 'Text size', 'Terminal font size in pixels.', [10, 28]],
      [
        'lineHeight',
        'Line height',
        'Percentage of the selected font size.',
        list([100, 110, 117, 125, 135, 150], '%'),
      ],
      [
        'scrollback',
        'Scrollback',
        'Lines kept per terminal. Lowering this discards older output.',
        list([1000, 5000, 10000, 25000, 50000, 100000]),
      ],
      ['cursor', 'Cursor shape', '', { block: 'Block', bar: 'Bar', underline: 'Underline' }],
      ['blink', 'Blink cursor', '', 'switch'],
      ['ligatures', 'Font ligatures', 'Combine supported character pairs.', 'switch'],
      [
        'gpu',
        'WebGL acceleration',
        'Disable to use the fallback renderer on systems with display issues.',
        'switch',
      ],
      [
        'linuxSuggestions',
        'Linux command suggestions',
        'Local hints at SSH shell prompts. Ctrl+Space shows choices. Right Arrow inserts text. Tab stays with the shell.',
        { auto: 'As I type', manual: 'Ctrl+Space only', off: 'Off' },
      ],
      [
        'rightClick',
        'Right click',
        'Copy selected text or paste when nothing is selected.',
        { smart: 'Copy or paste', menu: 'Show menu', copy: 'Copy only' },
      ],
      [
        'copy',
        'Copy on selection',
        'Selecting terminal text writes to the Windows clipboard.',
        'switch',
      ],
      [
        'confirmPaste',
        'Confirm every paste',
        'Multiline and control-character pastes always require confirmation.',
        'switch',
      ],
      [
        'bell',
        'Terminal bell',
        'Show a visual alert on the tab when the shell rings the bell.',
        { flash: 'Flash tab', silent: 'Silent' },
      ],
    ],
  ],
  [
    'Files & editor',
    Files,
    'Control the SFTP sidebar and remote text editor.',
    [
      [
        'fileSidebar',
        'Open Files with SSH',
        'Show remote files first in combined SSH sessions.',
        'switch',
      ],
      ['hidden', 'Show hidden files', 'Include dotfiles in the remote file list.', 'switch'],
      ['editorSize', 'Editor font size', 'Text and hex viewers, in pixels.', [10, 28]],
      ['editorWrap', 'Wrap lines', 'Default for newly opened documents.', 'switch'],
      ['tabWidth', 'Tab width', 'Number of columns in the editor.', list([2, 4, 8])],
      [
        'indent',
        'Indent using',
        'Applies when the editor creates a new indentation.',
        { spaces: 'Spaces', tabs: 'Tabs' },
      ],
    ],
  ],
  [
    'Monitoring',
    Activity,
    'Sampling starts when you choose Monitor on a connected SFTP session.',
    [
      [
        'monitorEvery',
        'Default sample interval',
        'Applies to new sessions. Larger intervals use less traffic.',
        list([2, 5, 10, 30], ' seconds'),
      ],
      [
        'monitorLimit',
        'Default resource alert',
        'Warn when CPU, memory or root disk usage reaches this level twice in a row. Applies to new sessions.',
        { 0: 'Off', ...list([70, 80, 90, 95], '%') },
      ],
      [
        'rateUnit',
        'Traffic rates',
        'Applies to session and server speeds. Totals stay in bytes.',
        { bytes: 'Bytes per second', bits: 'Bits per second' },
      ],
      [
        'monitorHistory',
        'Chart window',
        'Display the latest samples in each traffic graph.',
        list([30, 60, 90, 120], ' samples'),
      ],
    ],
  ],
]
type RecordField = {
  key: keyof Prefs
  node: HTMLElement
  page: HTMLElement
  group: Group
  input: HTMLInputElement | HTMLSelectElement
  read: () => unknown
  write: (n: unknown) => void
}
export async function preferences(
  initial: Prefs,
  save: (changes: Partial<Prefs>) => Promise<void>,
  safety: () => unknown,
  shortcuts: () => unknown,
  section: Group = 'Workspace',
) {
  if (raisePanel('settingsHub')) return
  const query = field('search', 'Find a setting')
  query.ariaLabel = 'Find a setting'
  const nav = div('settingsNav', div('inputIcon', icon(Search, 15), query))
  const main = div('settingsContent'),
    body = div('settingsHub', nav, main)
  const rows: RecordField[] = []
  const pages = new Map<Group, { page: HTMLElement; button: HTMLButtonElement; count: HTMLElement }>()
  const count = span('muted'),
    empty = div('empty', icon(Search, 26), 'No matching settings')
  const swatch = div('miniDesk'),
    terminal = div('terminalPreview')
  const current = () => Object.fromEntries(rows.map((r) => [r.key, r.read()])) as Prefs
  const dirty = () => rows.filter((r) => initial[r.key] !== r.read())
  const changed = () => {
    const val = current(),
      all = dirty()
    count.textContent = all.length
      ? all.length + ' unsaved ' + (all.length === 1 ? 'change' : 'changes')
      : 'Saved on this PC'
    for (const r of rows) r.node.classList.toggle('adjusted', all.includes(r))
    for (const [group, v] of pages) v.count.hidden = !all.some((r) => r.group === group)
    const t = resolveTheme(val.theme)
    for (const x of [swatch, terminal]) {
      x.style.setProperty('--sample', t.accent)
      x.style.setProperty('--sample-bg', t.bg)
      x.style.setProperty('--sample-side', t.panel)
      x.style.setProperty('--sample-fg', t.fg)
    }
    swatch.replaceChildren(
      div('miniSide', span(), span(), span()),
      div(
        'miniContent',
        span('miniTab', themeNames[val.theme]),
        el('code', '', span('', '❯ '), 'ssh operator@server'),
      ),
    )
    terminal.style.fontFamily = fontStack(val)
    terminal.style.fontSize = Math.max(10, Math.min(28, val.fontSize)) + 'px'
    terminal.style.lineHeight = String(val.lineHeight / 100)
    terminal.replaceChildren(
      div('', span('', 'operator@server'), ' ~ $ uptime'),
      div('', 'up 24 days · load 0.21'),
      div('', span('', '~ $ '), span('sampleCursor ' + val.cursor)),
    )
  }
  const draw = () => {
    const term = query.value.toLowerCase().trim()
    let any = false
    for (const [name, { page, button }] of pages) {
      const active = name === section && !term
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
      let shown = false
      for (const row of rows.filter((r) => r.group === name)) {
        const hit = term
          ? (name + ' ' + row.node.querySelector('.settingLabel')!.textContent)
              .toLowerCase()
              .includes(term)
          : active
        row.node.hidden = !hit
        shown ||= hit
      }
      page.hidden = !shown
      any ||= shown
    }
    swatch.hidden = terminal.hidden = !!term
    empty.hidden = any
    main.scrollTop = 0
  }
  const show = (name: Group) => {
    section = name
    query.value = ''
    draw()
  }
  for (const [name, pic, hint, specs] of groups) {
    const button = btn(name + ' settings', pic, () => show(name), 'plain', name)
    const mark = span('changeMark')
    button.append(mark)
    nav.append(button)
    const page = div(
      'settingPage',
      div('settingsTitle', icon(pic, 20), el('h2', '', name)),
      div('muted', hint),
    )
    if (name === 'Workspace') page.append(swatch)
    if (name === 'Terminal') page.append(terminal)
    if (name === 'Connections') {
      const preset = (label: string, values: number[]) =>
        btn(
          label + ' defaults',
          Gauge,
          () => {
            for (const [i, key] of ['timeout', 'keepAlive', 'missed'].entries())
              rows.find((r) => r.key === key)!.write(values[i])
            changed()
          },
          'secondary small',
          label,
        )
      page.append(
        div(
          'connectionPresets',
          span('muted', 'Timeout presets'),
          preset('Standard', [15, 30, 3]),
          preset('Fast feedback', [8, 15, 2]),
          preset('Slow link', [45, 45, 5]),
        ),
      )
    }
    main.append(page)
    pages.set(name, { page, button, count: mark })
    for (const [key, label, note, kind] of specs) {
      let input: HTMLInputElement | HTMLSelectElement
      if (typeof kind === 'string') {
        input = field(kind === 'switch' ? 'checkbox' : 'text', kind === 'text' ? 'Ask each time' : '')
        if (kind === 'switch') {
          input.className = 'prefSwitch'
          input.setAttribute('role', 'switch')
        } else {
          input.maxLength = 128
          input.pattern = '(?!-)[^\\s@]+'
        }
      } else if (Array.isArray(kind)) {
        input = field('number', '')
        input.required = true
        input.min = String(kind[0])
        input.max = String(kind[1])
        input.step = '1'
      } else {
        input = el('select')
        for (const [value, text] of Object.entries(kind)) input.append(new Option(text, value))
      }
      input.ariaLabel = label
      input.dataset.pref = key
      const write = (v: unknown) => {
        if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = !!v
        else input.value = String(v)
      }
      const read = () =>
        input instanceof HTMLInputElement && input.type === 'checkbox'
          ? input.checked
          : typeof factory[key] === 'number'
            ? Number(input.value)
            : input.value.trim()
      write(initial[key])
      const node = el(
        'label',
        'settingItem',
        div('settingLabel', el('strong', '', label), ...(note ? [span('muted', note)] : [])),
        input,
      )
      rows.push({ key, node, page, group: name, input, read, write })
      input.oninput = input.onchange = changed
      page.append(node)
    }
    if (name === 'Files & editor')
      page.append(
        btn(
          'Manage ClamAV protection',
          ShieldCheck,
          safety,
          'secondary',
          'ClamAV and transfer protection',
        ),
      )
    page.append(
      btn(
        'Reset ' + name.toLowerCase() + ' defaults',
        RotateCcw,
        () => {
          for (const r of rows.filter((r) => r.group === name)) r.write(factory[r.key])
          changed()
        },
        'small resetSection',
        'Reset this section',
      ),
    )
  }
  main.append(empty)
  nav.append(
    span('spacer'),
    btn('Keyboard shortcuts', Keyboard, shortcuts, 'plain', 'Shortcuts'),
    div('settingsVersion', icon(ShieldCheck, 15), `MoonTerm ${version}`),
  )
  query.oninput = draw
  query.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      rows.find((r) => r.node.getClientRects().length)?.input.focus()
    }
  }
  changed()
  draw()
  const answer = panel('Settings', body, 'Save settings', false, {
    search: true,
    validate: () => {
      const bad = rows.find((r) => !r.input.checkValidity())
      if (!bad) return true
      show(bad.group)
      bad.input.focus()
      bad.input.reportValidity()
      return false
    },
  })
  body.closest('.drawer')?.querySelector('.dialogActions')?.prepend(count, span('spacer'))
  if (!(await answer)) return
  if (!dirty().length) return
  await save(Object.fromEntries(dirty().map((row) => [row.key, row.read()])))
  toast('Settings saved')
}
