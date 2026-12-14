import { call, size, toast, type Profile } from './common'

export type Pair = { rx: number; tx: number }
export type Interface = Pair & {
  name: string
  rxPackets: number
  txPackets: number
  rxErrors: number
  txErrors: number
  rxDrops: number
  txDrops: number
}
export type SocketRow = {
  proto: string
  local: string
  port: number
  peer: string
  remote: number
  state: string
  uid: number | null
  rxq: number
  txq: number
}
type Counter = { total: number; busy: number }
function utilization(current?: Counter | null, prev?: Counter | null) {
  if (!current || !prev || current.total <= prev.total || current.busy < prev.busy) return undefined
  return Math.min(100, ((current.busy - prev.busy) * 100) / (current.total - prev.total))
}
export type Snapshot = {
  cpu: (Counter & { cores: number; processors: (Counter & { id: number })[] }) | null
  memory: { total: number; used: number; available: number; swap: number; swapUsed: number } | null
  disk: { total: number; used: number; available: number; inodes: number; freeInodes: number } | null
  hostname: string
  kernel: string
  uptime: number | null
  load: number[]
  tasks: string
  elapsed: number
  sockets: SocketRow[]
  socketCount: number | null
  net: Interface[]
  missing: string[]
  truncated: boolean
  protocols: string[]
  counts: Record<string, number>
}
export type Sample = {
  at: number
  rate: Pair
  interfaces: Map<string, Pair>
  cpu?: number
  memory?: number
  disk?: number
  swap?: number
  inodes?: number
  load?: number
  sockets?: number
}
let useBits = false
export let historyLength = 60
export function graphSettings(bits: boolean, count: number) {
  useBits = bits
  historyLength = count
}
export function speed(n: number | undefined) {
  if (n == null) return '—'
  if (!useBits) return size(Math.round(n)) + '/s'
  let amount = n * 8,
    i = 0
  while (amount >= 1000 && i < 4) {
    amount /= 1000
    i++
  }
  return (
    amount.toFixed(i && amount < 100 ? 1 : 0) + ' ' + ['bit', 'kbit', 'Mbit', 'Gbit', 'Tbit'][i] + '/s'
  )
}
export const pct = (n: number | undefined) => (n == null ? '—' : n.toFixed(1) + '%')
export const ratio = (x: { total: number; used: number } | null | undefined) =>
  x?.total ? (100 * x.used) / x.total : undefined
export const age = (seconds: number | null | undefined) => {
  if (seconds == null) return '—'
  seconds = Math.floor(Math.max(0, seconds))
  const d = Math.floor(seconds / 86400),
    h = Math.floor((seconds % 86400) / 3600),
    m = Math.floor((seconds % 3600) / 60)
  return d
    ? d + 'd ' + h + 'h'
    : h
      ? h + 'h ' + m + 'm'
      : m
        ? m + 'm ' + (seconds % 60) + 's'
        : seconds + 's'
}
function change(current: number, old: number | undefined, seconds: number) {
  return old == null || seconds <= 0 || current < old ? 0 : (current - old) / seconds
}
export const blank = (): Pair => ({ rx: 0, tx: 0 })
export function add(target: Pair, from: Pair) {
  target.rx += from.rx
  target.tx += from.tx
  return target
}
export function reduceTraffic(net: Interface[], name = '') {
  return net
    .filter((n) => (name ? n.name === name : n.name !== 'lo'))
    .reduce((acc, n) => add(acc, n), blank())
}
export const socketKey = (s: SocketRow) =>
  [s.proto, s.local, s.port, s.peer, s.remote, s.uid, s.state].join('/')
const records = new Map<string, Activity>()
let detailed = ''
const listeners = new Set<() => void>()
export const activity = (id: string) => records.get(id)
export const sessions = () => Array.from(records.values())
export function signal() {
  for (const fn of listeners) fn()
}
export function onActivity(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export function inspect(id: string) {
  if (id === detailed) return
  detailed = id
  if (id) {
    const record = records.get(id)
    if (record?.watching) record.request()
  }
}
const counter = new TextEncoder()
export const bytes = (text: string) => counter.encode(text).length
class History<T> {
  values: T[] = []
  push(item: T) {
    this.values.push(item)
    if (this.values.length > 120) this.values.shift()
  }
  get latest() {
    return this.values.at(-1)
  }
}
export class Activity {
  readonly start = Date.now()
  ended = 0
  terminal = blank()
  transfer = blank()
  blocks = blank()
  traffic = new History<Pair>()
  host = new History<Sample>()
  processors: { id: number; usage?: number }[] = []
  events: { at: number; message: string; level: 'info' | 'warning' | 'recovery' }[] = []
  private record(message: string, level: 'info' | 'warning' | 'recovery' = 'info') {
    this.events.unshift({ at: Date.now(), message, level })
    if (this.events.length > 80) this.events.pop()
  }
  canWatch = false
  watching = false
  loading = false
  interval = 2
  error = ''
  linux?: Snapshot
  sockets?: Snapshot
  socketAt = 0
  arrivals = new Set<string>()
  departures = 0
  limit = 0
  alert = ''
  private prior = new Set<string>()
  private alarm = new Set<string>()
  private checkResources(cpu: number | undefined, data: Snapshot) {
    if (!this.limit) return
    const list: [string, number | undefined][] = [
      ['CPU', cpu],
      ['Memory', ratio(data.memory)],
      ['Root disk', ratio(data.disk)],
    ]
    const over = new Set(list.filter(([, v]) => v != null && v >= this.limit).map(([k]) => k))
    const high = list.filter(([k]) => over.has(k) && this.prior.has(k))
    this.alert = high.map(([k, v]) => k + ' ' + pct(v)).join(' · ')
    for (const [label, v] of list) {
      if (v == null) continue
      if (over.has(label) && this.prior.has(label) && !this.alarm.has(label))
        this.record(
          label + ' at ' + pct(v) + ' · crossed ' + this.limit + '% for two samples',
          'warning',
        )
      if (!over.has(label) && this.alarm.has(label))
        this.record(label + ' back below ' + this.limit + '% · ' + pct(v), 'recovery')
    }
    if (high.some(([k]) => !this.alarm.has(k)))
      toast((this.profile.name || this.profile.host) + ' · ' + this.alert, true)
    this.alarm = new Set(high.map(([k]) => k))
    this.prior = over
  }
  setLimit(n: number) {
    this.limit = n
    this.alert = ''
    this.prior.clear()
    this.alarm.clear()
    signal()
  }
  bigEndian = false
  last = 0
  reason = ''
  private failures = 0
  private next = 0
  private generation = 0
  private tickAt = performance.now()
  private previous = blank()
  private previousSample?: Snapshot
  private previousAt = 0
  constructor(
    readonly id: string,
    public profile: Profile,
    readonly focus: () => void,
    readonly duplicate: () => void,
  ) {
    records.set(id, this)
  }
  get total() {
    return add(add(add(blank(), this.terminal), this.transfer), this.blocks)
  }
  get connected() {
    return this.ended === 0
  }
  get up() {
    return ((this.ended || Date.now()) - this.start) / 1000
  }
  get stale() {
    return this.watching && !!this.last && Date.now() - this.last > Math.max(12000, this.interval * 3000)
  }
  tick(now: number) {
    if (!this.connected) return
    const elapsed = (now - this.tickAt) / 1000
    const t = this.total
    this.traffic.push({
      rx: change(t.rx, this.previous.rx, elapsed),
      tx: change(t.tx, this.previous.tx, elapsed),
    })
    this.previous = t
    this.tickAt = now
    if (this.watching && now >= this.next && !this.loading) this.poll()
  }
  begin() {
    if (!this.canWatch || !this.connected) return
    this.error = ''
    if (!this.watching) this.record(this.last ? 'Monitoring resumed' : 'Monitoring started')
    this.watching = true
    this.failures = 0
    this.previousSample = undefined
    this.request()
  }
  stop() {
    this.generation++
    if (this.watching) this.record(this.ended ? 'Session ended' : 'Monitoring paused')
    this.watching = false
    this.prior.clear()
    this.alarm.clear()
    this.alert = ''
    this.previousSample = undefined
    signal()
  }
  request() {
    this.next = 0
    if (!this.loading && this.connected && this.watching) this.poll()
  }
  private async poll() {
    if (this.loading || !this.watching || !this.connected) return
    this.loading = true
    this.next = performance.now() + this.interval * 1000
    const generation = this.generation
    const sockets = detailed === this.id
    try {
      const current = await call<Snapshot>('metrics', {
        session: this.id,
        sockets,
        bigEndian: this.bigEndian,
      })
      if (this.generation !== generation || !this.connected) return
      const prev = this.previousSample
      const now = performance.now()
      const elapsed = (now - this.previousAt) / 1000
      const dt = current.uptime != null && prev?.uptime != null ? current.uptime - prev.uptime : elapsed
      const interfaces = new Map<string, Pair>(),
        rate = blank()
      for (const n of current.net) {
        const old = prev?.net.find((x) => x.name === n.name)
        const r = { rx: change(n.rx, old?.rx, dt), tx: change(n.tx, old?.tx, dt) }
        interfaces.set(n.name, r)
        if (n.name !== 'lo') add(rate, r)
      }
      const cpu = utilization(current.cpu, prev?.cpu)
      const oldCores = new Map(prev?.cpu?.processors.map((c) => [c.id, c]))
      this.processors = (current.cpu?.processors || []).map((c) => ({
        id: c.id,
        usage: utilization(c, oldCores.get(c.id)),
      }))
      this.last = Date.now()
      const { memory, disk } = current
      this.host.push({
        at: this.last,
        rate,
        interfaces,
        cpu,
        memory: ratio(memory),
        disk: ratio(disk),
        inodes: disk?.inodes ? 100 * (1 - disk.freeInodes / disk.inodes) : undefined,
        swap: memory?.swap ? (100 * memory.swapUsed) / memory.swap : undefined,
        load: current.load[0],
        sockets: current.socketCount ?? undefined,
      })
      if (this.failures) this.record('Monitoring recovered', 'recovery')
      if (prev?.uptime != null && current.uptime != null && current.uptime < prev.uptime)
        this.record('Server uptime reset', 'warning')
      this.previousSample = current
      this.previousAt = now
      this.linux = current
      this.checkResources(cpu, current)
      if (sockets) {
        const before = this.sockets
        this.arrivals.clear()
        this.departures = 0
        if (
          before &&
          !before.truncated &&
          !current.truncated &&
          before.protocols.join() === current.protocols.join()
        ) {
          const old = new Set(before.sockets.map(socketKey)),
            now = new Set(current.sockets.map(socketKey))
          for (const key of now) if (!old.has(key)) this.arrivals.add(key)
          for (const key of old) if (!now.has(key)) this.departures++
        }
        this.sockets = current
        this.socketAt = this.last
      }
      this.failures = 0
      this.error = ''
    } catch (err) {
      if (generation !== this.generation) return
      if (!this.failures) this.record('Linux metrics unavailable', 'warning')
      this.error = err instanceof Error ? err.message : String(err)
      if (++this.failures >= 2 || !this.linux) this.stop()
    } finally {
      this.loading = false
      signal()
    }
  }
  end(reason: string) {
    this.ended = Date.now()
    this.reason = reason
    this.stop()
  }
  dispose() {
    this.stop()
    records.delete(this.id)
    signal()
  }
}
setInterval(() => {
  const now = performance.now()
  for (const a of records.values()) a.tick(now)
  signal()
}, 1000)
