import { div } from './common'

const fraction = [50, 50]
const edges: HTMLElement[] = []
let parent: HTMLElement
function value(n: number) {
  return Number.isFinite(n) ? Math.max(20, Math.min(80, Math.round(n))) : 50
}
export function proportions() {
  return [...fraction]
}
export function balance(next?: number[]) {
  fraction[0] = value(next?.[0] ?? 50)
  fraction[1] = value(next?.[1] ?? 50)
  refreshDividers()
}
export function refreshDividers() {
  if (!parent) return
  const split = parent.classList.contains('split')
  const grid = parent.classList.contains('tile')
  const horizontal = parent.classList.contains('columns')
  edges[0].hidden = !split || !(horizontal || grid)
  edges[1].hidden = !split || horizontal || parent.classList.contains('tile2')
  for (const [i, node] of edges.entries()) {
    const key = i ? 'y' : 'x'
    const n = fraction[i]
    node.setAttribute('aria-valuenow', String(n))
    parent.style.setProperty('--' + key + '-pos', n + '%')
    parent.style.setProperty('--' + key + '-a', n + 'fr')
    parent.style.setProperty('--' + key + '-b', 100 - n + 'fr')
  }
}
export function setupDividers(pages: HTMLElement) {
  parent = pages
  for (const axis of [0, 1]) {
    const node = div(axis ? 'paneDivide y' : 'paneDivide x')
    node.tabIndex = 0
    node.role = 'separator'
    node.title = 'Drag or use the arrow keys to resize. Double-click to balance.'
    node.ariaLabel = axis ? 'Resize rows' : 'Resize columns'
    node.setAttribute('aria-orientation', axis ? 'horizontal' : 'vertical')
    node.setAttribute('aria-valuemin', '20')
    node.setAttribute('aria-valuemax', '80')
    const update = (percent: number) => {
      fraction[axis] = value(percent)
      refreshDividers()
    }
    node.ondblclick = () => update(50)
    node.onpointerdown = (e) => {
      if (e.button !== 0) return
      node.setPointerCapture(e.pointerId)
      node.classList.add('moving')
      e.preventDefault()
    }
    node.onlostpointercapture = () => node.classList.remove('moving')
    node.onpointermove = (e) => {
      if (!node.hasPointerCapture(e.pointerId) || node.hidden) return
      const box = parent.getBoundingClientRect()
      update(100 * (axis ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width))
    }
    node.onkeydown = (e) => {
      if (e.key === 'Home' || e.key === 'Enter') update(50)
      else if (e.key === (axis ? 'ArrowDown' : 'ArrowRight'))
        update(fraction[axis] + (e.shiftKey ? 10 : 2))
      else if (e.key === (axis ? 'ArrowUp' : 'ArrowLeft')) update(fraction[axis] - (e.shiftKey ? 10 : 2))
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    node.hidden = true
    edges.push(node)
    parent.append(node)
  }
  refreshDividers()
}
