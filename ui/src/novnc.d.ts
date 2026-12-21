declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: object)
    scaleViewport: boolean
    viewOnly: boolean
    sendCredentials(values: Record<string, string>): void
    focus(): void
    disconnect(): void
    sendCtrlAltDel(): void
  }
}
