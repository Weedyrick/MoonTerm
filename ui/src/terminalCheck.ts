import type { Terminal } from '@xterm/xterm'
import { X, CircleCheck, CircleAlert } from 'lucide'
import { btn, div, icon, span, confirmAction, readClipboard } from './common'
import { promptPrefix, type LinuxHints } from './suggestions'

// Explicit, echo-only check. Never send Enter, read shell history or paste into the shell.
// Stop if the user switches panes or types during the check.
export async function checkTerminal(
  term: Terminal,
  shell: HTMLElement,
  hints: LinuxHints,
  mode: string,
  ready: () => boolean,
  copySelected: () => Promise<void>,
) {
  shell.querySelector('.terminalCheck')?.remove()
  const result = (ok: boolean, text: string) => {
    if (!shell.isConnected) return
    const bar = div(
      'terminalCheck' + (ok ? '' : ' warning'),
      icon(ok ? CircleCheck : CircleAlert),
      span('grow', text),
    )
    bar.role = 'status'
    bar.ariaLabel = ok ? 'Terminal check passed' : 'Terminal check stopped'
    bar.append(
      btn('Dismiss check', X, () => {
        bar.remove()
        term.focus()
      }),
    )
    shell.append(bar)
  }
  const idle = () => ready() && promptPrefix(term) === ''
  if (!idle())
    return result(false, 'Move to an empty Linux shell prompt and clear any selection before checking.')
  if (
    !(await confirmAction(
      'Check terminal and clipboard?',
      'Use an empty Linux shell prompt. MoonTerm types ls, inserts a suggestion and copies a temporary marker to the Windows clipboard, replacing its contents. It removes the test line without pressing Enter. Leave the terminal idle until the check finishes.',
      'Run check',
    ))
  )
    return
  term.focus()
  if (!idle()) return result(false, 'The prompt changed. No test was started.')
  const marker = 'MoonTerm-check-' + crypto.randomUUID().slice(0, 8)
  const buffer = term.buffer.active
  const start = buffer.cursorX,
    row = buffer.baseY + buffer.cursorY
  const prompt = buffer.getLine(row)?.translateToString(false, 0, start)
  const example = 'ls -la',
    full = example + ' ' + marker
  if (!prompt || start + full.length >= term.cols)
    return result(false, 'Widen the terminal to fit one line of test text.')
  const stop = new AbortController()
  const interrupt = () => stop.abort()
  for (const event of ['keydown', 'pointerdown', 'paste', 'compositionstart', 'wheel'])
    window.addEventListener(event, interrupt, { capture: true, signal: stop.signal })
  window.addEventListener('blur', interrupt, { signal: stop.signal })
  const unchanged = () =>
    !stop.signal.aborted &&
    ready() &&
    shell.contains(document.activeElement) &&
    term.buffer.active === buffer &&
    buffer.baseY + buffer.cursorY === row &&
    buffer.getLine(row)?.translateToString(false, 0, start) === prompt
  const guard = () => {
    if (!unchanged())
      throw Error('The active prompt or input changed. Check the line before continuing.')
  }
  const waitFor = async (test: () => boolean, message: string) => {
    const until = performance.now() + 4000
    while (true) {
      guard()
      if (test()) return
      if (performance.now() > until) throw Error(message)
      await new Promise((resolve) => setTimeout(resolve, 35))
    }
  }
  let sent = ''
  let selected = false
  let failure = ''
  try {
    // Dismissing the inline confirmation gives the PTY its original height.
    // Let the resize observer and xterm finish reflow before arming suggestions.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    guard()
    if (!idle()) throw Error('The command line changed before the check could start.')
    sent = 'ls'
    term.input(sent, true)
    await waitFor(() => promptPrefix(term) === sent, 'The shell did not echo ls as expected.')
    if (mode === 'manual') hints.manual()
    await waitFor(
      () => hints.currentChoice === example,
      'No ls suggestion appeared. Check your prompt and terminal size.',
    )
    if (promptPrefix(term) !== sent) throw Error('The command line changed.')
    hints.insertChoice()
    sent = example
    await waitFor(() => promptPrefix(term) === sent, 'The shell did not echo the suggested option.')
    sent = full
    term.input(' ' + marker, true)
    await waitFor(() => promptPrefix(term) === full, 'The shell did not echo the clipboard marker.')
    term.select(start + example.length + 1, row, marker.length)
    if (term.getSelection() !== marker) throw Error('Could not select just the test marker.')
    selected = true
    await copySelected()
    guard()
    if ((await readClipboard()) !== marker)
      throw Error('Clipboard verification failed. The marker changed.')
  } catch (e) {
    failure = e instanceof Error ? e.message : 'Terminal check could not finish.'
  } finally {
    try {
      if (selected && unchanged() && term.getSelection() === marker) term.clearSelection()
      // Never delete an unknown line or send correction keys after an interruption.
      if (sent && unchanged() && promptPrefix(term) === sent) {
        hints.dismiss()
        term.input('\x7f'.repeat(sent.length), true)
        await waitFor(
          () => promptPrefix(term) === '',
          'Clear the remaining test text before continuing.',
        )
      } else if (sent && !failure) failure = 'The prompt changed. Check the line before continuing.'
    } catch {
      failure = 'The test line changed. Clear any remaining text before continuing.'
    }
    stop.abort()
  }
  result(!failure, failure || 'Passed · Shell echo, ls suggestions, insertion and clipboard verified.')
}
