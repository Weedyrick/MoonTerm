import { btn, call, div, el, field, span } from './common'

type Point = { time?: number; sampled?: string; fanUnit?: string } & Partial<
  Record<(typeof charts)[number][0], number | null>
>
type Backup = {
  id: string
  name: string
  created: string
  status: string
  kind: string
  mb: number | null
  restore: boolean
}
type Backups = { rows: Backup[]; canCreate?: boolean; remaining?: number }
const charts = [
  ['cpu', 'CPU'],
  ['ram', 'Memory'],
  ['disk', 'Disk usage'],
  ['rx', 'Incoming'],
  ['tx', 'Outgoing'],
  ['read', 'Disk read'],
  ['write', 'Disk write'],
  ['watts', 'Power'],
  ['cpuTemp', 'CPU temperature'],
  ['caseTemp', 'Chassis'],
  ['fan', 'Fan'],
] as const

export function chartValues(points: Point[], key: (typeof charts)[number][0]) {
  const values = points.map((p) => p[key])
  const percent = ['cpu', 'ram', 'disk'].includes(key)
  const peak = Math.max(percent ? 100 : 1, ...values.map((v) => (Number.isFinite(v) ? Number(v) : 0)))
  const latest = values.at(-1)
  const sensor =
    key === 'watts'
      ? ' W'
      : key.endsWith('Temp')
        ? ' °C'
        : key === 'fan'
          ? ' ' + (points.at(-1)?.fanUnit || '')
          : ''
  const scale = percent || sensor ? 1 : peak >= 1048576 ? 1048576 : peak >= 1024 ? 1024 : 1
  const unit = sensor || (percent ? '%' : scale === 1 ? ' B/s' : scale === 1024 ? ' KiB/s' : ' MiB/s')
  return {
    label: Number.isFinite(latest) ? (Number(latest) / scale).toFixed(1) + unit : 'Unavailable',
    heights: values.map((v) => (Number.isFinite(v) ? Math.max(0, (Number(v) / peak) * 100) : null)),
  }
}

export function sampleDate(value?: string | number) {
  if (value == null || value === '') return ''
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

export function manageServer(
  root: HTMLElement,
  server: { id: string; name: string; host: string | null; status: string },
  kind: string,
  token: () => string,
  back: () => void,
) {
  let alive = true,
    busy = false,
    generation = 0,
    reading = false,
    polling = true
  let history: Point[] = []
  const request = <T>(action: string, extra: Record<string, unknown> = {}) =>
    call<T>('zapxAction', { kind, server: server.id, action, token: token(), ...extra })
  const report = (e: unknown) => (e instanceof Error ? e.message : 'Request failed.')
  const message = span('muted')
  message.setAttribute('role', 'status')
  const graphs = div('zapxGraphs')
  const updated = span('muted', 'Loading resource samples…')
  const backupList = div('zapxList')
  const prompt = div('zapxConfirm')
  const controls = el('fieldset', 'zapxControls')
  const signature = (p: Point) => sampleDate(p.sampled) || sampleDate(p.time)
  const period = el('select')
  period.ariaLabel = 'Resource history'
  period.append(
    new Option('Last hour', '1h'),
    new Option('Last 24 hours', '24h'),
    new Option('Last 7 days', '7d'),
  )
  const manual = btn('Refresh metrics', null, () => refresh(), 'secondary', 'Refresh')
  period.onchange = () => {
    generation++
    history = []
    graphs.replaceChildren()
    polling = true
    toggle.textContent = 'Pause'
    updated.textContent = 'Loading resource samples…'
    void refresh()
  }
  async function refresh() {
    if (!alive || reading || !polling || document.hidden || root.closest('[hidden]')) return
    const current = generation
    manual.disabled = reading = true
    try {
      const points = await request<Point[]>('metrics', kind === 'game' ? {} : { period: period.value })
      if (!alive || !polling || current !== generation) return
      if (points.length === 1 && kind === 'game') {
        const last = history.at(-1)
        if (last && signature(last) && signature(last) === signature(points[0])) history.pop()
        history = history.concat(points).slice(-60)
      } else history = points.slice(-120)
      graphs.replaceChildren()
      for (const [key, title] of charts) {
        const { label, heights } = chartValues(history, key)
        if (!heights.some((n) => n !== null)) continue
        const bars = div('zapxBars')
        for (const h of heights) {
          const bar = el('i')
          bar.style.height = !h ? '0' : Math.max(2, h) + '%'
          bars.append(bar)
        }
        graphs.append(div('zapxChart', span('muted', title), el('strong', '', label), bars))
      }
      const last = history.at(-1)
      const stamp = last && signature(last)
      updated.textContent = graphs.childElementCount
        ? (stamp
            ? 'Sample ' + new Date(stamp).toLocaleString()
            : 'Fetched ' + new Date().toLocaleTimeString()) + ' · 30s refresh'
        : 'No supported samples available for this server.'
    } catch (e) {
      if (!alive || current !== generation) return
      manual.disabled = true
      polling = false
      toggle.textContent = 'Retry metrics'
      updated.textContent = 'Updates paused. ' + report(e)
    } finally {
      reading = false
      manual.disabled = !polling
      if (current !== generation && polling) void refresh()
    }
  }
  const toggle = btn(
    'Pause or resume metrics',
    null,
    () => {
      generation++
      polling = !polling
      manual.disabled = !polling || reading
      toggle.textContent = polling ? 'Pause' : 'Resume'
      if (polling) {
        updated.textContent = 'Loading resource samples…'
        return refresh()
      }
      updated.textContent = 'Updates paused'
    },
    'secondary',
    'Pause',
  )
  const operation = (action: string, title: string, warning: string, backup?: Backup) =>
    btn(
      title,
      null,
      () => {
        if (busy || !alive) return
        const destructive = action === 'restore' || action === 'delete'
        const typed = field('text', 'Type ' + title + ' to confirm')
        const submit = btn(
          'Confirm ' + title,
          null,
          async () => {
            if (!alive || busy || !submit.isConnected || (destructive && typed.value !== title)) return
            busy = controls.disabled = true
            prompt.replaceChildren()
            message.textContent = 'Submitting ' + title + '…'
            try {
              await request(action, {
                confirmed: true,
                target: server.id,
                backup: backup?.id,
                confirmBackup: backup?.id,
              })
              message.textContent =
                title + ' accepted. Processing may continue. Reload the list to check progress.'
              if (alive && (backup || action === 'create')) backupList.replaceChildren()
            } catch (e) {
              message.textContent = report(e)
            } finally {
              busy = controls.disabled = false
            }
          },
          action === 'start' || action === 'create' ? 'primary' : 'danger',
          'Confirm ' + title,
        )
        if (destructive) {
          submit.disabled = true
          typed.oninput = () => {
            submit.disabled = typed.value !== title
          }
        }
        prompt.replaceChildren(
          el('strong', '', title + ' · ' + server.name + ' (' + server.id + ')'),
          span('', warning),
          ...(backup ? [el('code', '', backup.created + ' · ' + backup.id)] : []),
          ...(destructive ? [typed] : []),
          div(
            'zapxActions',
            btn('Cancel', null, () => prompt.replaceChildren(), 'secondary', 'Cancel'),
            submit,
          ),
        )
        prompt.scrollIntoView?.({ block: 'nearest' })
        if (destructive) typed.focus()
      },
      'secondary',
      title,
    )
  async function backups() {
    if (!alive || busy) return
    busy = controls.disabled = true
    prompt.replaceChildren()
    backupList.replaceChildren('Loading backups…')
    try {
      const data = await request<Backups>('backups')
      if (!alive) return
      const create = operation(
        'create',
        'Create backup',
        'Use one available backup slot. Existing backups will be kept.',
      )
      create.disabled = data.canCreate === false || data.remaining === 0
      backupList.replaceChildren(
        span(
          'muted',
          data.rows.length +
            ' backups' +
            (data.remaining != null ? ' · ' + data.remaining + ' slots free' : ''),
        ),
        create,
      )
      for (const b of data.rows) {
        const actions = div('zapxActions')
        if (b.id && b.restore)
          actions.append(
            operation(
              'restore',
              'Restore',
              'Overwrite current server data with this backup. Unsaved changes will be lost.',
              b,
            ),
          )
        if (b.id && b.kind.toLowerCase() !== 'baseline')
          actions.append(operation('delete', 'Delete', 'Permanently remove this backup.', b))
        backupList.append(
          div(
            'zapxCard',
            el('strong', '', b.name || b.kind),
            span(
              '',
              b.status +
                ' · ' +
                (sampleDate(b.created) ? new Date(b.created).toLocaleString() : 'Date unavailable'),
            ),
            span('muted', b.id + (b.mb != null ? ' · ' + b.mb.toFixed(1) + ' MiB' : '')),
            actions,
          ),
        )
      }
    } catch (e) {
      backupList.replaceChildren(report(e))
    } finally {
      busy = controls.disabled = false
    }
  }
  controls.append(
    div(
      'zapxActions',
      operation('start', 'Start', 'Power on this server.'),
      operation('restart', 'Restart', 'Active sessions will disconnect.'),
      operation('stop', 'Stop', 'This will interrupt active users.'),
    ),
    prompt,
    message,
    div('row', el('strong', 'grow', 'Resources'), manual, toggle),
    ...(kind === 'game' ? [] : [period]),
    updated,
    graphs,
  )
  if (kind !== 'dedicated')
    controls.append(btn('Load backups', null, backups, 'secondary', 'Load backups'), backupList)
  else controls.append(span('muted', 'The dedicated server API does not expose backups.'))
  root.replaceChildren(
    div(
      'row',
      btn('Back to servers', null, back, 'secondary', '← Servers'),
      el('strong', 'grow truncate', server.name),
    ),
    el('code', '', server.id + ' · ' + (server.host || server.status)),
    controls,
  )
  void refresh()
  document.addEventListener('visibilitychange', refresh)
  const timer = setInterval(refresh, 30000)
  return () => {
    alive = false
    document.removeEventListener('visibilitychange', refresh)
    clearInterval(timer)
    root.replaceChildren()
  }
}
