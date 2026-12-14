import React, { useEffect, useState, useRef } from 'react'
import {
  Activity,
  History,
  Monitor,
  Network,
  ArrowDownLeft,
  ArrowUpRight,
  Eye,
  EyeOff,
  Pause,
  Play,
  RefreshCw,
  Router,
  Globe2,
  Cpu,
  HardDrive,
  MemoryStick,
  AppWindow,
  ChevronRight,
  ArrowLeft,
  type IconNode,
} from 'lucide'
import { call, size } from './common'
import { age, pct, speed, historyLength, type Pair } from './activity'
import { Graph } from './graph'
type Adapter = Pair & {
  id: string
  index: number
  name: string
  type: string
  physical: boolean
  online: boolean
  description: string
  mac: string
  mtu: number
  inSpeed: number | null
  outSpeed: number | null
  rxPackets: number
  txPackets: number
  rxErrors: number
  txErrors: number
  rxDrops: number
  txDrops: number
}
type Stats = { clock: number; cpu: number; idle: number; ram: number; free: number; adapters: Adapter[] }
type Info = {
  specs: {
    name: string
    brand: string
    model: string
    board: string
    cpu: string
    threads: number
    arch: string
    gpu: string[]
    drives: { name: string; total: number; free: number }[]
    os: string
    release: string
    build: string
  }
  details: Record<string, { ips: string[]; dns: string[]; gateway: string[]; dhcp: boolean }> | null
}
type Connection = {
  app: string
  pid: number
  protocol: string
  state: string
  direction: string
  local: string
  port: number
  peer: string | null
  remote: number
}
type Table = { rows: Connection[]; count: number; missing: string[] }
type Sample = { raw: Stats; cpu?: number; byAdapter: Map<string, Pair>; totals: Map<string, Pair> }
const pages = [
  ['Overview', Activity],
  ['Apps & connections', AppWindow],
  ['Network adapters', Network],
  ['PC specs', Cpu],
  ['History', History],
] as const
type Page = (typeof pages)[number][0]
const mask = 'Hidden'
const human = (value: number | null) =>
  value == null
    ? '—'
    : value >= 1e9
      ? +(value / 1e9).toFixed(2) + ' Gbps'
      : +(value / 1e6).toFixed(2) + ' Mbps'
function Glyph({ pic, n = 16 }: { pic: IconNode; n?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={n}
      height={n}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {pic.map(([tag, props], i) => React.createElement(tag, { ...props, key: i }))}
    </svg>
  )
}
function measure(raw: Stats, previous?: Sample, baseline = false): Sample {
  const old = baseline ? undefined : previous?.raw
  const dt = old ? (raw.clock - old.clock) / 1000 : 0
  const byAdapter = new Map<string, Pair>()
  const totals = new Map(previous?.totals)
  const changes = (a: number, b?: number) => (b != null && dt > 0 && a >= b ? a - b : 0)
  let cpu: number | undefined
  if (old && raw.cpu > old.cpu && raw.idle >= old.idle)
    cpu = Math.max(0, Math.min(100, (1 - (raw.idle - old.idle) / (raw.cpu - old.cpu)) * 100))
  for (const a of raw.adapters) {
    const earlier = old?.adapters.find((o) => o.id === a.id)
    const rx = changes(a.rx, earlier?.rx),
      tx = changes(a.tx, earlier?.tx)
    const t = totals.get(a.id)
    totals.set(a.id, { rx: (t?.rx || 0) + rx, tx: (t?.tx || 0) + tx })
    if (earlier && dt > 0) byAdapter.set(a.id, { rx: rx / dt, tx: tx / dt })
  }
  return { raw, cpu, byAdapter, totals }
}
function useLocal(paused: boolean, step: number, refresh: number) {
  const [samples, update] = useState<Sample[]>([])
  const [info, setInfo] = useState<Info>()
  const [table, setTable] = useState<Table>()
  const [failure, fail] = useState('')
  const [detailsError, detailFailed] = useState('')
  const [tableError, tableFailed] = useState('')
  const [updated, stamp] = useState(0)
  const last = useRef<Sample | undefined>(undefined)
  useEffect(() => {
    if (paused) return
    let disposed = false,
      timer = 0,
      baseline = true
    async function next() {
      if (disposed) return
      if (!document.hidden)
        try {
          const raw = await call<Stats>('pcStats')
          if (disposed) return
          const s = measure(raw, last.current, baseline)
          last.current = s
          if (!baseline) update((prev) => [...prev.slice(-119), s])
          else update((prev) => (prev.length ? prev : [s]))
          baseline = false
          stamp(Date.now())
          fail('')
        } catch (e) {
          if (!disposed) fail(String(e))
        }
      else baseline = true
      if (!disposed) timer = window.setTimeout(next, step * 1000)
    }
    next()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [paused, step, refresh])
  useEffect(() => {
    if (paused) return
    let stopped = false,
      timer = 0
    async function next() {
      if (!document.hidden)
        try {
          const data = await call<Info>('pcInfo')
          if (stopped) return
          setInfo(data)
          detailFailed('')
        } catch (e) {
          if (!stopped) detailFailed(String(e))
        }
      if (!stopped) timer = window.setTimeout(next, 30000)
    }
    next()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [paused, refresh])
  useEffect(() => {
    if (paused) return
    let stopped = false,
      timer = 0
    async function next() {
      if (!document.hidden)
        try {
          const data = await call<Table>('pcConnections')
          if (stopped) return
          setTable(data)
          tableFailed('')
        } catch (e) {
          if (!stopped) tableFailed(String(e))
        }
      if (!stopped) timer = window.setTimeout(next, Math.max(2, step) * 1000)
    }
    next()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [paused, step, refresh])
  return {
    samples,
    info,
    table,
    error: failure || detailsError || tableError,
    updated,
  }
}
function Meter({
  title,
  pic,
  value,
  detail,
}: {
  title: string
  pic: IconNode
  value?: number
  detail: string
}) {
  return (
    <div className="pcGauge">
      <div>
        <Glyph pic={pic} />
        <b>{title}</b>
        <strong>{pct(value)}</strong>
      </div>
      <div className="pcTrack">
        <i
          style={{ width: (value ?? 0) + '%' }}
          className={value != null && value >= 90 ? 'high' : ''}
        />
      </div>
      <span>{detail}</span>
    </div>
  )
}
function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="pcFacts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value || 'Unavailable'}</dd>
        </div>
      ))}
    </dl>
  )
}
function Hardware({ info, s, hidden }: { info?: Info; s: Sample; hidden: boolean }) {
  const spec = info?.specs
  if (!spec) return <div className="pcWait">Reading hardware information…</div>
  const r = s.raw
  return (
    <div className="pcColumns pcHardware">
      <section className="pcPanel">
        <h2>
          <Glyph pic={Monitor} />
          Device details
        </h2>
        <Facts
          rows={[
            ['PC name', hidden ? mask : spec.name],
            ['Windows', [spec.os, spec.release].filter(Boolean).join(' · ')],
            ['Build', spec.build + ' · ' + spec.arch],
            ['Manufacturer', spec.brand],
            ['Model', spec.model],
            ['Motherboard', spec.board],
            ['Processor', spec.cpu],
            ['Logical processors', spec.threads],
            ['Installed display adapters', spec.gpu.join(', ')],
            ['Usable memory', size(r.ram)],
            ['Uptime', age(r.clock / 1000)],
          ]}
        />
      </section>
      <div className="pcStack">
        <section className="pcPanel">
          <h2>
            <Glyph pic={Activity} />
            Right now
          </h2>
          <Meter pic={Cpu} title="CPU" value={s.cpu} detail={spec.cpu} />
          <Meter
            pic={MemoryStick}
            title="Memory"
            value={100 * (1 - r.free / r.ram)}
            detail={size(r.ram - r.free) + ' used · ' + size(r.free) + ' available'}
          />
        </section>
        <section className="pcPanel">
          <h2>
            <Glyph pic={HardDrive} />
            Local drives
          </h2>
          {spec.drives.map((d) => (
            <Meter
              key={d.name}
              pic={HardDrive}
              title={d.name}
              value={100 * (1 - d.free / d.total)}
              detail={size(d.free) + ' free of ' + size(d.total)}
            />
          ))}
          {!spec.drives.length && <p>Storage totals are unavailable.</p>}
        </section>
      </div>
    </div>
  )
}
function Adapters({
  s,
  info,
  hidden,
  select,
}: {
  s: Sample
  info?: Info
  hidden: boolean
  select: (id: string) => void
}) {
  return (
    <div className="pcAdapterGrid">
      {s.raw.adapters.map((a) => {
        const ip = info?.details?.[a.id]
        const show = (v?: string[]) => (hidden ? mask : v?.join(' · ') || '—')
        const rate = s.byAdapter.get(a.id)
        return (
          <section key={a.id} className="pcPanel pcAdapter">
            <div className="pcLine">
              <h2>
                <Glyph pic={Router} />
                {a.name}
              </h2>
              <span className={a.online ? 'pcStatus' : 'muted'}>
                {a.online ? 'Connected' : 'Offline'}
              </span>
            </div>
            <p className="muted">{a.description}</p>
            <Facts
              rows={[
                ['Incoming / outgoing', speed(rate?.rx) + ' / ' + speed(rate?.tx)],
                ['Link speed ↓ / ↑', human(a.inSpeed) + ' / ' + human(a.outSpeed)],
                ['IP addresses', show(ip?.ips)],
                ['Gateway', show(ip?.gateway)],
                ['DNS servers', show(ip?.dns)],
                ['Hardware address', hidden ? mask : a.mac],
                ['IPv4 DHCP', ip ? (ip.dhcp ? 'Automatic' : 'Off') : '—'],
                ['MTU', a.mtu + ' bytes'],
                ['Received / sent', size(a.rx) + ' / ' + size(a.tx)],
                ['Packets ↓ / ↑', a.rxPackets.toLocaleString() + ' / ' + a.txPackets.toLocaleString()],
                ['Dropped ↓ / ↑', a.rxDrops.toLocaleString() + ' / ' + a.txDrops.toLocaleString()],
                ['Errors ↓ / ↑', a.rxErrors.toLocaleString() + ' / ' + a.txErrors.toLocaleString()],
              ]}
            />
            <button className="secondary small" onClick={() => select(a.id)}>
              View activity <Glyph pic={ChevronRight} n={14} />
            </button>
          </section>
        )
      })}
      {!s.raw.adapters.length && <p>No network adapters are available.</p>}
    </div>
  )
}
function endpoints(v: string | null, port: number, hidden: boolean) {
  if (!v) return '—'
  if (hidden) return '•••  :' + port
  return (v.includes(':') ? '[' + v + ']' : v) + ':' + port
}
function groupApps(data: Connection[]) {
  const groups = new Map<string, { name: string; open: number; waiting: number; count: number }>()
  for (const r of data) {
    const item = groups.get(r.app) || { name: r.app, open: 0, waiting: 0, count: 0 }
    if (r.state === 'Connected') item.open++
    if (r.state === 'Listening') item.waiting++
    item.count++
    groups.set(item.name, item)
  }
  return [...groups.values()].sort(
    (a, b) => b.open - a.open || b.count - a.count || a.name.localeCompare(b.name),
  )
}
function Applications({ table, hidden, initial }: { table?: Table; hidden: boolean; initial: string }) {
  const [q, setQ] = useState(initial)
  React.useLayoutEffect(() => {
    if (hidden) setQ((value) => (value.includes(':') || /\d+\./.test(value) ? '' : value))
  }, [hidden])
  const [kind, filter] = useState('All activity')
  const [page, move] = useState(0)
  const [protocol, setProto] = useState('Any protocol')
  const [mode, view] = useState<'apps' | 'connections'>(initial ? 'connections' : 'apps')
  if (!table) return <p className="pcWait">Reading Windows connection tables…</p>
  const needle = q.trim().toLowerCase()
  const rows = table.rows.filter((r) => {
    if (protocol !== 'Any protocol' && !r.protocol.startsWith(protocol)) return false
    if (kind === 'Connected' ? r.state !== 'Connected' : kind !== 'All activity' && r.direction !== kind)
      return false
    return (
      !needle ||
      [
        r.app,
        r.pid,
        r.port,
        r.remote || '',
        r.protocol,
        r.state,
        r.direction,
        ...(hidden ? [] : [r.local, r.peer]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  })
  const apps = groupApps(rows)
  const grouped = mode === 'apps'
  const limit = 50
  const pages = Math.max(1, Math.ceil((grouped ? apps : rows).length / limit))
  const at = Math.min(page, pages - 1)
  const left = at * limit
  return (
    <section className="pcPanel pcApps">
      <div className="pcLine">
        <div className="pcModes">
          <button
            aria-pressed={grouped}
            onClick={() => {
              view('apps')
              move(0)
            }}
          >
            By app
          </button>
          <button
            aria-pressed={!grouped}
            onClick={() => {
              view('connections')
              move(0)
            }}
          >
            All connections
          </button>
        </div>
        <span className="muted">
          {apps.length} apps · {rows.length.toLocaleString()} entries
        </span>
      </div>
      <div className="netControls">
        <input
          type="search"
          aria-label="Search PC connections"
          placeholder={hidden ? 'Find an app, PID or port' : 'Find an app, PID, port or IP address'}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            move(0)
          }}
        />
        <select
          aria-label="Activity type"
          value={kind}
          onChange={(e) => {
            filter(e.target.value)
            move(0)
          }}
        >
          {[
            'All activity',
            'Connected',
            'Likely incoming',
            'Likely outgoing',
            'Listening',
            'Local',
            'UDP',
            'Unknown',
          ].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <select
          aria-label="PC protocol"
          value={protocol}
          onChange={(e) => {
            setProto(e.target.value)
            move(0)
          }}
        >
          {['Any protocol', 'TCP', 'TCP4', 'TCP6', 'UDP', 'UDP4', 'UDP6'].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button
          className="secondary"
          onClick={() => {
            setQ('')
            filter('All activity')
            setProto('Any protocol')
            move(0)
          }}
        >
          Reset filters
        </button>
      </div>
      {table.missing.length > 0 && (
        <p className="netMessage red">Unavailable tables · {table.missing.join(', ')}</p>
      )}
      {table.count > table.rows.length && (
        <p className="netMessage">
          Showing the first {table.rows.length.toLocaleString()} of {table.count.toLocaleString()}{' '}
          Windows entries.
        </p>
      )}
      <div className="scrollGrid pcTable">
        {grouped ? (
          <table>
            <thead>
              <tr>
                <th>App</th>
                <th>Connected</th>
                <th>Listening</th>
                <th>All entries</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {apps.slice(left, left + limit).map((a) => (
                <tr key={a.name}>
                  <td>{a.name}</td>
                  <td>{a.open}</td>
                  <td>{a.waiting}</td>
                  <td>{a.count}</td>
                  <td>
                    <button
                      className="small"
                      title={'Show connections for ' + a.name}
                      onClick={() => {
                        setQ(a.name)
                        view('connections')
                        move(0)
                      }}
                    >
                      Inspect <Glyph pic={ChevronRight} n={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table>
            <thead>
              <tr>
                {['App', 'PID', 'Protocol', 'Activity', 'This PC', 'Other end', 'State'].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(left, left + limit).map((r, i) => (
                <tr key={i}>
                  <td>{r.app}</td>
                  <td>{r.pid || '—'}</td>
                  <td>{r.protocol}</td>
                  <td
                    className={
                      r.direction === 'Likely incoming'
                        ? 'rx'
                        : r.direction === 'Likely outgoing'
                          ? 'tx'
                          : ''
                    }
                  >
                    {r.direction}
                  </td>
                  <td>{endpoints(r.local, r.port, hidden)}</td>
                  <td>{endpoints(r.peer, r.remote, hidden)}</td>
                  <td>{r.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!rows.length && <p className="pcWait">No matching entries. Try clearing the filters.</p>}
      </div>
      {pages > 1 && (
        <div className="netControls">
          <button disabled={at === 0} onClick={() => move(at - 1)}>
            Previous
          </button>
          <span>
            {at + 1} / {pages}
          </span>
          <button disabled={at === pages - 1} onClick={() => move(at + 1)}>
            Next
          </button>
        </div>
      )}
      <div className="pcNote">
        <b>How to read this</b> A listening app is waiting for a connection. TCP direction is estimated
        from the app’s listening ports and connection state. UDP shows local endpoints only. Counts cover
        all adapters and can miss short-lived activity.
      </div>
    </section>
  )
}
type Observation = { at: number; area: 'Network' | 'Apps' | 'Monitor'; title: string; note: string }
function useChanges(s: Sample | undefined, table: Table | undefined, paused: boolean) {
  const [history, record] = useState<Observation[]>([])
  const last = useRef<Sample | undefined>(undefined)
  const before = useRef<Map<string, number> | undefined>(undefined)
  const state = useRef<boolean | undefined>(undefined)
  const push = (events: Observation[]) => {
    if (events.length) record((previous) => [...events, ...previous].slice(0, 180))
  }
  useEffect(() => {
    const first = state.current === undefined
    state.current = paused
    if (paused) {
      before.current = undefined
      last.current = undefined
    }
    push([
      {
        at: Date.now(),
        area: 'Monitor',
        title: first ? 'Monitoring started' : paused ? 'Monitoring paused' : 'Monitoring resumed',
        note: first
          ? 'This PC · temporary history'
          : paused
            ? 'Readings frozen'
            : 'Collecting new samples',
      },
    ])
  }, [paused])
  useEffect(() => {
    if (!s || paused) return
    const previous = last.current?.raw.adapters
    last.current = s
    const events: Observation[] = []
    const at = Date.now()
    for (const a of s.raw.adapters) {
      const old = previous?.find((p) => p.id === a.id)
      const add = (note: string) => events.push({ at, area: 'Network', title: a.name, note })
      if (old?.online !== a.online) add(a.online ? 'Connected · ' + human(a.inSpeed) : 'Offline')
      if (!old) continue
      if (old.online && a.online && old.inSpeed !== a.inSpeed) add('Link changed to ' + human(a.inSpeed))
      const drops = a.rxDrops + a.txDrops - old.rxDrops - old.txDrops,
        errors = a.rxErrors + a.txErrors - old.rxErrors - old.txErrors
      if (drops > 0 || errors > 0)
        add(
          Math.max(drops, 0).toLocaleString() +
            ' more drops · ' +
            Math.max(errors, 0).toLocaleString() +
            ' more errors',
        )
    }
    for (const old of previous || [])
      if (old.online && !s.raw.adapters.some((a) => a.id === old.id))
        events.push({ at, area: 'Network', title: old.name, note: 'No longer listed' })
    push(events)
  }, [s, paused])
  useEffect(() => {
    if (!table || paused) return
    if (table.missing.length || table.rows.length < table.count) {
      before.current = undefined
      return
    }
    const connected = groupApps(table.rows.filter((row) => row.state === 'Connected'))
    const counts = new Map(connected.map((a) => [a.name, a.open]))
    const prior = before.current
    before.current = counts
    const at = Date.now()
    if (!prior) {
      push([
        {
          at,
          area: 'Apps',
          title: 'TCP overview',
          note: connected.length + ' apps with active connections',
        },
      ])
      return
    }
    const events: Observation[] = []
    for (const title of new Set([...counts.keys(), ...prior.keys()])) {
      const start = prior.get(title) || 0,
        now = counts.get(title) || 0
      if (start !== now)
        events.push({ at, area: 'Apps', title, note: 'Active TCP connections · ' + start + ' → ' + now })
    }
    push(events)
  }, [table, paused])
  return { history, clear: () => record([]) }
}
function PcHistory({
  events,
  clear,
  series,
}: {
  events: Observation[]
  clear: () => void
  series: Pair[]
}) {
  const [filter, select] = useState('All events')
  const visible = events.filter((e) => filter === 'All events' || filter === e.area)
  const summary = (k: 'rx' | 'tx') =>
    series.length
      ? speed(series.reduce((acc, p) => acc + p[k], 0) / series.length) +
        ' average · ' +
        speed(Math.max(...series.map((p) => p[k]))) +
        ' peak'
      : 'Waiting for activity'
  return (
    <section className="pcPanel">
      <div className="pcLine">
        <h2>
          <Glyph pic={History} />
          Recent activity
        </h2>
        <div className="pcLine">
          <select aria-label="Event category" value={filter} onChange={(e) => select(e.target.value)}>
            {['All events', 'Apps', 'Network', 'Monitor'].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <button className="secondary" disabled={!events.length} onClick={clear}>
            Clear history
          </button>
        </div>
      </div>
      <div className="pcHistoryRates">
        <span className="rx">↓ {summary('rx')}</span>
        <span className="tx">↑ {summary('tx')}</span>
      </div>
      <p className="muted">
        Rates use the selected adapters and the latest {series.length} chart samples. Events cover the
        whole PC.
      </p>
      <div className="scrollGrid pcHistory">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Category</th>
              <th>Source</th>
              <th>Observed change</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((e, i) => (
              <tr key={i}>
                <td>{new Date(e.at).toLocaleTimeString()}</td>
                <td>{e.area}</td>
                <td>{e.title}</td>
                <td>{e.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <div className="pcWait">No events to show yet.</div>}
      </div>
      <p className="pcNote">
        Shows the last 180 observations while This PC is open. App counts compare successive samples.
        Addresses and packet contents are excluded.
      </p>
    </section>
  )
}
export function Computer({ back }: { back: () => void }) {
  const [page, change] = useState<Page>('Overview')
  const [pause, stop] = useState(false)
  const [step, interval] = useState(1)
  const [refresh, reload] = useState(0)
  const [hidden, hide] = useState(true)
  const [selected, pick] = useState('')
  const [query, search] = useState('')
  const { samples, info, table, error, updated } = useLocal(pause, step, refresh)
  const s = samples.at(-1)
  const { history, clear } = useChanges(s, table, pause)
  const r = s?.raw
  const spec = info?.specs
  const adapter = r?.adapters.find((a) => a.id === selected)
  const physical = r?.adapters.some((a) => a.online && a.physical)
  const ids =
    r?.adapters
      .filter((a) => (adapter ? a.id === adapter.id : a.online && (!physical || a.physical)))
      .map((a) => a.id) || []
  const sum = (values: Map<string, Pair>) =>
    ids.reduce(
      (p, id) => {
        const a = values.get(id)
        return { rx: p.rx + (a?.rx || 0), tx: p.tx + (a?.tx || 0) }
      },
      { rx: 0, tx: 0 },
    )
  const series = samples
    .filter((a) => ids.some((id) => a.byAdapter.has(id)))
    .map((a) => sum(a.byAdapter))
  const rates = series.at(-1)
  const totals = s ? sum(s.totals) : undefined
  const active = table?.rows.filter((c) => c.state === 'Connected') || []
  const groups = groupApps(active).slice(0, 5)
  const drive = spec?.drives[0]
  const view = (p: Page, q = '') => {
    change(p)
    search(q)
    document.querySelector('.fleetView')?.scrollTo(0, 0)
  }
  return (
    <div className="pcView">
      <div className="fleetHeading">
        <div className="pcEmblem">
          <Glyph pic={Monitor} n={24} />
        </div>
        <div className="grow">
          <h1>This PC</h1>
          <p className="muted">
            {spec?.os || 'Windows'}
            {spec?.name && !hidden ? ' · ' + spec.name : ''} {r ? ' · Up ' + age(r.clock / 1000) : ''}
          </p>
        </div>
        <span className={pause ? 'muted' : 'pcStatus'}>
          {pause ? 'Paused' : updated ? 'Live · ' + new Date(updated).toLocaleTimeString() : 'Reading…'}
        </span>
        <button
          className="secondary"
          title={hidden ? 'Show addresses' : 'Hide addresses'}
          onClick={() => {
            hide(!hidden)
          }}
        >
          <Glyph pic={hidden ? Eye : EyeOff} />
          {hidden ? 'Show IPs' : 'Hide IPs'}
        </button>
        <select
          aria-label="PC sample interval"
          value={step}
          onChange={(e) => interval(Number(e.target.value))}
        >
          {[1, 2, 5, 10].map((t) => (
            <option key={t} value={t}>
              {t}s
            </option>
          ))}
        </select>
        <button
          className="secondary"
          title={pause ? 'Resume PC monitoring' : 'Pause PC monitoring'}
          onClick={() => stop(!pause)}
        >
          <Glyph pic={pause ? Play : Pause} />
          {pause ? 'Resume' : 'Pause'}
        </button>
        <button
          className="secondary"
          title="Refresh PC details"
          onClick={() => {
            stop(false)
            reload((n) => n + 1)
          }}
        >
          <Glyph pic={RefreshCw} />
        </button>
        <button className="secondary" onClick={back}>
          <Glyph pic={ArrowLeft} />
          Back to tabs
        </button>
      </div>
      <div className="pcTabs">
        {pages.map(([label, pic]) => (
          <button key={label} className={page === label ? 'current' : ''} onClick={() => view(label)}>
            <Glyph pic={pic} />
            {label}
          </button>
        ))}
      </div>
      {error && <div className="netMessage red">{error} · Some data may be stale.</div>}
      {!s || !r ? (
        <div className="pcWait">{pause ? 'Monitoring is paused.' : 'Reading Windows counters…'}</div>
      ) : page === 'History' ? (
        <PcHistory events={history} clear={clear} series={series.slice(-historyLength)} />
      ) : page === 'PC specs' ? (
        <Hardware info={info} s={s} hidden={hidden} />
      ) : page === 'Network adapters' ? (
        <Adapters
          s={s}
          info={info}
          hidden={hidden}
          select={(id) => {
            pick(id)
            view('Overview')
          }}
        />
      ) : page === 'Apps & connections' ? (
        <Applications key={query} initial={query} table={table} hidden={hidden} />
      ) : (
        <>
          <div className="pcColumns">
            <section className="pcPanel pcChart">
              <div className="pcLine">
                <h2>
                  <Glyph pic={Globe2} />
                  Network traffic
                </h2>
                <select
                  aria-label="PC network adapter"
                  value={adapter?.id || ''}
                  onChange={(e) => pick(e.target.value)}
                >
                  <option value="">{physical ? 'Active physical adapters' : 'Active adapters'}</option>
                  {r.adapters.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.online ? '' : ' · Offline'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="trafficStats">
                {(['rx', 'tx'] as const).map((k) => (
                  <div key={k} className={k}>
                    <div className="statLabel">
                      <Glyph pic={k === 'rx' ? ArrowDownLeft : ArrowUpRight} n={18} />
                      {k === 'rx' ? 'Incoming' : 'Outgoing'}
                    </div>
                    <strong>{speed(rates?.[k])}</strong>
                    <span className="muted">
                      {size(totals?.[k] || 0)} {k === 'rx' ? 'received' : 'sent'} in this view
                    </span>
                  </div>
                ))}
              </div>
              <Graph data={series} step={step} />
              <p className="muted">
                {!ids.length
                  ? 'No active adapter.'
                  : adapter && !adapter.online
                    ? 'This adapter is offline.'
                    : rates
                      ? 'Includes local network traffic. Hover over the chart for earlier rates.'
                      : 'Taking a second reading to calculate speed…'}
              </p>
            </section>
            <section className="pcPanel pcVitals">
              <div className="pcLine">
                <h2>
                  <Glyph pic={Activity} />
                  System
                </h2>
                <button className="pcMore" onClick={() => view('PC specs')}>
                  View specs <Glyph pic={ChevronRight} n={14} />
                </button>
              </div>
              <Meter
                pic={Cpu}
                title="CPU"
                value={s.cpu}
                detail={spec?.threads ? spec.threads + ' logical processors' : 'Processor activity'}
              />
              <Meter
                pic={MemoryStick}
                title="Memory"
                value={100 * (1 - r.free / r.ram)}
                detail={size(r.ram - r.free) + ' of ' + size(r.ram) + ' used'}
              />
              {drive && (
                <Meter
                  pic={HardDrive}
                  title={'Drive ' + drive.name}
                  value={100 * (1 - drive.free / drive.total)}
                  detail={size(drive.free) + ' free of ' + size(drive.total)}
                />
              )}
            </section>
          </div>
          <div className="pcColumns pcBottom">
            <section className="pcPanel">
              <div className="pcLine">
                <h2>
                  <Glyph pic={Network} />
                  Network adapters
                </h2>
                <button className="pcMore" onClick={() => view('Network adapters')}>
                  Details <Glyph pic={ChevronRight} n={14} />
                </button>
              </div>
              <div className="scrollGrid">
                <table>
                  <thead>
                    <tr>
                      <th>Adapter</th>
                      <th>Link</th>
                      <th>Incoming</th>
                      <th>Outgoing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.adapters.map((a) => (
                      <tr className={a.id === selected ? 'pcSelected' : ''} key={a.id}>
                        <td>
                          <button title={'Chart ' + a.name} onClick={() => pick(a.id)}>
                            <i className={'dot ' + (a.online ? 'online' : 'offlineDot')} />
                            {a.name}
                          </button>
                        </td>
                        <td>{a.online ? human(a.inSpeed) : 'Offline'}</td>
                        <td className="rx">{speed(s.byAdapter.get(a.id)?.rx)}</td>
                        <td className="tx">{speed(s.byAdapter.get(a.id)?.tx)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!r.adapters.length && <p className="muted">No adapters available.</p>}
              <div className="pcNote">
                Link shows the adapter’s connection speed. Incoming and outgoing show measured traffic.
              </div>
            </section>
            <section className="pcPanel">
              <div className="pcLine">
                <h2>
                  <Glyph pic={AppWindow} />
                  Connected apps
                </h2>
                <button className="pcMore" onClick={() => view('Apps & connections')}>
                  All apps <Glyph pic={ChevronRight} n={14} />
                </button>
              </div>
              <p className="muted">
                {table
                  ? active.length.toLocaleString() + ' active TCP connections across this PC'
                  : 'Checking connections…'}
              </p>
              {groups.map((a) => (
                <button
                  className="pcApp"
                  key={a.name}
                  onClick={() => view('Apps & connections', a.name)}
                >
                  <span className="truncate">{a.name}</span>
                  <b>{a.open}</b>
                  <Glyph pic={ChevronRight} n={14} />
                </button>
              ))}
              {table?.missing.length ? (
                <p className="muted">Some connection tables are unavailable.</p>
              ) : null}
            </section>
          </div>
        </>
      )}
      <div className="pcFoot">
        Read-only · Updates stop when you leave This PC. Address details start hidden.
      </div>
    </div>
  )
}
