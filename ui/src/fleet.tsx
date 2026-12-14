import React, { useEffect, useState, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  Activity,
  age,
  blank,
  inspect,
  onActivity,
  pct,
  ratio,
  reduceTraffic,
  sessions,
  signal,
  socketKey,
  speed,
  type Pair,
  type SocketRow,
} from './activity'
import { kind, readable, transports } from './connections'
import { $, div, copy, size, toast } from './common'

let root: Root | undefined
let board: HTMLElement | undefined
let selected = ''
let computer = false
export const pcOpen = () => !!root && computer
let exit = () => {}
export const fleetOpen = () => !!root
export function leaveFleet() {
  if (!root) return
  inspect('')
  root.unmount()
  root = undefined
  board?.remove()
  board = undefined
  $('#pages').hidden = false
  document.querySelector('.fleetToggle')?.classList.remove('active')
  document.querySelector('.pcToggle')?.classList.remove('active')
}
export function openFleet(target: string, back: () => void, pc = false) {
  leaveFleet()
  computer = pc
  exit = back
  selected = target || selected
  $('#pages').hidden = true
  board = div('fleetView')
  $('main').append(board)
  document.querySelector(pc ? '.pcToggle' : '.fleetToggle')?.classList.add('active')
  root = createRoot(board)
  root.render(pc ? <Computer back={back} /> : <Fleet />)
}
function time(ms: number) {
  return ms ? new Date(ms).toLocaleTimeString() : ''
}
function name(a: Activity) {
  return a.profile.name || a.linux?.hostname || readable(a.profile)
}
import { historyLength } from './activity'
import { Graph } from './graph'
import { Computer } from './pc'
function Metric({
  label,
  value,
  max,
  detail,
}: {
  label: string
  value?: number
  max?: number
  detail?: string
}) {
  return (
    <div className="gauge">
      <div className="row">
        <span className="grow">{label}</span>
        <strong className={value != null && value >= 90 ? 'red' : ''}>{pct(value)}</strong>
      </div>
      <div className="gaugeLine">
        <div
          style={{
            width: Math.min(100, value || 0) + '%',
            background: (value || 0) >= 90 ? 'var(--red)' : (value || 0) > 75 ? '#ebba71' : 'var(--rx)',
          }}
        />
      </div>
      <div className="muted">
        {detail ??
          (max ? size(Math.round(((value ?? 0) * max) / 100)) + ' / ' + size(max) : 'Unavailable')}
      </div>
    </div>
  )
}
function SocketList({ a }: { a: Activity }) {
  const [q, query] = useState(''),
    [type, setType] = useState('All'),
    [state, setState] = useState('All'),
    [page, setPage] = useState(0)
  const info = a.sockets
  const rows = info?.sockets || []
  const filter = q.toLowerCase()
  function endpoint(ip: string, port: number) {
    return (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + (port || '*')
  }
  const matches = rows.filter(
    (r) =>
      (type === 'All' || r.proto.startsWith(type)) &&
      (state === 'All' || r.state === state) &&
      [endpoint(r.local, r.port), endpoint(r.peer, r.remote), r.proto, r.state, String(r.uid ?? '')]
        .join(' ')
        .toLowerCase()
        .includes(filter),
  )
  const pages = Math.ceil(matches.length / 70)
  const start = Math.min(page, Math.max(0, pages - 1)) * 70
  function cells(r: SocketRow) {
    return [
      r.proto,
      endpoint(r.local, r.port),
      endpoint(r.peer, r.remote),
      r.state,
      r.uid ?? '—',
      r.rxq ?? '—',
      r.txq ?? '—',
    ]
  }
  const titles = ['Protocol', 'Local address', 'Peer', 'State', 'UID', 'Recv-Q', 'Send-Q']
  const changeOrder = () => {
    a.bigEndian = !a.bigEndian
    a.sockets = undefined
    a.request()
    signal()
  }
  return (
    <div className="netTable">
      <div className="netControls">
        <input
          aria-label="Filter socket table"
          type="search"
          placeholder="Filter IP, port, UID or state"
          value={q}
          onChange={(e) => {
            query(e.target.value)
            setPage(0)
          }}
        />
        <select
          aria-label="Filter protocol"
          value={type}
          onChange={(e) => {
            setType(e.target.value)
            setPage(0)
          }}
        >
          <option>All</option>
          <option>TCP</option>
          <option>UDP</option>
        </select>
        <select
          aria-label="Filter state"
          value={state}
          onChange={(e) => {
            setState(e.target.value)
            setPage(0)
          }}
        >
          <option value="All">All states</option>
          {Array.from(
            new Set([
              'Established',
              'Listening',
              'Unconnected',
              ...Object.keys(info?.counts || {}),
              state,
            ]),
          )
            .filter((t) => t !== 'All')
            .map((s) => (
              <option key={s}>{s}</option>
            ))}
        </select>
        <button
          title="Copy filtered rows as tab-separated text"
          disabled={!matches.length}
          onClick={() => {
            copy(
              [titles, ...matches.map(cells)].map((r) => r.join('\t')).join('\n'),
              'Socket rows copied',
            )
          }}
        >
          Copy rows
        </button>
      </div>
      <div className="socketInfo">
        <span>
          {matches.length} of {rows.length} sockets
        </span>
        {info && (
          <>
            <span>{info.counts.Established || 0} established</span>
            <span>{info.counts.Listening || 0} listening</span>
            <span>{info.counts['Time wait'] || 0} time wait</span>
            <span
              title="New and removed endpoint/state combinations since the previous complete table"
              className="rx"
            >
              +{a.arrivals.size} / −{a.departures}
            </span>
            <span>{time(a.socketAt)}</span>
          </>
        )}
      </div>
      {info?.truncated && (
        <p className="amber">Large table. Counts may be partial. Up to 3,000 rows are shown.</p>
      )}
      {info && info.protocols.length < 4 && (
        <p className="muted">
          Available tables · {info.protocols.join(', ') || 'None visible to this SFTP account'}
        </p>
      )}
      <div className="scrollGrid">
        <table>
          <thead>
            <tr>
              {titles.map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matches.slice(start, start + 70).map((r, i) => (
              <tr key={i} className={a.arrivals.has(socketKey(r)) ? 'arrived' : ''}>
                {cells(r).map((value, col) => (
                  <td
                    className={
                      col === 3
                        ? value === 'Listening'
                          ? 'tx'
                          : value === 'Established'
                            ? 'rx'
                            : ''
                        : ''
                    }
                    key={col}
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!matches.length && (
        <div className="muted noRows">
          {!info && a.loading
            ? 'Reading Linux socket tables…'
            : !info
              ? 'Start monitoring to read the current socket table.'
              : 'No matching rows.'}
        </div>
      )}
      <div className="netControls bottom">
        <button onClick={changeOrder} title="Switch byte order if the server uses a big-endian CPU">
          {a.bigEndian ? 'Big-endian' : 'Little-endian'}
        </button>
        <span className="spacer" />
        <button disabled={!start} onClick={() => setPage(start / 70 - 1)}>
          Previous
        </button>
        <span className="muted">
          {pages ? start / 70 + 1 : 0} / {pages}
        </span>
        <button disabled={start + 70 >= matches.length} onClick={() => setPage(start / 70 + 1)}>
          Next
        </button>
      </div>
    </div>
  )
}
function Traffic({ a, session }: { a: Activity; session: boolean }) {
  const [iface, choose] = useState('')
  const sample = a.linux
  const cards = sample?.net || []
  const selected = cards.some((n) => n.name === iface) ? iface : ''
  const series = session
    ? a.traffic.values
    : a.host.values.map((r) => (selected ? r.interfaces.get(selected) || blank() : r.rate))
  const current = series.at(-1)
  const total = session ? a.total : reduceTraffic(cards, selected)
  const sources = session
    ? ([
        ['Terminal', a.terminal],
        ['File transfers', a.transfer],
        ['Blocks', a.blocks],
      ] as [string, Pair][])
    : cards.map((n) => [n.name, n] as [string, Pair])
  return (
    <>
      <div className={'trafficGrid' + (session ? ' single' : '')}>
        <div className="plotCard">
          <div className="monitorTitle">
            <h3>{session ? 'Session throughput' : 'Network traffic'}</h3>
            {!session && (
              <select
                aria-label="Network interface"
                value={selected}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">All except loopback</option>
                {cards.map((n) => (
                  <option key={n.name}>{n.name}</option>
                ))}
              </select>
            )}
          </div>
          <div className="trafficStats">
            {(['rx', 'tx'] as const).map((k) => (
              <div className={k} key={k}>
                <div className="statLabel">{k === 'rx' ? '↓ Incoming' : '↑ Outgoing'}</div>
                <strong>{speed(current?.[k])}</strong>
                <span className="muted">{size(total[k])} total</span>
              </div>
            ))}
          </div>
          <Graph data={series} step={session ? 1 : a.interval} />
          <p className="muted">
            {session
              ? 'Application data since opening this tab. Network framing, monitor reads and SSH overhead are excluded.'
              : 'Select one adapter to avoid counting traffic twice across virtual interfaces.'}
          </p>
        </div>
        {!session && (
          <div className="resourceCard">
            <div className="monitorTitle">
              <h3>System</h3>
              <span className="muted">Up {age(sample?.uptime)}</span>
            </div>
            <Metric
              label="CPU"
              value={a.host.latest?.cpu}
              detail={(sample?.cpu?.cores || '—') + ' cores · Load ' + (sample?.load.join('  ') || '—')}
            />
            <Metric label="Memory" value={ratio(sample?.memory)} max={sample?.memory?.total} />
            <Metric label="Root disk" value={ratio(sample?.disk)} max={sample?.disk?.total} />
            <div className="detailLine">
              <span>Swap</span>
              <span>
                {sample?.memory?.swap
                  ? size(sample.memory.swapUsed) + ' / ' + size(sample.memory.swap)
                  : '—'}
              </span>
            </div>
            <div className="detailLine">
              <span>Free inodes</span>
              <span>{sample?.disk?.inodes ? sample.disk.freeInodes.toLocaleString() : '—'}</span>
            </div>
            <div className="detailLine">
              <span>Tasks</span>
              <span>{sample?.tasks || '—'}</span>
            </div>
          </div>
        )}
      </div>
      <div className="netTable">
        <div className="scrollGrid">
          <table>
            <thead>
              <tr>
                <th>{session ? 'Source' : 'Interface'}</th>
                {!session && (
                  <>
                    <th>RX / s</th>
                    <th>TX / s</th>
                  </>
                )}
                <th>Received</th>
                <th>Sent</th>
                {!session && (
                  <>
                    <th>Packets</th>
                    <th>Errors</th>
                    <th>Drops</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {sources.map(([label, source], i) => {
                const n = cards[i],
                  r = a.host.latest?.interfaces.get(label)
                return (
                  <tr key={label}>
                    <td>
                      {session ? (
                        label
                      ) : (
                        <button
                          className={'iface ' + (selected === label ? 'active' : '')}
                          onClick={() => choose(selected === label ? '' : label)}
                        >
                          {label}
                        </button>
                      )}
                    </td>
                    {!session && (
                      <>
                        <td className="rx">{speed(r?.rx)}</td>
                        <td className="tx">{speed(r?.tx)}</td>
                      </>
                    )}
                    <td>{size(source.rx)}</td>
                    <td>{size(source.tx)}</td>
                    {!session && (
                      <>
                        <td>{(n.rxPackets + n.txPackets).toLocaleString()}</td>
                        <td>{n.rxErrors + n.txErrors}</td>
                        <td>{n.rxDrops + n.txDrops}</td>
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}
type Sensor = 'cpu' | 'memory' | 'disk' | 'swap' | 'inodes' | 'load' | 'sockets'
function Trend({
  a,
  field,
  title,
  description,
}: {
  a: Activity
  field: Sensor
  title: string
  description: string
}) {
  const history = a.host.values.slice(-historyLength)
  const [hover, setHover] = useState<number>()
  const ratioField = field !== 'load' && field !== 'sockets'
  const values = history.map((s) => s[field]).filter((n): n is number => n != null)
  const peak = values.length ? Math.max(...values) : undefined
  const scale = ratioField ? 100 : Math.max(1, (peak ?? 1) * 1.12)
  const show = (n?: number) =>
    n == null ? '—' : ratioField ? pct(n) : field === 'load' ? n.toFixed(2) : n.toLocaleString()
  const n = history.length
  const x = (i: number) => (n <= 1 ? 150 : 3 + (294 * i) / (n - 1))
  const y = (v: number) => 55 - Math.max(0, Math.min(1, v / scale)) * 50
  let points = ''
  history.forEach((s, i) => {
    const value = s[field]
    if (value != null)
      points += (i && history[i - 1][field] != null ? ' L' : ' M') + x(i) + ' ' + y(value)
  })
  const idx = hover == null ? n - 1 : Math.max(0, Math.min(n - 1, hover))
  const sample = history[idx],
    value = sample?.[field]
  return (
    <article className={'resourceTrend sensor-' + field}>
      <div className="trendTitle">
        <span>{title}</span>
        <strong>{show(value)}</strong>
      </div>
      <svg
        role="img"
        aria-label={title + ' history'}
        viewBox="0 0 300 60"
        preserveAspectRatio="none"
        onPointerLeave={() => setHover(undefined)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setHover(Math.round(((n - 1) * (e.clientX - r.left)) / r.width))
        }}
      >
        {[5, 30, 55].map((v) => (
          <line key={v} x1="0" y1={v} x2="300" y2={v} stroke="var(--edge)" strokeDasharray="2 4" />
        ))}
        {a.limit > 0 && ['cpu', 'memory', 'disk'].includes(field) && (
          <line
            x1={0}
            x2={300}
            y1={y(a.limit)}
            y2={y(a.limit)}
            stroke="var(--red)"
            strokeDasharray="6 4"
          />
        )}
        {points && (
          <path
            d={points}
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {value != null && <circle cx={x(idx)} cy={y(value)} r="3" fill="currentColor" />}
      </svg>
      <div className="trendLegend">
        <span>{hover != null && sample ? time(sample.at) : description}</span>
        <span>{peak == null ? '' : 'Peak ' + show(peak)}</span>
      </div>
    </article>
  )
}
function Resources({ a }: { a: Activity }) {
  const h = a.linux!
  const { memory: m, disk: d } = h
  const usage = (v: typeof m | typeof d) => (v ? size(v.used) + ' / ' + size(v.total) : 'Unavailable')
  const cpu = h.cpu?.cores
  const data = a.host.values.slice(-historyLength)
  const load = h.load.map((x) => x.toFixed(2)).join('  /  ') || '—'
  return (
    <div className="resourceView">
      <div className="resourceGrid">
        <Trend
          a={a}
          field="cpu"
          title="CPU"
          description={cpu ? cpu + ' logical CPUs' : 'Waiting for counters'}
        />
        <Trend a={a} field="memory" title="Memory" description={usage(m)} />
        <Trend a={a} field="disk" title="Root disk" description={usage(d)} />
        <Trend a={a} field="load" title="Load · 1 min" description={load} />
        <Trend
          a={a}
          field="swap"
          title="Swap"
          description={
            m ? (m.swap ? size(m.swapUsed) + ' / ' + size(m.swap) : 'No swap configured') : 'Unavailable'
          }
        />
        <Trend
          a={a}
          field="inodes"
          title="Root inodes"
          description={d?.inodes ? d.freeInodes.toLocaleString() + ' free' : 'Unavailable'}
        />
      </div>
      <div className="resourceLine">
        <h3>Logical CPUs</h3>
        <span>{h.tasks || '—'} running / total tasks</span>
        <span className="spacer" />
        <span>
          {data.length} samples · {h.elapsed} ms read
        </span>
        <button
          className="secondary small"
          onClick={() => {
            const rows = [
              [
                'UTC',
                'CPU %',
                'RAM %',
                'Root %',
                'Swap %',
                'Inodes %',
                'Load 1m',
                'Sockets',
                'RX B/s',
                'TX B/s',
              ].join('\t'),
              ...data.map((s) =>
                [
                  new Date(s.at).toISOString(),
                  ...[
                    s.cpu,
                    s.memory,
                    s.disk,
                    s.swap,
                    s.inodes,
                    s.load,
                    s.sockets,
                    s.rate.rx,
                    s.rate.tx,
                  ].map((n) => n?.toFixed(2) ?? ''),
                ].join('\t'),
              ),
            ]
            void copy(rows.join('\n'), 'Samples copied')
          }}
        >
          Copy samples
        </button>
      </div>
      <div className="coreMeters">
        {a.processors.map((c) => (
          <div className="coreMeter" key={c.id}>
            <span>CPU {c.id}</span>
            <span className="meter">
              <i style={{ width: (c.usage ?? 0) + '%' }} />
            </span>
            <b>{pct(c.usage)}</b>
          </div>
        ))}
        {!a.processors.length && <span>Per-core counters unavailable</span>}
      </div>
      {cpu != null && a.processors.length < cpu && (
        <p className="muted">
          Showing {a.processors.length} of {cpu} CPU counters.
        </p>
      )}
    </div>
  )
}
function Events({ items, choose }: { items: Activity[]; choose: (a: Activity) => void }) {
  const [warnings, onlyWarnings] = useState(false)
  const events = items
    .flatMap((a) => a.events.map((e) => ({ ...e, a })))
    .filter((e) => !warnings || e.level !== 'info')
    .sort((a, b) => b.at - a.at)
    .slice(0, 160)
  return (
    <div className="fleetEvents">
      <div className="resourceLine">
        <h3>Monitoring history</h3>
        <span>Current tabs only · {events.length} events</span>
        <span className="spacer" />
        <button
          aria-pressed={warnings}
          className={'small secondary' + (warnings ? ' chosen' : '')}
          onClick={() => onlyWarnings(!warnings)}
        >
          {warnings ? 'Show all events' : 'Alerts only'}
        </button>
      </div>
      <div className="historyList">
        {events.map((e, i) => (
          <button key={i} className={'historyEntry ' + e.level} onClick={() => choose(e.a)}>
            <time>{time(e.at)}</time>
            <b className="truncate">{name(e.a)}</b>
            <span>{e.message}</span>
            <span>View ↗</span>
          </button>
        ))}
        {!events.length && (
          <div className="migrationBlank">No matching events in the displayed sessions.</div>
        )}
      </div>
    </div>
  )
}
function Details({ a }: { a: Activity }) {
  const [pane, setPane] = useState(a.canWatch ? 'traffic' : 'session')
  useEffect(() => {
    inspect(pane === 'sockets' ? a.id : '')
    return () => inspect('')
  }, [pane, a])
  const title = a.linux?.hostname || name(a)
  return (
    <section className="detailCard">
      <div className="monitorTitle">
        <div className="grow">
          <h2 className="truncate" title={title}>
            {title}
          </h2>
          <div className="muted truncate">
            {readable(a.profile)}
            {a.linux?.kernel ? ' · Linux ' + a.linux.kernel : ''} · {age(a.up)} session
          </div>
        </div>
        {a.connected && a.canWatch && (
          <>
            <select
              aria-label="Resource threshold"
              title="Notify in MoonTerm when CPU, memory or disk reaches this limit for two samples"
              value={a.limit}
              onChange={(e) => a.setLimit(Number(e.target.value))}
            >
              <option value={0}>Alerts off</option>
              {[70, 80, 90, 95].map((n) => (
                <option key={n} value={n}>
                  Alert at {n}%
                </option>
              ))}
            </select>
            <select
              aria-label="Sampling interval"
              value={a.interval}
              onChange={(e) => {
                a.interval = Number(e.target.value)
                a.request()
                signal()
              }}
            >
              {[2, 5, 10, 30].map((n) => (
                <option key={n} value={n}>
                  {n} seconds
                </option>
              ))}
            </select>
            <button className="secondary small" onClick={() => (a.watching ? a.stop() : a.begin())}>
              {a.watching ? 'Pause' : a.linux ? 'Resume' : 'Monitor Linux'}
            </button>
          </>
        )}
        <button className="primary small" onClick={a.focus}>
          Open tab ↗
        </button>
      </div>
      <div className="metricsNav">
        {a.canWatch && (
          <>
            <button className={pane === 'traffic' ? 'chosen' : ''} onClick={() => setPane('traffic')}>
              Server traffic
            </button>
            <button className={pane === 'sockets' ? 'chosen' : ''} onClick={() => setPane('sockets')}>
              Connections
            </button>
            <button
              className={pane === 'resources' ? 'chosen' : ''}
              onClick={() => setPane('resources')}
            >
              Resources
            </button>
          </>
        )}
        <button className={pane === 'session' ? 'chosen' : ''} onClick={() => setPane('session')}>
          Session I/O
        </button>
        <span className="spacer" />
        <span className="muted">
          {a.connected
            ? pane === 'session'
              ? 'Local counters'
              : a.stale
                ? 'Stale'
                : a.watching
                  ? a.last
                    ? 'Updated ' + time(a.last)
                    : 'Sampling…'
                  : a.linux
                    ? 'Paused'
                    : 'Off'
            : 'Disconnected'}
        </span>
      </div>
      {a.alert && (
        <div className="netMessage red">
          {a.alert} · Limit {a.limit}% reached for two consecutive samples
        </div>
      )}
      {a.error && <div className="netMessage red">{a.error}</div>}
      {a.reason && <div className="netMessage">{a.reason}</div>}
      {pane === 'session' ? (
        <Traffic key="session" a={a} session />
      ) : !a.linux ? (
        <div className="monitorEmpty">
          <h3>{a.loading ? 'Reading Linux counters…' : 'Live Linux monitoring'}</h3>
          <p>
            Use the current SFTP connection to read system, network and socket statistics. No software is
            installed on the server.
          </p>
          {!a.loading && a.connected && (
            <button className="primary" onClick={() => a.begin()}>
              Start monitoring
            </button>
          )}
        </div>
      ) : pane === 'resources' ? (
        <Resources a={a} />
      ) : pane === 'sockets' ? (
        <SocketList a={a} />
      ) : (
        <Traffic key="server" a={a} session={false} />
      )}
    </section>
  )
}
function Fleet() {
  const [, render] = useState(0)
  const [id, pick] = useState(selected)
  const [filter, search] = useState('')
  const [sort, order] = useState('tabs')
  const [events, showEvents] = useState(false)
  useEffect(() => onActivity(() => render((x) => x + 1)), [])
  const all = sessions()
  const live = all.filter((a) => a.connected)
  const watching = live.filter((a) => a.watching)
  const shown = all.filter((a) =>
    [name(a), readable(a.profile), a.linux?.hostname, a.profile.options?.group, kind(a.profile)]
      .join(' ')
      .toLowerCase()
      .includes(filter.toLowerCase()),
  )
  const server = shown.find((s) => s.id === id) || shown[0]
  if (sort === 'cpu') shown.sort((a, b) => (b.host.latest?.cpu ?? -1) - (a.host.latest?.cpu ?? -1))
  if (sort === 'ram') shown.sort((a, b) => (b.host.latest?.memory ?? -1) - (a.host.latest?.memory ?? -1))
  if (sort === 'disk') shown.sort((a, b) => (b.host.latest?.disk ?? -1) - (a.host.latest?.disk ?? -1))
  if (sort === 'alerts')
    shown.sort(
      (a, b) => Number(!!b.alert || !!b.error || b.stale) - Number(!!a.alert || !!a.error || a.stale),
    )
  if (sort === 'tx')
    shown.sort(
      (a, b) =>
        (b.host.latest?.rate.tx ?? b.traffic.latest?.tx ?? 0) -
        (a.host.latest?.rate.tx ?? a.traffic.latest?.tx ?? 0),
    )
  if (sort === 'rx')
    shown.sort(
      (a, b) =>
        (b.host.latest?.rate.rx ?? b.traffic.latest?.rx ?? 0) -
        (a.host.latest?.rate.rx ?? a.traffic.latest?.rx ?? 0),
    )
  if (sort === 'name') shown.sort((a, b) => name(a).localeCompare(name(b)))
  const available = shown.filter((a) => a.canWatch && a.connected && !a.watching)
  return (
    <>
      <div className="fleetHeading">
        <div className="grow">
          <h1>Connections</h1>
          <p className="muted">
            {live.length} active · {watching.length} monitored · {all.length - live.length} closed
          </p>
        </div>
        {watching.length > 0 && (
          <button className="secondary" onClick={() => watching.forEach((a) => a.stop())}>
            Pause all
          </button>
        )}
        <button
          className="secondary"
          disabled={!available.length}
          title="Start read-only Linux monitoring on the visible SFTP sessions"
          onClick={() => {
            for (const a of available) a.begin()
            signal()
          }}
        >
          Monitor {filter ? 'shown' : 'all'}
        </button>
        <button className="secondary" onClick={exit}>
          Back to tabs
        </button>
      </div>
      <div className="fleetSummary">
        <div className="netControls">
          <input
            type="search"
            value={filter}
            placeholder="Filter by server, address, group or protocol"
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="Sort sessions" value={sort} onChange={(e) => order(e.target.value)}>
            <option value="tabs">Tab order</option>
            <option value="name">Name</option>
            <option value="rx">Highest receive rate</option>
            <option value="tx">Highest transmit rate</option>
            <option value="cpu">Highest CPU</option>
            <option value="ram">Highest memory</option>
            <option value="disk">Highest disk use</option>
            <option value="alerts">Alerts first</option>
          </select>
          <button
            className={'secondary' + (events ? ' chosen' : '')}
            aria-pressed={events}
            onClick={() => showEvents(!events)}
          >
            Event history
          </button>
        </div>
        <div className="scrollGrid serverGrid">
          <table>
            <thead>
              <tr>
                <th>Session</th>
                <th>CPU</th>
                <th>RAM</th>
                <th>Disk</th>
                <th>RX ↓</th>
                <th>TX ↑</th>
                <th>Sockets</th>
                <th>Uptime</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => {
                const h = a.linux,
                  r = a.host.latest,
                  rates = h ? r?.rate : a.traffic.latest
                return (
                  <tr
                    key={a.id}
                    className={a.id === server?.id ? 'chosen' : ''}
                    onClick={() => {
                      selected = a.id
                      pick(a.id)
                    }}
                    onDoubleClick={a.focus}
                  >
                    <td>
                      <button className="serverName" title={readable(a.profile)}>
                        <i
                          className={
                            'dot ' + (a.connected ? (a.watching ? 'online' : '') : 'offlineDot')
                          }
                        />
                        <span className="truncate">
                          {name(a)}
                          <small>
                            {transports[kind(a.profile)][0]} ·{' '}
                            {!a.connected
                              ? 'Closed'
                              : a.error
                                ? 'Unavailable'
                                : a.stale
                                  ? 'Stale'
                                  : a.watching
                                    ? a.alert
                                      ? 'High usage'
                                      : 'Live'
                                    : h
                                      ? 'Paused'
                                      : 'Session I/O'}
                          </small>
                        </span>
                      </button>
                    </td>
                    {[r?.cpu, ratio(h?.memory), ratio(h?.disk)].map((v, i) => (
                      <td key={i} className={a.limit && v != null && v >= a.limit ? 'red' : ''}>
                        {pct(v)}
                      </td>
                    ))}
                    <td className="rx">{speed(rates?.rx)}</td>
                    <td className="tx">{speed(rates?.tx)}</td>
                    <td>{h?.socketCount?.toLocaleString() || '—'}</td>
                    <td>{age(h?.uptime)}</td>
                    <td className="netActions">
                      <button
                        title="Focus tab"
                        onClick={(e) => {
                          e.stopPropagation()
                          a.focus()
                        }}
                      >
                        Open
                      </button>
                      <button
                        title="Duplicate connection in a new disconnected tab"
                        onClick={(e) => {
                          e.stopPropagation()
                          a.duplicate()
                        }}
                      >
                        Clone
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {events && (
          <Events
            items={shown}
            choose={(a) => {
              selected = a.id
              pick(a.id)
              showEvents(false)
            }}
          />
        )}
        {!shown.length && (
          <div className="monitorEmpty">
            <h3>{filter ? 'No matches' : 'No sessions yet'}</h3>
            <p>Open a session to see its traffic. Linux server metrics are available over SFTP.</p>
            <button className="primary" onClick={exit}>
              Return to workspace
            </button>
          </div>
        )}
      </div>
      {server && <Details a={server} key={server.id + (server.canWatch ? 'linux' : '')} />}
    </>
  )
}
