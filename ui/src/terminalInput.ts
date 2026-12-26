export function needsPasteReview(text: string) {
  return /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(text)
}

// xterm emits onData synchronously for both keystrokes and clipboard pastes.
export class TerminalInput {
  private pasting = false

  constructor(
    private send: (text: string) => void,
    private broadcast?: (text: string) => void,
  ) {}

  data(text: string) {
    this.send(text)
    if (!this.pasting) this.broadcast?.(text)
  }

  paste(term: { paste(text: string): void }, text: string) {
    this.pasting = true
    try {
      term.paste(text)
    } finally {
      this.pasting = false
    }
  }
}
