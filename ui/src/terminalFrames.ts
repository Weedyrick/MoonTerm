// A terminal read is not a frame boundary. In particular, ConPTY can append
// the *next* erase-display command to the tail of a complete ncurses frame.
// Work on binary strings from atob so that UTF-8 and control bytes stay intact.
const erase = '\x1b[2J'
const limit = 256 * 1024

export class TerminalFrames {
  private pending = ''
  private quiet?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>

  constructor(private write: (raw: string) => void) {}

  push(chunk: string) {
    const raw = this.pending + chunk
    // Scan only the new data and a possible split erase sequence.
    const start = Math.max(0, this.pending.length - erase.length + 1)
    let boundary = 0
    if (raw.indexOf(erase, start) >= 0) {
      boundary = raw.lastIndexOf(erase)
      // Keep consecutive clears together, including a clear split across reads.
      while (boundary >= erase.length && raw.startsWith(erase, boundary - erase.length))
        boundary -= erase.length
    } else if (!this.pending.startsWith(erase)) {
      boundary = raw.length
      for (let n = erase.length - 1; n > 0; n--) {
        if (raw.endsWith(erase.slice(0, n))) {
          boundary -= n
          break
        }
      }
    }

    if (boundary) {
      this.cancel()
      this.write(raw.slice(0, boundary))
    }
    this.pending = raw.slice(boundary)
    if (!this.pending) return
    if (this.pending.length >= limit) return this.flush()

    // A following erase completes the previous frame. Slower updates and
    // one-off clears must also finish, even without another byte or a visible tab.
    this.deadline ??= setTimeout(() => this.flush(), 90)
    clearTimeout(this.quiet)
    if (this.pending !== erase) this.quiet = setTimeout(() => this.flush(), 24)
  }

  flush() {
    const raw = this.pending
    this.cancel()
    if (raw) this.write(raw)
  }

  cancel() {
    clearTimeout(this.deadline)
    clearTimeout(this.quiet)
    this.deadline = this.quiet = undefined
    this.pending = ''
  }
}
