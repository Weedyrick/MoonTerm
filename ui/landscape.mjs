// Original layered vector scene. Seeded so builds reproduce the same ridgelines.
export function landscape() {
  let seed = 72
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 160" width="800" height="160" preserveAspectRatio="xMaxYMid slice"><defs>' +
    '<linearGradient id="sky" x2=".15" y2="1"><stop stop-color="#111e36"/><stop offset=".5" stop-color="#19455b"/><stop offset=".87" stop-color="#42b7bb"/><stop offset="1" stop-color="#9de5cf"/></linearGradient>' +
    '<radialGradient id="aura"><stop stop-color="#a4fbe7" stop-opacity=".7"/><stop offset=".32" stop-color="#66e9cd" stop-opacity=".26"/><stop offset="1" stop-color="#5fc7d5" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="moon" x2=".3" y2="1"><stop stop-color="#f0fff6"/><stop offset="1" stop-color="#9aeada"/></linearGradient>' +
    '<linearGradient id="fade"><stop stop-color="#141e2c"/><stop offset=".23" stop-color="#141e2c" stop-opacity=".94"/><stop offset=".68" stop-color="#121a28" stop-opacity="0"/></linearGradient>' +
    '<linearGradient id="front" x2="0" y2="1"><stop stop-color="#102e40"/><stop offset="1" stop-color="#0d1a2b"/></linearGradient>' +
    '</defs><path fill="url(#sky)" d="M0 0H800V160H0Z"/><circle cx="619" cy="67" r="139" fill="url(#aura)"/>'
  for (let i = 0; i < 164; i++) {
    let x = ~~(rand() * 800),
      y = ~~(rand() * 106)
    svg +=
      '<circle fill="#e0fcff" opacity="' +
      rand().toFixed(2) +
      '" cx="' +
      x +
      '" cy="' +
      y +
      '" r="' +
      (0.25 + rand() * 0.72).toFixed(1) +
      '"/>'
  }
  for (const [x, y] of [
    [431, 36],
    [762, 21],
    [505, 65],
    [670, 32],
    [350, 70],
  ])
    svg +=
      '<path transform="translate(' +
      x +
      ' ' +
      y +
      ')" fill="#d0fffb" d="M-3 0 -0.6 -0.7 0 -4 .6 -.6 3 0 .6 .6 0 4 -.6 .6Z"/>'
  svg += '<circle cx="619" cy="67" r="31" fill="url(#moon)"/>'
  for (let i = 0; i < 15; i++) {
    let x = ~~(360 + rand() * 440),
      y = ~~(45 + rand() * 60)
    svg += '<path fill="#9bfff5" opacity=".13" d="M' + x + ' ' + y + 'l47 -3 23 1 42 1Z"/>'
  }
  function ridge(points, color, trees = 0) {
    let d = 'M0 160 ',
      pines = ''
    for (let i = 1; i < points.length; i++) {
      let [a, b] = points[i - 1],
        [c, f] = points[i]
      for (let x = a; x < c; x += 3) {
        let y = Math.round(b + ((x - a) / (c - a)) * (f - b) + rand() * 4 + Math.sin(x * 0.28) * 1.5)
        d += 'L' + x + ' ' + y
        if (trees && rand() > 0.23) {
          const h = trees * (0.24 + rand() * 0.8) * (x > 720 || x < 440 ? 1 : 0.5)
          pines +=
            '<path transform="translate(' +
            x +
            ' ' +
            (y + 4) +
            ') scale(' +
            (h / 20).toFixed(2) +
            ')" d="M0 -22 -2 -14 -1 -15 -3 -10 -2 -11 -4 -6 -2 -7 -5 0 H5 L2 -7 4 -6 2 -11 3 -10 1 -15 2 -14Z"/>'
        }
      }
    }
    svg += '<g fill="' + color + '"><path d="' + d + 'L801 160Z"/>' + pines + '</g>'
  }
  ridge(
    [
      [0, 120],
      [361, 84],
      [407, 79],
      [452, 98],
      [492, 87],
      [512, 93],
      [549, 71],
      [567, 80],
      [577, 77],
      [624, 106],
      [670, 85],
      [690, 90],
      [743, 52],
      [756, 65],
      [801, 44],
    ],
    '#398397',
  )
  ridge(
    [
      [0, 115],
      [340, 80],
      [401, 96],
      [420, 87],
      [458, 96],
      [480, 81],
      [498, 88],
      [539, 104],
      [563, 100],
      [605, 119],
      [668, 95],
      [698, 75],
      [716, 80],
      [776, 52],
      [801, 60],
    ],
    '#275b75',
  )
  ridge(
    [
      [0, 105],
      [390, 79],
      [438, 100],
      [461, 93],
      [526, 124],
      [550, 115],
      [595, 131],
      [665, 110],
      [675, 113],
      [745, 85],
      [801, 89],
    ],
    '#18445b',
    8,
  )
  ridge(
    [
      [0, 100],
      [341, 88],
      [381, 79],
      [463, 119],
      [499, 122],
      [542, 139],
      [592, 145],
      [684, 120],
      [707, 112],
      [731, 114],
      [801, 80],
    ],
    'url(#front)',
    18,
  )
  ridge(
    [
      [0, 146],
      [411, 124],
      [486, 143],
      [559, 158],
      [628, 160],
      [720, 138],
      [801, 115],
    ],
    '#0c1827',
    32,
  )
  return svg + '<path d="M0 0H800V160H0Z" fill="url(#fade)"/></svg>'
}
