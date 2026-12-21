import {
  Clock3,
  Activity as Pulse,
  ArrowDownToLine,
  ArrowUpFromLine,
  ShieldCheck,
  Copy,
  Gauge,
  Network,
  FolderOpen,
  Cable,
  CircleCheck,
  CircleAlert,
  Clock,
  RotateCw,
} from 'lucide'
import { call, copy, toast, div, el, span, btn, icon, panel, size, type Profile } from './common'
import { age, speed, type Activity } from './activity'
import { fileMode, kind, secure, readable, transports } from './connections'

type Line = { at: Date; what: string; warning: boolean }
export class ConnectionLog {
  private lines: Line[] = []
  latency?: number
  record(what: string, warning = false) {
    this.lines.unshift({ at: new Date(), what, warning })
    this.lines.length = Math.min(this.lines.length, 32)
  }
  async show(
    p: Profile,
    a: Activity | undefined,
    fingerprint: string,
    repair: () => Promise<void>,
    reconnect: () => unknown,
    networkProfile: () => Profile,
  ) {
    if (document.querySelector('.linkSheet')) return
    const kindOf = kind(p),
      endpoint = readable(p)
    const line = (key: string, value: string) =>
      div('linkItem', span('muted', key), span('linkValue', value))
    const metric = (pic: Parameters<typeof icon>[0], label: string) =>
      div('linkMetric', span('row', icon(pic, 15), label), el('strong', '', '—'), span('muted', ''))
    const up = metric(Clock3, 'Duration'),
      rx = metric(ArrowDownToLine, 'Received'),
      tx = metric(ArrowUpFromLine, 'Sent')
    const status = span('channelStatus')
    const head = div(
      'linkHead',
      icon(transports[kindOf][1], 24),
      div('grow', el('h2', '', p.name || transports[kindOf][3]), div('soft mono', endpoint)),
      status,
    )
    const tools = div('linkActions')
    const info = div('linkInfo', line('Protocol', transports[kindOf][3]))
    if (p.options?.proxy) info.append(line('Proxy', p.options.proxy))
    const opts = p.options!
    if (secure(kindOf))
      info.append(
        line(
          'Sign-in',
          {
            key: 'Private key',
            agent: 'SSH agent or default key',
            password: 'Password',
            interactive: 'OpenSSH prompt',
          }[p.auth],
        ),
        line(
          'Keepalive',
          opts.keepAlive ? opts.keepAlive + ' s · ' + opts.missed + ' missed replies' : 'Off',
        ),
        line('Address family', opts.proxy ? 'Selected by proxy' : opts.family.toUpperCase()),
        line('Compression', opts.compression ? 'Requested' : 'Off'),
      )
    if (kindOf === 'serial')
      info.append(
        line(
          'Serial framing',
          opts.baud +
            ' baud · ' +
            opts.bits +
            ' bits · ' +
            opts.parity +
            ' parity · ' +
            opts.stops +
            ' stop',
        ),
        line('Flow control', opts.flow),
      )
    if (kindOf === 'local') info.append(line('Shell', readable(p)))
    const response = span('muted', '')
    const check = btn(
      'Measure SFTP response',
      Gauge,
      async () => {
        if (!a?.connected || !a.canWatch) return
        check.disabled = true
        response.textContent = 'Waiting for SFTP…'
        try {
          const { ms } = await call<{ ms: number }>('measureFiles', { session: a.id })
          this.latency = ms
          response.textContent = ms.toFixed(1) + ' ms · SFTP response'
          this.record('SFTP responded in ' + ms.toFixed(1) + ' ms')
        } catch (e) {
          this.record('SFTP response check failed', true)
          response.textContent = e instanceof Error ? e.message : 'No reply'
        } finally {
          check.disabled = false
          draw()
        }
      },
      'secondary small',
      'Measure response',
    )
    if (this.latency != null) response.textContent = this.latency.toFixed(1) + ' ms · Last SFTP response'
    const retry = btn(
      'Restore file channel',
      RotateCw,
      async () => {
        retry.disabled = true
        try {
          await repair()
        } finally {
          retry.disabled = false
          draw()
        }
      },
      'secondary small',
      'Retry SFTP',
    )
    const fresh = btn(
      'Reconnect session',
      RotateCw,
      () => {
        body.closest('.drawer')?.querySelector<HTMLButtonElement>('.dialogActions .primary')?.click()
        return reconnect()
      },
      'secondary small',
      'Reconnect',
    )
    const channel = span('soft')
    const probe = div(
      'linkProbe',
      div('row', icon(FolderOpen, 16), channel, span('spacer'), check, retry),
      response,
      span('muted', 'Uses one read-only directory request on this connection.'),
    )
    const history = div('linkHistory')
    const body = div('dialogBody linkSheet', head, div('linkMetrics', up, rx, tx), info)
    if (fingerprint) {
      const fp = div(
        'keyLine',
        icon(ShieldCheck, 16),
        el('code', 'grow', fingerprint),
        btn('Copy fingerprint', Copy, () => {
          copy(fingerprint, 'Fingerprint copied')
        }),
      )
      body.append(fp)
    }
    if (fileMode(kindOf) && a) body.append(probe)
    if (secure(kindOf)) {
      const crypto = span('muted', 'Run a handshake without sign-in to see the negotiated algorithms.')
      const cryptoBtn = btn(
        'Check crypto',
        ShieldCheck,
        async () => {
          cryptoBtn.disabled = true
          crypto.textContent = 'Checking…'
          try {
            const info = await call<{
              kex: string
              hostKey: string
              cipherRx: string
              macRx: string
              cipherTx: string
              macTx: string
              pq: boolean
            }>('cryptoInfo', { profile: networkProfile() })
            crypto.textContent =
              info.kex +
              (info.pq ? ' (post-quantum)' : ' (classical)') +
              ' · ' +
              info.hostKey +
              ' · ' +
              info.cipherTx +
              (info.macTx && info.macTx !== '<implicit>' ? ' / ' + info.macTx : '')
          } catch (e) {
            crypto.textContent = e instanceof Error ? e.message : String(e)
          } finally {
            cryptoBtn.disabled = false
          }
        },
        'secondary small',
        'Check crypto',
      )
      body.append(div('linkItem', span('muted', 'Negotiated crypto'), crypto, cryptoBtn))
    }
    const copyInfo = btn(
      'Copy connection summary',
      Copy,
      () => {
        const text = [endpoint, info.innerText, fingerprint, history.innerText]
          .filter(Boolean)
          .join('\r\n')
        copy(text, 'Summary copied with host and username')
      },
      'small',
      'Copy summary',
    )
    tools.append(el('strong', 'grow', 'Session events'), copyInfo, fresh)
    body.append(tools, history)
    let last: Line | undefined
    const draw = () => {
      const open = !!a?.connected
      status.textContent = a ? (open ? 'Open' : 'Ended') : 'Setup'
      status.classList.toggle('connected', open)
      fresh.hidden = !a || open
      probe.hidden = !open
      channel.textContent = a?.canWatch ? 'SFTP connected' : 'SFTP unavailable'
      check.hidden = !a?.canWatch
      retry.hidden = !!a?.canWatch || kindOf !== 'ssh'
      if (a) {
        for (const [element, value, note] of [
          [up, age(a.up), new Date(a.start).toLocaleTimeString()],
          [rx, size(a.total.rx), open ? speed(a.traffic.latest?.rx) : 'Total'],
          [tx, size(a.total.tx), open ? speed(a.traffic.latest?.tx) : 'Total'],
        ] as const) {
          element.querySelector('strong')!.textContent = value
          element.querySelector('.muted')!.textContent = note
        }
      }
      if (last === this.lines[0]) return
      last = this.lines[0]
      history.replaceChildren(
        ...this.lines.map((l) =>
          div(
            'eventLine' + (l.warning ? ' warn' : ''),
            icon(l.warning ? CircleAlert : CircleCheck, 14),
            span('grow', l.what),
            span('muted', l.at.toLocaleTimeString()),
          ),
        ),
      )
    }
    draw()
    const timer = setInterval(draw, 700)
    try {
      await panel('Connection details', body, 'Done', false, { cancel: '' })
    } finally {
      clearInterval(timer)
    }
  }
}
