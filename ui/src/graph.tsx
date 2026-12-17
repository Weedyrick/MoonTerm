import React, { useState } from 'react'
import { historyLength, speed, type Pair } from './activity'

// Shape-preserving cubic interpolation passes through each reading. Zero
// tangents at turning points keep the line between the measured values.
export function curve(pts: number[][]) {
  if (!pts.length) return ''
  const diffs = pts.slice(1).map(([x, y], i) => y - pts[i][1])
  const slopes = pts.map((_, i) => {
    const left = diffs[i - 1],
      right = diffs[i]
    if (!i) return right || 0
    if (i === pts.length - 1) return left
    return left * right <= 0 ? 0 : (2 * left * right) / (left + right)
  })
  return pts.reduce((line, [x, y], i) => {
    if (!i) return 'M' + x + ' ' + y
    const [px, py] = pts[i - 1],
      dx = (x - px) / 3
    return (
      line +
      ' C' +
      (px + dx) +
      ' ' +
      (py + slopes[i - 1] / 3) +
      ' ' +
      (x - dx) +
      ' ' +
      (y - slopes[i] / 3) +
      ' ' +
      x +
      ' ' +
      y
    )
  }, '')
}
export function Graph({ data, step = 1 }: { data: Pair[]; step?: number }) {
  const pts = data.slice(-historyLength),
    count = Math.max(2, pts.length)
  const width = 630,
    h = 135
  let rxPeak = 0,
    txPeak = 0
  for (const p of pts) {
    rxPeak = Math.max(rxPeak, p.rx)
    txPeak = Math.max(txPeak, p.tx)
  }
  const top = Math.max(1024, rxPeak, txPeak) * 1.07
  const base = 10 ** Math.floor(Math.log10(top))
  const ceiling = (Math.ceil((top / base) * 2) * base) / 2
  const ticks = [0, 1, 2, 3]
  const x = (i: number) => ((count - pts.length + i) / (count - 1)) * width
  const y = (value: number) => h - Math.min(h, (value * h) / ceiling)
  const [hover, setHover] = useState<number>()
  const at = hover == null ? undefined : pts[hover]
  const id = React.useId().replace(/[^a-z0-9]/gi, '')
  return (
    <div className="netPlot">
      <div className="plotUnits">
        {ticks.map((n) => (
          <span key={n}>{speed((ceiling * (3 - n)) / 3)}</span>
        ))}
      </div>
      <div
        className="plotArea"
        onMouseLeave={() => setHover(undefined)}
        onMouseMove={(event) => {
          const b = event.currentTarget.getBoundingClientRect()
          const n =
            Math.round(((event.clientX - b.left) / b.width) * (count - 1)) - count + pts.length
          setHover(n >= 0 ? n : undefined)
        }}
      >
        <svg
          role="img"
          aria-label={'Receive and transmit rates over the last ' + historyLength + ' samples'}
          viewBox={'0 0 ' + width + ' ' + h}
          preserveAspectRatio="none"
        >
          <defs>
            {(['rx', 'tx'] as const).map((k) => (
              <linearGradient key={k} id={id + k} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={'var(--' + k + ')'} stopOpacity=".28" />
                <stop offset="100%" stopColor={'var(--' + k + ')'} stopOpacity=".015" />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((n) => (
            <line
              key={n}
              x1="0"
              x2={width}
              y1={(n * h) / 3}
              y2={(n * h) / 3}
              stroke="var(--line)"
              strokeDasharray="4,4"
            />
          ))}
          {(['rx', 'tx'] as const).map((k) => {
            if (!pts.length) return null
            const line = curve(pts.map((p, i) => [x(i), y(p[k])]))
            return (
              <g key={k}>
                <path
                  d={line + ' L' + width + ' ' + h + ' L' + x(0) + ' ' + h + ' Z'}
                  fill={'url(#' + id + k + ')'}
                />
                <path
                  d={line}
                  stroke={'var(--' + k + ')'}
                  strokeWidth="2"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={width} cy={y(pts.at(-1)![k])} r={3.1} fill={'var(--' + k + ')'} />
              </g>
            )
          })}
          {at && <line x1={x(hover!)} x2={x(hover!)} y1={0} y2={h} stroke="var(--muted)" />}
        </svg>
        {at && (
          <div className="plotTip">
            <span>
              {hover === pts.length - 1
                ? 'Latest'
                : pts.length -
                  1 -
                  hover! +
                  (pts.length - 1 - hover! === 1 ? ' sample ago' : ' samples ago')}{' '}
            </span>
            <span className="rx">↓ {speed(at.rx)}</span>{' '}
            <span className="tx">↑ {speed(at.tx)}</span>
          </div>
        )}
      </div>
      {pts.length > 0 && (
        <div className="windowPeaks">
          <strong>Peak</strong>
          <span className="rx">↓ {speed(rxPeak)}</span>
          <span className="tx">↑ {speed(txPeak)}</span>
        </div>
      )}
      <div className="plotTicks">
        <span>
          {pts.length} / {historyLength} samples
        </span>
        <span>{step}s interval</span>
        <span>Latest</span>
      </div>
    </div>
  )
}
