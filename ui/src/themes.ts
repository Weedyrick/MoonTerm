import { btn, el, div, span, icon, field, panel, type Prefs } from './common'
import { Check, Star, Search, Sun, Moon, SunMoon } from 'lucide'

type Theme = {
  id: string
  name: string
  light: boolean
  bg: string
  panel: string
  fg: string
  accent: string
  blue: string
  green: string
  red: string
  gold: string
  purple: string
  hue: number
}
function preset(id: string, name: string, light: boolean, colors: string, hue: number): Theme {
  const [bg, panel, fg, accent, blue, green, red, gold, purple] = colors.split(' ').map((x) => '#' + x)
  return { id, name, light, bg, panel, fg, accent, blue, green, red, gold, purple, hue }
}
export const themes = [
  preset(
    'dark',
    'Moonlight',
    false,
    '0d1118 191f29 edf1f7 63e0cd 80b7ff 7ee4b1 ff8296 edd48e c9a3ff',
    0,
  ),
  preset(
    'copper-dusk',
    'Copper Dusk',
    false,
    '151217 26202a f9f1ed ffb574 94c9ff 86e2bc ff899f f5d782 d3afff',
    -145,
  ),
  preset(
    'eclipse',
    'Eclipse',
    false,
    '08090c 14151b f1f1f6 cdccff a2b8ff 8addc5 f28b99 fcd989 e6b4f8',
    66,
  ),
  preset(
    'aurora',
    'Aurora',
    false,
    '071614 112a26 ddfff3 78e8a1 71c5ff 8cf3a1 ff99aa f9dc8a cdaafd',
    -30,
  ),
  preset(
    'tide',
    'Deep Tide',
    false,
    '081523 112b40 ecf7ff 52c7ff 84b7ff 6cebd2 ff8698 fadc76 a8aeff',
    26,
  ),
  preset('lilac', 'Lilac', false, '141122 26203b f2eaff c9a4ff 92c6ff 8ce4c9 ff93b5 f9d899 dcaaff', 92),
  preset(
    'berry',
    'Mulberry',
    false,
    '1b101d 322037 fbe7fb f49bdc b4b0ff 9be2bf ff8499 fbd889 f4a8e2',
    135,
  ),
  preset(
    'ember',
    'Ember',
    false,
    '1c110f 34201c ffeade ff9c66 94c4ff 9ce5b4 ff8883 ffd080 e4a1ff',
    -170,
  ),
  preset(
    'canyon',
    'Copper Canyon',
    false,
    '191512 2c251f f7ece1 f1bd86 92cdf5 b2dc97 ff907d f8d58c e7a8d0',
    -145,
  ),
  preset('pine', 'Pine', false, '101612 1d2a22 eaf4e8 b3da86 95cedf 93dd9e f28d88 efcc79 e8addc', -77),
  preset(
    'graphite',
    'Graphite',
    false,
    '121314 222427 f7f8f8 d6dbe5 9ab5e5 9ddabc f29c9c e6cd8a cfafe2',
    24,
  ),
  preset(
    'terminal',
    'Phosphor',
    false,
    '030b05 0a2012 c2ffd1 56ff90 77e4f9 5ef883 ff9290 f5ee8c badd92',
    -46,
  ),
  preset(
    'amber',
    'Amber CRT',
    false,
    '120d04 261d0f ffe4aa ffb842 dcc587 fbd460 ff8961 ffde87 f1ad7a',
    -137,
  ),
  preset(
    'wave',
    'Synthwave',
    false,
    '110c22 261945 f3edff ff86d1 62d5ff 57efc7 ff829a f5dc77 bf98ff',
    99,
  ),
  preset(
    'night',
    'Midnight',
    false,
    '080e21 151e3d e8eeff 96a8ff 8cb9ff 71e6b8 ff93ac f3d383 d8b4ff',
    46,
  ),
  preset(
    'contrast',
    'High Contrast',
    false,
    '000000 090909 ffffff 83ffdf 9ed4ff 92ff9b ff9a9a ffff9b f0a6ff',
    0,
  ),
  preset('light', 'Daylight', true, 'f8fafc ffffff 10233a 006e61 215f9d 11613b b92947 825900 6743a1', 0),
  preset('snow', 'Iceland', true, 'edf5ff f8fbff 142640 165da8 2856af 05684b b72147 805103 7c349e', 33),
  preset('linen', 'Linen', true, 'fff8ea fffcf4 392919 91451e 2d5880 386636 b72422 78530b 74458c', -148),
  preset(
    'bloom',
    'Cherry Blossom',
    true,
    'fff3f7 fffbfc 3c1c2b a02b66 4757a3 156748 b22542 795006 843b81',
    140,
  ),
  preset('mint', 'Mint', true, 'eefbf5 f9fffc 102d24 086343 255b9e 236630 a52a4d 805108 7a438d', -32),
  preset(
    'lavender',
    'Lavender',
    true,
    'f5f2ff fdfcff 251944 6342a4 2d5ca7 20604a b03054 784f12 833c9c',
    87,
  ),
]
export const systemTheme = matchMedia('(prefers-color-scheme: light)')
export const resolveTheme = (id: string) =>
  themes.find((t) => t.id === (id === 'system' ? (systemTheme.matches ? 'light' : 'dark') : id)) ||
  themes[0]
export const themeNames = Object.fromEntries([
  ['system', 'Follow Windows'],
  ...themes.map((t) => [t.id, t.name]),
])
export function mix(a: string, b: string, t: number) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}
export function setTheme(id: string) {
  const t = resolveTheme(id),
    root = document.documentElement
  root.dataset.theme = t.light ? 'light' : t.id === 'contrast' ? 'contrast' : 'dark'
  root.dataset.palette = t.id
  root.style.colorScheme = t.light ? 'light' : 'dark'
  const contrast = t.id === 'contrast'
  const neutral = (ratio: number) => mix(t.panel, t.fg, ratio)
  const vars = {
    bg: t.light ? mix(t.bg, t.fg, 0.037) : mix(t.bg, t.panel, 0.15),
    term: t.bg,
    side: mix(t.bg, t.panel, 0.5),
    panel: t.panel,
    field: t.light ? t.panel : mix(t.bg, t.panel, 0.17),
    text: t.fg,
    soft: neutral(contrast ? 1 : 0.84),
    muted: neutral(contrast ? 0.91 : 0.66),
    quiet: neutral(contrast ? 0.82 : 0.53),
    line: neutral(contrast ? 0.55 : 0.12),
    edge: neutral(contrast ? 0.7 : 0.22),
    hover: mix(t.panel, t.accent, t.light ? 0.09 : 0.095),
    tint: mix(t.panel, t.accent, t.light ? 0.145 : 0.175),
    accent: t.accent,
    on: t.light ? '#ffffff' : t.bg,
    red: t.red,
    blue: t.blue,
    gold: t.gold,
    purple: t.purple,
    green: t.green,
    'hero-hue': String(t.hue) + 'deg',
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty('--' + k, v)
}
export function terminalPalette(t: Theme) {
  const bright = (v: string) => mix(v, t.fg, t.light ? 0.25 : 0.24)
  return {
    background: t.bg,
    foreground: t.fg,
    cursor: t.accent,
    cursorAccent: t.bg,
    selectionBackground: mix(t.bg, t.accent, 0.29),
    black: t.light ? t.fg : mix(t.bg, t.fg, 0.13),
    red: t.red,
    green: t.green,
    yellow: t.gold,
    blue: t.blue,
    magenta: t.purple,
    cyan: t.light ? '#007276' : mix(t.blue, '#5cfbce', 0.65),
    white: t.light ? '#585d70' : mix(t.bg, t.fg, 0.84),
    brightBlack: mix(t.bg, t.fg, 0.56),
    brightRed: bright(t.red),
    brightGreen: bright(t.green),
    brightYellow: bright(t.gold),
    brightBlue: bright(t.blue),
    brightMagenta: bright(t.purple),
    brightCyan: t.accent,
    brightWhite: t.fg,
  }
}
export async function themeGallery(
  prefs: Prefs,
  show: (id: string) => void,
  save: (p: Partial<Prefs>) => Promise<void>,
) {
  let id = prefs.theme
  let category = 'All'
  const stars = new Set(prefs.favorites || [])
  const input = field('search', 'Find a theme')
  const list = div('themeTiles')
  const controls = div('row themeFilter')
  const preview = div('themeDemo')
  const make = (id: string, text: string, pic: Parameters<typeof icon>[0] | null) =>
    btn(
      text,
      pic,
      () => {
        category = id
        draw()
      },
      'themeFilterBtn',
      text,
    )
  const labels = ['All', 'Dark', 'Light', 'Pinned']
  controls.append(
    make('All', 'All', null),
    make('Dark', 'Dark', Moon),
    make('Light', 'Light', Sun),
    make('Pinned', 'Pinned', Star),
  )
  const follow = btn(
    'Follow Windows',
    SunMoon,
    () => choose('system'),
    'secondary small',
    'Follow Windows',
  )
  const body = div(
    'themeGallery',
    preview,
    div('themeSearch', div('inputIcon', icon(Search, 15), input), follow),
    controls,
    list,
  )
  const choose = (next: string) => {
    id = next
    show(id)
    draw()
    list.querySelector<HTMLButtonElement>('.picked .themeChoice')?.focus({ preventScroll: true })
  }
  function draw() {
    const t = resolveTheme(id)
    const line = div(
      'demoLine',
      span('demoPrompt', 'operator@server'),
      span('', ' ~/logs '),
      span('demoCommand', '$ uptime'),
    )
    preview.replaceChildren(
      div('row', span('grow', themeNames[id] || t.name), span('', 'Terminal preview')),
      line,
      div(
        'demoLine',
        span('demoValue', 'up 12 days'),
        span('', '  ·  load average  '),
        span('demoMetric', '0.34  0.28  0.20'),
      ),
    )
    follow.classList.toggle('chosen', id === 'system')
    Array.from(controls.children).forEach((n, i) => n.classList.toggle('chosen', labels[i] === category))
    list.replaceChildren()
    for (const x of [...themes].sort((a, b) => +stars.has(b.id) - +stars.has(a.id))) {
      if (
        (category === 'Dark' && x.light) ||
        (category === 'Light' && !x.light) ||
        (category === 'Pinned' && !stars.has(x.id)) ||
        !x.name.toLowerCase().includes(input.value.trim().toLowerCase())
      )
        continue
      const colors = div('swatches')
      for (const color of [x.accent, x.blue, x.green, x.purple, x.gold, x.red]) {
        const dot = span('')
        dot.style.background = color
        colors.append(dot)
      }
      const button = btn('Preview ' + x.name, null, () => choose(x.id), 'themeChoice')
      button.dataset.id = x.id
      button.setAttribute('aria-pressed', String(x.id === id))
      button.append(
        div('row', span('truncate', x.name), ...(x.id === id ? [icon(Check, 14)] : [])),
        colors,
      )
      const star = btn(
        (stars.has(x.id) ? 'Unpin ' : 'Pin ') + x.name,
        Star,
        () => {
          if (stars.has(x.id)) stars.delete(x.id)
          else stars.add(x.id)
          draw()
        },
        'icon pinTheme' + (stars.has(x.id) ? ' pinned' : ''),
      )
      const card = div('themeTile' + (id === x.id ? ' picked' : ''), button, star)
      card.style.background = x.bg
      card.style.color = x.fg
      card.style.setProperty('--sample', x.accent)
      list.append(card)
    }
    if (!list.children.length)
      list.append(div('muted', 'No themes match. Choose All or change the search.'))
  }
  input.oninput = draw
  draw()
  let applied = false
  try {
    if (await panel('Themes', body, 'Apply theme')) {
      await save({ theme: id, favorites: [...stars] })
      applied = true
    }
  } finally {
    if (!applied) show(prefs.theme)
  }
}
