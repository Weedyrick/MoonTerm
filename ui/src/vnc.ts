import RFB from '@novnc/novnc'
import { btn, call, div, span } from './common'

// noVNC accepts an already connected binary channel. Keep the socket in Rust
// so no WebSocket proxy or listening port is needed on the user's computer.
export class VncView {
  private screen = div('vncScreen')
  private status = span('vncStatus', 'Connecting…')
  private rfb: RFB
  private done = false
  private prompt?: HTMLFormElement
  private writes = Promise.resolve()
  private channel = {
    binaryType: 'arraybuffer',
    protocol: '',
    readyState: 'open',
    onerror: () => {},
    onopen: () => {},
    onclose: (_event: object) => {},
    onmessage: (_event: { data: ArrayBufferLike }) => {},
    close: () => {
      if (this.channel.readyState === 'closed') return
      this.channel.readyState = 'closed'
      queueMicrotask(() => this.channel.onclose({ code: 1000, reason: '' }))
    },
    send: (data: Uint8Array) => {
      if (this.done) return
      // noVNC reuses the outgoing buffer as soon as send returns.
      let raw = ''
      for (let i = 0; i < data.length; i += 8192) raw += String.fromCharCode(...data.subarray(i, i + 8192))
      const bytes = btoa(raw)
      this.sent(data.length)
      this.writes = this.writes
        .then(async () => {
          if (!this.done) await call('vncInput', { session: this.id, bytes })
        })
        .catch(() => this.fail('VNC connection lost.'))
    },
  }
  constructor(
    private id: string,
    private shell: HTMLElement,
    bar: HTMLElement,
    private sent: (size: number) => void,
    private end: (reason: string) => void,
  ) {
    shell.append(this.screen)
    const rfb = (this.rfb = new RFB(this.screen, this.channel))
    rfb.scaleViewport = true
    const fit = btn(
      'Toggle desktop scaling',
      null,
      () => {
        rfb.scaleViewport = !rfb.scaleViewport
        fit.setAttribute('aria-pressed', String(rfb.scaleViewport))
        this.focus()
      },
      'small',
      'Fit',
    )
    const view = btn(
      'Disable remote input',
      null,
      () => {
        rfb.viewOnly = !rfb.viewOnly
        view.setAttribute('aria-pressed', String(rfb.viewOnly))
        cad.disabled = rfb.viewOnly
        this.focus()
      },
      'small',
      'View only',
    )
    const cad = btn(
      'Send Ctrl+Alt+Del',
      null,
      () => {
        if (!rfb.viewOnly) rfb.sendCtrlAltDel()
        this.focus()
      },
      'small',
      'Ctrl+Alt+Del',
    )
    fit.setAttribute('aria-pressed', 'true')
    view.setAttribute('aria-pressed', 'false')
    fit.disabled = cad.disabled = view.disabled = true
    bar.classList.add('vncBar')
    bar.append(this.status, fit, view, cad)
    rfb.addEventListener('connect', () => {
      this.status.textContent = 'Connected'
      fit.disabled = cad.disabled = view.disabled = false
      if (shell.closest('.page.focused')) this.focus()
    })
    rfb.addEventListener('credentialsrequired', (e) => this.signIn((e as CustomEvent).detail.types))
    rfb.addEventListener('serververification', () => this.fail('VNC server verification is unsupported.'))
    rfb.addEventListener('securityfailure', () =>
      this.fail('VNC sign-in was refused. Check the credentials and server security mode.'),
    )
    rfb.addEventListener('disconnect', () =>
      this.fail('VNC disconnected. Check the port and VNC security mode.'),
    )
  }
  private signIn(types: string[]) {
    if (this.done) return
    this.prompt?.remove()
    this.status.textContent = 'Sign in'
    const form = (this.prompt = document.createElement('form'))
    form.className = 'vncCredentials'
    const fields = div('vncFields', span('', 'VNC sign-in'))
    for (const name of types) {
      const input = document.createElement('input')
      input.name = name
      input.placeholder = name === 'username' ? 'Username' : name === 'password' ? 'Password' : 'Target'
      input.type = name === 'password' ? 'password' : 'text'
      input.autocomplete = 'off'
      input.required = true
      fields.append(input)
    }
    const submit = document.createElement('button')
    submit.className = 'primary'
    submit.textContent = 'Sign in'
    fields.append(
      submit,
      btn('Cancel VNC sign-in', null, () => this.fail('VNC sign-in canceled.'), 'secondary', 'Cancel'),
    )
    form.append(fields)
    form.onsubmit = (e) => {
      e.preventDefault()
      const values = Object.fromEntries(new FormData(form)) as Record<string, string>
      form.reset()
      form.remove()
      this.prompt = undefined
      this.status.textContent = 'Connecting…'
      this.rfb.sendCredentials(values)
    }
    this.shell.append(form)
    if (form.closest('.page.focused')) this.focus()
  }
  focus() {
    if (this.done) return
    if (this.prompt) this.prompt.querySelector('input')?.focus()
    else this.rfb.focus()
  }
  receive(data: Uint8Array) {
    if (this.done) return
    try {
      this.channel.onmessage({ data: data.buffer })
    } catch {
      this.fail('Invalid or unsupported VNC response.')
    }
  }
  private fail(reason: string) {
    if (!this.done) this.end(reason)
  }
  dispose() {
    if (this.done) return
    this.done = true
    this.status.textContent = 'Offline'
    this.status.parentElement?.querySelectorAll('button').forEach((b) => (b.disabled = true))
    this.prompt?.reset()
    this.prompt?.remove()
    this.rfb.disconnect()
    this.screen.remove()
  }
}
