import { TerminalFrames } from './terminalFrames'
import { VncView } from './vnc'
import { checkTerminal } from './terminalCheck'
import { LinuxHints } from './suggestions'
import { Lightbulb, ListChecks } from 'lucide'
import { blockView } from './workspace'
import { WebglAddon } from '@xterm/addon-webgl'
import { LigaturesAddon } from '@xterm/addon-ligatures'
import {
  Layers,
  HardDrive,
  Keyboard,
  KeyboardOff,
  ZoomIn,
  ZoomOut,
  Ellipsis,
  ArrowDownToLine as End,
} from 'lucide'
import { resolveTheme, terminalPalette } from './themes'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { EditorView, basicSetup } from 'codemirror'
import { EditorState, Compartment, type Text } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { StreamLanguage, indentUnit } from '@codemirror/language'
import { fontStack } from './preferences'
import { Info, WifiOff, RotateCw } from 'lucide'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { markdown } from '@codemirror/lang-markdown'
import { sql } from '@codemirror/lang-sql'
import { openSearchPanel } from '@codemirror/search'
import {
  Terminal as Prompt,
  FileText,
  X,
  Copy,
  ClipboardPaste,
  Search,
  Eraser,
  ArrowUp,
  ArrowDown,
  Power,
  Pencil,
  Save,
  ArrowDownToLine,
  WrapText,
  Eye,
  FolderOpen,
  RefreshCw,
  TriangleAlert,
} from 'lucide'
import {
  div,
  span,
  field,
  icon,
  call,
  post,
  el,
  readClipboard,
  writeClipboard,
  btn,
  toast,
  confirmAction,
  run,
  size,
  basename,
  fail,
  type Prefs,
  menu,
  item,
} from './common'
import { Files, transfer } from './files'

function language(path: string) {
  switch (path.split('.').pop()?.toLowerCase()) {
    case 'js':
    case 'ts':
    case 'jsx':
    case 'tsx':
    case 'mjs':
      return javascript({ typescript: true, jsx: true })
    case 'json':
      return json()
    case 'py':
      return python()
    case 'yml':
    case 'yaml':
      return yaml()
    case 'html':
    case 'htm':
      return html()
    case 'xml':
    case 'svg':
      return xml()
    case 'css':
      return css()
    case 'sql':
      return sql()
    case 'md':
    case 'markdown':
      return markdown()
    case 'sh':
    case 'bash':
    case 'bashrc':
    case 'zsh':
    case 'profile':
      return StreamLanguage.define(shell)
    case 'env':
    case 'properties':
    case 'service':
    case 'ini':
    case 'conf':
    case 'cfg':
      return StreamLanguage.define(properties)
    default:
      return []
  }
}
type Preview = {
  type: 'text' | 'image' | 'binary'
  content: string
  rev: string
  bom: boolean
  eol: string
  size: number
  mode: string
}
class DocumentTab {
  readonly node = div('document')
  readonly tab = div('docTab')
  private tools = div('docTools')
  private body = div('docBody')
  private status = span('muted')
  private editor?: EditorView
  private access = new Compartment()
  private wrap = new Compartment()
  private layout = new Compartment()
  private syntax = new Compartment()
  private tabSettings(p: Prefs) {
    return [
      EditorState.tabSize.of(p.tabWidth),
      indentUnit.of(p.indent === 'tabs' ? '\t' : ' '.repeat(p.tabWidth)),
    ]
  }
  apply(p: Prefs) {
    this.editor?.dispatch({ effects: this.layout.reconfigure(this.tabSettings(p)) })
    this.editor?.requestMeasure()
  }
  theme(light: boolean) {
    this.editor?.dispatch({ effects: this.syntax.reconfigure(light ? [] : oneDark) })
  }
  private wrapped = false
  private readOnly = true
  private saving = false
  private savedDoc?: Text
  private saveButton?: HTMLButtonElement
  private pending?: 'save' | 'discard'
  private marker = span('changed', '')
  dirty = false
  constructor(
    public path: string,
    private file: Preview,
    private remote: Remote,
    edit: boolean,
  ) {
    const label = btn(path, FileText, () => remote.select(this), 'tabLabel', basename(path))
    const close = btn('Close file', X, () => remote.closeDoc(this))
    close.ariaLabel = 'Close ' + basename(path)
    this.tab.append(label, this.marker, close)
    this.node.append(this.tools, this.body)
    if (file.type === 'image') {
      const img = el('img')
      img.alt = basename(path)
      img.src = file.content
      img.onerror = () => toast('The image could not be displayed.', true)
      this.body.classList.add('image')
      this.body.append(img)
    } else {
      this.wrapped = remote.config.editorWrap
      this.editor = new EditorView({
        parent: this.body,
        doc: file.content,
        extensions: [
          basicSetup,
          this.syntax.of(remote.editorLight ? [] : oneDark),
          this.layout.of(this.tabSettings(remote.config)),
          file.type === 'text' ? language(path) : [],
          this.access.of(this.readMode()),
          this.wrap.of(this.wrapped ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({ spellcheck: 'false', 'aria-label': path }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) this.updateDirty(update.state.doc)
            if (update.docChanged || update.selectionSet) this.position()
          }),
        ],
      })
      this.savedDoc = this.editor.state.doc
    }
    this.draw()
    if (edit) this.startEdit()
  }
  private updateDirty(doc: Text) {
    this.dirty = !this.savedDoc?.eq(doc)
    this.marker.textContent = this.dirty ? '●' : ''
    this.marker.title = this.dirty ? 'Unsaved changes' : ''
    if (this.saveButton)
      this.saveButton.disabled = !this.dirty || !!this.pending || !this.remote.files
  }
  private readMode() {
    return [EditorState.readOnly.of(this.readOnly), EditorView.editable.of(!this.readOnly)]
  }
  private position() {
    if (!this.editor) return
    const state = this.editor.state,
      at = state.selection.main.head,
      line = state.doc.lineAt(at)
    this.status.textContent = 'Ln ' + line.number + ', Col ' + (at - line.from + 1)
  }
  startEdit() {
    if (this.file.type !== 'text') {
      toast('Binary files and images open in the viewer.')
      return
    }
    if (this.file.eol === 'mixed') {
      toast('Mixed or legacy line endings. Opened read-only to preserve them.')
      return
    }
    if (this.file.mode[0] !== '0') {
      toast('Special permission bits detected. Opened read-only.')
      return
    }
    this.readOnly = false
    this.editor?.dispatch({ effects: this.access.reconfigure(this.readMode()) })
    this.draw()
    this.focus()
  }
  refreshActions() {
    this.draw()
  }
  private draw() {
    const meta =
      this.file.type === 'text'
        ? 'UTF-8' + (this.file.bom ? ' BOM' : '') + '  ·  ' + this.file.eol
        : this.file.type === 'binary'
          ? 'Hex  ·  First 4 KiB'
          : 'Image'
    this.tools.replaceChildren(
      span('tag', icon(this.readOnly ? Eye : Pencil, 14), this.readOnly ? 'Viewer' : 'Editor'),
      span('muted docMeta', meta + '  ·  ' + size(this.file.size)),
      this.status,
      span('spacer'),
    )
    if (this.editor) {
      this.position()
      this.tools.append(btn('Find (Ctrl+F)', Search, () => openSearchPanel(this.editor!)))
      const wrap = btn('Toggle line wrapping', WrapText, () => {
        this.wrapped = !this.wrapped
        this.editor!.dispatch({
          effects: this.wrap.reconfigure(this.wrapped ? EditorView.lineWrapping : []),
        })
        wrap.classList.toggle('active', this.wrapped)
        wrap.ariaPressed = String(this.wrapped)
      })
      wrap.classList.toggle('active', this.wrapped)
      wrap.ariaPressed = String(this.wrapped)
      this.tools.append(wrap)
    }
    const download = btn('Download server copy', ArrowDownToLine, () =>
      this.remote.files?.download(this.path),
    )
    download.disabled = !this.remote.files
    this.tools.append(download)
    if (this.file.type === 'text') {
      const action = this.readOnly
        ? btn('Edit file', Pencil, () => this.startEdit(), 'secondary small', 'Edit')
        : btn(
            'Save (Ctrl+S)',
            Save,
            () => this.save(),
            'primary small',
            this.saving ? 'Saving…' : 'Save',
          )
      if (!this.readOnly) this.saveButton = action
      action.disabled = !!this.pending || !this.remote.files || (!this.readOnly && !this.dirty)
      this.tools.append(action)
    }
  }
  async canClose() {
    if (this.pending) {
      toast(this.saving ? 'Wait for the file to finish saving.' : 'Resolve the open file confirmation first.')
      return false
    }
    if (!this.dirty) return true
    const before = this.editor?.state.doc
    this.pending = 'discard'
    this.draw()
    try {
      if (!(await confirmAction('Discard unsaved changes?', this.path, 'Discard', true))) return false
      if (before !== this.editor?.state.doc) {
        toast('The file changed while the prompt was open. Review your edits before closing.')
        return false
      }
      return true
    } finally {
      this.pending = undefined
      if (!this.remote.disposed) this.draw()
    }
  }
  async save() {
    if (!this.editor || this.readOnly || this.pending) return
    if (!this.dirty) {
      toast('No changes to save')
      return
    }
    if (!this.remote.connected)
      throw new Error('Disconnected. Copy your edits before closing this file.')
    const channel = this.remote.files
    if (!channel) throw new Error('Reconnect SFTP before saving. Your edits are still open.')
    const doc = this.editor.state.doc
    this.pending = 'save'
    this.draw()
    try {
      if (!(await confirmAction(
        'Save remote changes?',
        this.path +
          '\n\nMoonTerm will replace the file after checking for conflicts. Replacement can change ACLs, extended attributes and hard links. Saving a service or access configuration can interrupt access.',
        'Save changes',
      ))) return
      if (this.remote.disposed || this.remote.docs.get(this.path) !== this) return
      if (channel !== this.remote.files || !this.remote.connected)
        throw new Error('The file connection changed. Review your edits and save again.')
      if (!this.editor.state.doc.eq(doc))
        throw new Error('The file changed while the prompt was open. Review your edits and save again.')
      const content = doc.sliceString(0, doc.length, this.file.eol === 'CRLF' ? '\r\n' : '\n')
      this.saving = true
      this.draw()
      this.file.rev = await call<string>('write', {
        session: this.remote.id,
        path: this.path,
        content,
        bom: this.file.bom,
        rev: this.file.rev,
      })
      if (this.remote.disposed) return
      this.file.size = new TextEncoder().encode(content).length + (this.file.bom ? 3 : 0)
      this.savedDoc = doc
      this.updateDirty(this.editor.state.doc)
      toast('Saved ' + basename(this.path) + (this.dirty ? ' · Newer edits are still unsaved' : ''))
      if (channel === this.remote.files) run(() => channel.load())
    } finally {
      this.saving = false
      this.pending = undefined
      if (!this.remote.disposed) this.draw()
    }
  }
  focus() {
    this.editor?.requestMeasure()
    if (!this.readOnly) this.editor?.focus()
  }
  destroy() {
    this.editor?.destroy()
    this.node.remove()
    this.tab.remove()
  }
}

import { Activity as Pulse, Cable } from 'lucide'
import { Activity, bytes } from './activity'
import { kind, fileMode } from './connections'

import { needsPasteReview, TerminalInput } from './terminalInput'

export class Remote {
  readonly node = div('remote')
  files?: Files
  readonly filePane = div('filePane', div('empty', 'Connecting to SFTP…'))
  readonly docs = new Map<string, DocumentTab>()
  current?: DocumentTab
  connected = true
  disposed = false
  readonly term: Terminal
  private fit = new FitAddon()
  private search = new SearchAddon()
  private hints?: LinuxHints
  private checkingTerminal = false
  private searchBox = field('text', 'Find in terminal')
  private searchBar = div('find')
  private viewport = div('viewport')
  private copyTimer?: number
  private selectionChange = 0
  private selecting = false
  private shell = div('shell')
  private tab = btn('Terminal', Prompt, () => this.select(), 'tabLabel terminalTab', 'Terminal')
  private bar = div('docBar', this.tab)
  private observer: ResizeObserver
  private blocks: ReturnType<typeof blockView>
  private blockButton = btn('Command blocks', Layers, () => this.showBlocks(), 'tabLabel', 'Blocks')
  private pcButton = btn('Dual-pane files', HardDrive, () => this.showLocal(), 'tabLabel', 'Files')
  private extra?: HTMLElement
  private gl?: WebglAddon
  private ligatures?: LigaturesAddon
  private prefs: Prefs
  get config() {
    return this.prefs
  }
  get editorLight() {
    return resolveTheme(this.meter.profile.options?.palette || this.prefs.theme).light
  }
  private loss = div('channelNotice')
  private frames = new TerminalFrames(raw => {
    this.term.write(Uint8Array.from(raw, c => c.charCodeAt(0)))
  })
  private desktop?: VncView
  private restoreView?: ReturnType<Files['viewState']>
  private repairBusy = false
  private opening = new Map<string, Files>()
  private terminalTools = div('terminalTools')
  private paused = false
  private input: TerminalInput
  private zoomBy = 0
  private pauseButton = btn('Pause terminal input', Keyboard, () => this.pauseInput())
  private pauseBar = div(
    'pauseBar',
    icon(KeyboardOff, 15),
    span('grow', 'Terminal input paused'),
    btn('Resume typing', Keyboard, () => this.pauseInput(), 'small', 'Resume typing'),
  )
  constructor(
    public id: string,
    prefs: Prefs,
    host: string,
    private revealFiles: () => void,
    private changed: () => void,
    close: () => unknown,
    private reconnect: () => unknown,
    private meter: Activity,
    monitor: () => unknown,
    baud: () => unknown,
    details: () => unknown,
    private repair: () => Promise<void>,
    ring: () => void,
    private showLogin?: () => unknown,
    private typeSavedPassword?: () => unknown,
    broadcast?: (text: string) => void,
  ) {
    this.prefs = prefs
    this.blocks = blockView(id, host)
    this.blocks.node.hidden = true
    this.pcButton.disabled = true
    const t = kind(meter.profile)
    this.tab.hidden = t === 'sftp' || t === 'vnc'
    this.pcButton.hidden = !fileMode(t)
    this.blockButton.hidden = t !== 'ssh' && t !== 'terminal'
    this.bar.append(
      this.blockButton,
      this.pcButton,
      btn('View live traffic', Pulse, monitor, 'tabLabel monitorButton', 'Monitor'),
    )
    if (t === 'serial') this.bar.append(btn('Change serial speed', Cable, baud, 'tabLabel', 'Baud'))
    this.term = new Terminal({
      fontFamily: fontStack(prefs),
      fontSize: prefs.fontSize,
      scrollback: prefs.scrollback,
      lineHeight: prefs.lineHeight / 100,
      cursorBlink: prefs.blink,
      cursorStyle: prefs.cursor,
      allowTransparency: false,
      linkHandler: { activate: () => {} },
      rightClickSelectsWord: false,
      theme: terminalPalette(resolveTheme(meter.profile.options?.palette || prefs.theme)),
    })
    this.term.onBell(() => {
      if (this.prefs.bell === 'flash') ring()
    })
    this.term.loadAddon(this.fit)
    this.term.loadAddon(this.search)
    if (t === 'ssh' || t === 'terminal') {
      this.hints = new LinuxHints(
        this.term,
        this.shell,
        prefs.linuxSuggestions,
        () =>
          this.connected && !this.paused && this.viewingTerminal && !!this.node.closest('.page.focused'),
      )
    }
    this.input = new TerminalInput(text => this.sendTyped(text), broadcast)
    this.term.onData((text) => {
      if (!this.connected || this.paused || t === 'sftp' || t === 'vnc') return
      this.input.data(text)
    })
    this.term.onResize(({ cols, rows }) => {
      if (this.connected && t !== 'sftp') post('resize', { session: id, cols, rows })
      changed()
    })
    this.term.onSelectionChange(() => {
      this.selectionChange++
      this.queueAutoCopy()
    })
    this.viewport.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        this.selecting = true
        clearTimeout(this.copyTimer)
      }
    })
    window.addEventListener('pointerup', this.releaseSelection, true)
    window.addEventListener('pointercancel', this.releaseSelection, true)
    this.viewport.addEventListener(
      'copy',
      (event) => {
        if (!this.term.hasSelection()) return
        event.preventDefault()
        event.stopImmediatePropagation()
        run(() => this.copySelection())
      },
      true,
    )
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || e.isComposing) return true
      if (this.hints?.key(e)) {
        e.preventDefault()
        e.stopPropagation()
        return false
      }
      const k = e.key.toLowerCase()
      if (
        !e.altKey &&
        !e.metaKey &&
        e.ctrlKey &&
        ((k === 'c' && (e.shiftKey || this.term.hasSelection())) ||
          (k === 'insert' && !e.shiftKey) ||
          (k === 'a' && e.shiftKey))
      ) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) {
          if (k === 'a') this.selectOutput()
          else run(() => this.copySelection())
        }
        return false
      }
      if (
        !e.altKey &&
        !e.metaKey &&
        ((e.ctrlKey && (k === 'v' || (e.shiftKey && k === 'f'))) ||
          (e.shiftKey && !e.ctrlKey && k === 'insert'))
      ) {
        e.preventDefault()
        if (!e.repeat) {
          if (k === 'f') this.find()
          else run(() => this.paste())
        }
        return false
      }
      return !(e.ctrlKey && e.shiftKey && ['n', 'w', 'b'].includes(k))
    })
    this.viewport.addEventListener(
      'paste',
      (e) => {
        e.stopImmediatePropagation()
        e.preventDefault()
        const text = e.clipboardData?.getData('text/plain')
        if (text) run(() => this.paste(text))
      },
      true,
    )
    this.viewport.oncontextmenu = (e) => {
      e.preventDefault()
      if (this.prefs.rightClick === 'menu') {
        const paste = item('Paste', ClipboardPaste, () => this.paste())
        paste.disabled = !this.connected || this.paused
        const selection = item('Copy selection', Copy, () => this.copySelection())
        selection.disabled = !this.term.hasSelection()
        menu(
          e,
          selection,
          item('Select all output', WrapText, () => this.selectOutput()),
          paste,
          item('Find', Search, () => this.find()),
          item('Copy visible terminal', Copy, () => this.copyScreen()),
          item('Connection details', Info, details),
        )
      } else if (this.term.hasSelection() || this.prefs.rightClick === 'copy')
        run(() => this.copySelection())
      else run(() => this.paste())
    }
    this.searchBar.hidden = true
    this.searchBox.onkeydown = (e) => {
      if (e.key === 'Enter') this.match(e.shiftKey)
      if (e.key === 'Escape') this.hideSearch()
    }
    this.searchBar.append(
      this.searchBox,
      btn('Previous', ArrowUp, () => this.match(true)),
      btn('Next', ArrowDown, () => this.match()),
      btn('Close search', X, () => this.hideSearch()),
    )
    this.loss.hidden = true
    this.pauseBar.hidden = true
    this.shell.append(this.viewport, this.searchBar, this.pauseBar)
    const extras = btn('Terminal actions', Ellipsis, () =>
      menu(
        extras,
        item(
          this.paused ? 'Resume typing' : 'Pause terminal input',
          this.paused ? Keyboard : KeyboardOff,
          () => this.pauseInput(),
        ),
        ...(this.hints && this.connected && this.prefs.linuxSuggestions !== 'off'
          ? [
              item('Check terminal', ListChecks, async () => {
                if (this.checkingTerminal || !this.hints) return
                this.checkingTerminal = true
                try {
                  this.select()
                  await checkTerminal(
                    this.term,
                    this.shell,
                    this.hints,
                    this.prefs.linuxSuggestions,
                    () =>
                      !this.disposed &&
                      this.connected &&
                      !this.paused &&
                      this.viewingTerminal &&
                      !!this.node.closest('.page.focused'),
                    () => this.copySelection(false, true),
                  )
                } finally {
                  this.checkingTerminal = false
                }
              }),
              item('Linux command suggestions', Lightbulb, () => {
                this.select()
                this.hints?.manual()
              }),
              ...(this.files
                ? [
                    item(
                      this.hints.loaded ? 'Clear server command names' : 'Load server command names',
                      ListChecks,
                      async () => {
                        if (!this.hints) return
                        if (this.hints.loaded) {
                          this.hints.forgetNames()
                          toast('Server command names cleared')
                          return
                        }
                        if (
                          await confirmAction(
                            'Include server command names?',
                            'Read names in bin and sbin under /, /usr and /usr/local through this SFTP session. Names stay in this tab until you clear them or disconnect. No commands will run.',
                            'Load names',
                          )
                        ) {
                          if (this.connected && this.files) await this.hints.loadNames(this.id)
                        }
                      },
                    ),
                  ]
                : []),
            ]
          : []),
        item('Zoom in', ZoomIn, () => this.zoom(1)),
        item('Zoom out', ZoomOut, () => this.zoom(-1)),
        item('Reset zoom', Search, () => this.zoom(0)),
        item('Select all output', WrapText, () => this.selectOutput()),
        item('Copy visible terminal', Copy, () => this.copyScreen()),
        item('Scroll to latest output', End, () => this.term.scrollToBottom()),
        item('Clear scrollback', Eraser, () => this.term.clear()),
        ...(this.typeSavedPassword && this.connected
          ? [item('Type saved password (for sudo or login prompts)', Layers, () => this.typeSavedPassword?.())]
          : []),
        item('Server tools: failed services', ListChecks, () =>
          this.serverTool('systemctl --failed --no-pager 2>&1 | head -40'),
        ),
        item('Server tools: recent logs', ListChecks, () =>
          this.serverTool('journalctl -n 80 --no-pager 2>&1'),
        ),
        item('Server tools: top processes', ListChecks, () =>
          this.serverTool('ps aux --sort=-%cpu | head -15'),
        ),
        item('Server tools: listening ports', ListChecks, () =>
          this.serverTool('ss -tulpn 2>/dev/null | head -30'),
        ),
        item('Server tools: Docker containers', ListChecks, () =>
          this.serverTool("docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Image}}' 2>&1 | head -30"),
        ),
      ),
    )
    extras.hidden = t === 'sftp' || t === 'vnc'
    this.terminalTools.append(
      btn('Find in terminal (Ctrl+Shift+F)', Search, () => this.find()),
      btn('Copy selection or visible terminal', Copy, () =>
        this.term.hasSelection() ? this.copySelection() : this.copyScreen(),
      ),
      btn('Paste (Ctrl+V)', ClipboardPaste, () => this.paste()),
      this.pauseButton,
    )
    this.node.append(
      div(
        'remoteBar',
        this.bar,
        this.terminalTools,
        extras,
        btn('Connection details', Info, details, 'icon detailsButton'),
        btn('Close session', Power, close, 'icon power'),
      ),
      this.loss,
      this.shell,
      this.blocks.node,
    )
    if (t === 'vnc') this.terminalTools.remove()
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(this.viewport)
    this.tab.classList.add('selected')
  }
  mount() {
    if (kind(this.meter.profile) === 'vnc') {
      this.shell.replaceChildren()
      this.bar.replaceChildren()
      this.desktop = new VncView(this.id, this.shell, this.bar,
        n => this.meter.terminal.tx += n,
        reason => { post('disconnect', {session: this.id}); this.end(reason) })
      return
    }
    this.term.open(this.viewport)
    this.updateTheme()
    this.renderer()
    this.resize()
    if (this.node.closest('.focused') && kind(this.meter.profile) !== 'sftp') this.term.focus()
    document.fonts.load(this.prefs.fontSize + 'px "JetBrains Mono"').then(() => this.resize())
  }
  private detachFiles() {
    this.meter.canWatch = false
    this.pcButton.disabled = true
    const files = this.files
    if (!files) return
    this.restoreView = files.viewState()
    this.files = undefined
    this.docs.forEach((doc) => doc.refreshActions())
    if (this.extra === files.pc) this.select()
    files.dispose()
    files.pc.remove()
  }
  loseFiles(reason: string) {
    if (this.disposed || !this.connected) return
    this.detachFiles()
    this.meter.stop()
    this.loss.hidden = false
    this.loss.replaceChildren(
      icon(WifiOff, 15),
      span('truncate grow', this.tab.hidden ? 'SFTP unavailable' : 'SFTP unavailable · SSH terminal still open'),
      btn('Retry SFTP', RotateCw, () => this.recover(), 'secondary small', 'Retry SFTP'),
    )
    this.filePane.replaceChildren(
      div(
        'empty',
        icon(TriangleAlert, 25),
        el('b', '', 'File channel unavailable'),
        span('muted', reason),
        btn('Reconnect file channel', RotateCw, () => this.recover(), 'secondary small', 'Retry SFTP'),
      ),
    )
    this.changed()
  }
  async recover() {
    if (this.repairBusy || !this.connected || this.files || this.disposed) return
    this.repairBusy = true
    for (const b of [
      ...this.loss.querySelectorAll('button'),
      ...this.filePane.querySelectorAll('button'),
    ]) {
      b.disabled = true
      b.textContent = 'Connecting…'
    }
    try {
      await this.repair()
    } catch (e) {
      this.loseFiles(e instanceof Error ? e.message : String(e))
    } finally {
      this.repairBusy = false
    }
  }
  setFiles(home?: string, error?: string) {
    if (this.disposed || !this.connected || this.files) return
    if (!home) {
      this.loseFiles(error || 'The server refused the connection.')
      return
    }
    this.loss.hidden = true
    this.meter.canWatch = true
    this.files = new Files(
      this.id,
      home,
      this.prefs.hidden,
      (p, edit) => this.open(p, edit),
      (p) => [...this.docs.keys()].some((k) => k === p || k.startsWith(p + '/')),
      () => this.showLocal(),
    )
    this.files.pc.hidden = true
    this.node.append(this.files.pc)
    this.pcButton.disabled = false
    this.docs.forEach((doc) => doc.refreshActions())
    this.filePane.replaceChildren(this.files.node)
    const files = this.files
    const restore = this.restoreView
    const start = restore?.folder || this.meter.profile.options?.directory || home
    this.restoreView = undefined
    run(async () => {
      try {
        await files.load(start, restore)
      } catch (e) {
        if (this.files !== files || !this.connected) return
        if (start === home) throw e
        await files.load(home)
        if (this.files !== files || !this.connected) return
        toast('The requested SFTP folder was unavailable. Opened the server home folder.')
      }
    })
    if (this.tab.hidden && !this.current) this.select(undefined, this.files.pc)
  }
  private renderer() {
    if (this.gl) {
      this.gl.dispose()
      this.gl = undefined
    }
    if (this.ligatures) {
      this.ligatures.dispose()
      this.ligatures = undefined
    }
    if (this.prefs.ligatures) {
      try {
        this.ligatures = new LigaturesAddon()
        this.term.loadAddon(this.ligatures)
      } catch {
        this.ligatures = undefined
      }
    }
    if (!this.prefs.gpu) return
    try {
      const gl = new WebglAddon()
      this.term.loadAddon(gl)
      this.gl = gl
      gl.onContextLoss(() => {
        gl.dispose()
        this.gl = undefined
      })
    } catch {
      this.gl = undefined
    }
  }
  updateTheme(id = this.prefs.theme) {
    const colors = resolveTheme(this.meter.profile.options?.palette || id)
    for (const doc of this.docs.values()) doc.theme(colors.light)
    this.term.options.theme = terminalPalette(colors)
    this.term.options.minimumContrastRatio = colors.id === 'contrast' ? 7 : 4.5
    this.viewport.style.backgroundColor = colors.bg
    this.shell.style.backgroundColor = colors.bg
  }
  sendTyped(text: string) {
    const t = kind(this.meter.profile)
    if (!this.connected || this.paused || t === 'sftp' || t === 'vnc') return
    this.hints?.input(
      text === '\x7f' || text === '\b'
        ? -1
        : /^[A-Za-z0-9_.+,=% -]{1,90}$/.test(text)
          ? text.length
          : undefined,
    )
    if (['serial', 'telnet', 'tcp'].includes(t)) {
      const o = this.meter.profile.options!
      if (o.backspace === 'bs') text = text.replaceAll('\x7f', '\b')
      if (o.localEcho) {
        this.frames.flush()
        this.term.write(text.replaceAll('\r', '\r\n'))
      }
      if (o.lineEnd !== 'cr') text = text.replaceAll('\r', o.lineEnd === 'lf' ? '\n' : '\r\n')
    }
    this.meter.terminal.tx += bytes(text)
    post('input', { session: this.id, text })
  }
  get canType() {
    return !this.desktop && !this.paused
  }
  get viewingTerminal() {
    return !this.desktop && !this.tab.hidden && !this.shell.hidden
  }
  pauseInput() {
    if (this.tab.hidden || !this.connected) return
    this.hints?.dismiss()
    this.paused = !this.paused
    this.pauseButton.title = this.pauseButton.ariaLabel = this.paused
      ? 'Resume typing'
      : 'Pause terminal input'
    this.pauseButton.replaceChildren(icon(this.paused ? KeyboardOff : Keyboard))
    this.pauseBar.hidden = !this.paused
    this.term.options.disableStdin = this.paused
    if (!this.viewingTerminal) this.select()
    else this.changed()
    this.term.focus()
  }
  zoom(delta: number) {
    this.zoomBy = delta
      ? Math.min(42, Math.max(8, this.prefs.fontSize + this.zoomBy + delta)) - this.prefs.fontSize
      : 0
    this.term.options.fontSize = this.prefs.fontSize + this.zoomBy
    this.resize()
    this.term.focus()
  }
  private releaseSelection = () => {
    if (!this.selecting) return
    this.selecting = false
    this.queueAutoCopy()
  }
  private queueAutoCopy() {
    clearTimeout(this.copyTimer)
    if (!this.prefs.copy || this.selecting || !this.term.hasSelection()) return
    this.copyTimer = window.setTimeout(() => {
      if (this.disposed || !this.prefs.copy || !this.term.hasSelection()) return
      run(() => this.copySelection(true))
    }, 90)
  }
  private selectOutput() {
    this.term.selectAll()
    this.term.focus()
  }
  async copyScreen() {
    // Join soft-wrapped rows. Keep the line breaks the shell actually printed.
    const buf = this.term.buffer.active
    const lines: string[] = []
    for (let n = 0; n < this.term.rows; n++) {
      const index = buf.viewportY + n
      const row = buf.getLine(index)
      const continues = n + 1 < this.term.rows && buf.getLine(index + 1)?.isWrapped
      const text = row?.translateToString(!continues) || ''
      if (n && row?.isWrapped) lines[lines.length - 1] += text
      else lines.push(text)
    }
    const text = lines.join('\r\n').trimEnd()
    if (!text) return toast('No visible terminal text to copy.')
    await writeClipboard(text)
    toast('Visible terminal copied')
  }
  showBlocks(command?: string) {
    if (this.blockButton.hidden) return
    this.select(undefined, this.blocks.node)
    if (command) this.blocks.fill(command)
    else this.blocks.node.querySelector('textarea')?.focus()
  }
  showLocal() {
    if (!this.files) return
    this.revealFiles()
    this.select(undefined, this.files.pc)
  }
  apply(prefs: Prefs) {
    const rebuild =
      this.prefs.ligatures !== prefs.ligatures ||
      this.prefs.gpu !== prefs.gpu ||
      this.prefs.font !== prefs.font
    const hiddenChanged = this.prefs.hidden !== prefs.hidden
    if (prefs.fontSize !== this.prefs.fontSize) this.zoomBy = 0
    this.prefs = prefs
    this.hints?.setMode(prefs.linuxSuggestions)
    this.updateTheme()
    if (rebuild) this.renderer()
    this.term.options = {
      fontFamily: fontStack(prefs),
      lineHeight: prefs.lineHeight / 100,
      fontSize: prefs.fontSize + this.zoomBy,
      cursorStyle: prefs.cursor,
      cursorBlink: prefs.blink,
      scrollback: prefs.scrollback,
    }
    if (hiddenChanged) this.files?.setHidden(prefs.hidden)
    for (const doc of this.docs.values()) doc.apply(prefs)
    this.resize()
  }
  private async copySelection(automatic = false, checking = false) {
    clearTimeout(this.copyTimer)
    const text = this.term.getSelection()
    if (!text) {
      if (!automatic) toast('Select terminal text or use the Copy button to copy the visible screen.')
      return
    }
    const change = this.selectionChange
    await writeClipboard(text)
    if (this.disposed || automatic) return
    if (change === this.selectionChange && this.term.getSelection() === text) this.term.clearSelection()
    if (this.node.closest('.page.focused') && this.viewingTerminal) this.term.focus()
    if (!checking) toast('Selection copied')
  }
  private serverTool(command: string) {
    this.select(undefined, this.blocks.node)
    this.blocks.fill(command)
  }
  private async paste(text?: string) {
    if (!this.connected || this.paused) return
    text ??= await readClipboard()
    if (!text || this.disposed || !this.connected || this.paused ||
        !this.viewingTerminal || !this.node.closest('.page.focused')) return
    const risky = needsPasteReview(text)
    if (
      (risky || this.prefs.confirmPaste) &&
      !(await confirmAction(
        'Paste into terminal?',
        (risky ? 'This paste contains line breaks, controls or invisible formatting. It may run commands or change how they appear. ' : '') +
          'Paste ' +
          text.length +
          ' characters into ' +
          this.meter.profile.host +
          '?',
        'Paste',
        true,
      ))
    )
      return
    if (!this.connected || this.paused || this.disposed || !this.viewingTerminal ||
        !this.node.closest('.page.focused')) return
    this.input.paste(this.term, text)
    this.term.focus()
  }
  private match(prev = false) {
    if (!this.searchBox.value) return
    const found = prev
      ? this.search.findPrevious(this.searchBox.value)
      : this.search.findNext(this.searchBox.value)
    if (!found) toast('No matches')
  }
  private find() {
    this.searchBar.hidden = false
    this.searchBox.select()
    this.searchBox.focus()
  }
  private hideSearch() {
    this.searchBar.hidden = true
    this.term.clearSelection()
    this.term.focus()
  }
  private async open(path: string, edit: boolean) {
    const existing = this.docs.get(path)
    if (existing) {
      this.select(existing)
      if (edit) existing.startEdit()
      return
    }
    const files = this.files
    if (!files || !this.connected || this.opening.get(path) === files) return
    this.opening.set(path, files)
    try {
      const preview = await call<Preview>('read', { session: this.id, path })
      if (this.disposed || !this.connected || files !== this.files) return
      const doc = new DocumentTab(path, preview, this, edit)
      this.node.append(doc.node)
      this.bar.append(doc.tab)
      this.docs.set(path, doc)
      this.select(doc)
    } catch (error) {
      if (!this.disposed && this.connected && files === this.files) throw error
    } finally {
      if (this.opening.get(path) === files) this.opening.delete(path)
    }
  }
  get hasBlocks() {
    return (
      !!this.blocks.node.querySelector('article') || !!this.blocks.node.querySelector('textarea')?.value
    )
  }
  get dirty() {
    return [...this.docs.values()].some((d) => d.dirty)
  }
  async closeDoc(doc: DocumentTab) {
    if (!(await doc.canClose()) || this.disposed || this.docs.get(doc.path) !== doc) return
    this.docs.delete(doc.path)
    doc.destroy()
    if (this.current === doc) this.select()
  }
  select(doc?: DocumentTab, extra?: HTMLElement) {
    if (!doc && !extra && this.connected && this.tab.hidden) extra = this.files?.pc
    this.extra = extra
    this.blocks.node.hidden = extra !== this.blocks.node
    if (this.files) this.files.pc.hidden = extra !== this.files.pc
    this.pcButton.classList.toggle('selected', !!this.files && extra === this.files.pc)
    this.blockButton.classList.toggle('selected', extra === this.blocks.node)
    this.current = doc
    this.hints?.dismiss()
    this.shell.hidden = !!doc || !!extra
    this.terminalTools.hidden = !!doc || !!extra
    this.tab.classList.toggle('selected', !doc && !extra)
    this.docs.forEach((d) => {
      d.node.hidden = d !== doc
      d.tab.classList.toggle('selected', d === doc)
    })
    ;(
      doc?.tab || (extra ? (extra === this.blocks.node ? this.blockButton : this.pcButton) : this.tab)
    ).scrollIntoView({ block: 'nearest', inline: 'nearest' })
    this.focus()
    this.changed()
  }
  resize() {
    if (!this.disposed && this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) this.fit.fit()
  }
  focus() {
    if (this.node.offsetWidth === 0) return
    if (this.desktop) return this.desktop.focus()
    if (this.extra) return
    if (this.current) this.current.focus()
    else {
      this.resize()
      this.term.focus()
    }
  }
  receive(bytes: string) {
    if (this.disposed) return
    const raw = atob(bytes)
    this.meter.terminal.rx += raw.length
    if (this.desktop) return this.desktop.receive(Uint8Array.from(raw, c => c.charCodeAt(0)))
    this.frames.push(raw)
  }
  end(reason: string) {
    if (!this.connected || this.disposed) return
    this.loss.hidden = true
    this.pauseBar.hidden = true
    this.hints?.forgetNames()
    this.connected = false
    this.detachFiles()
    this.desktop?.dispose()
    this.frames.flush()
    this.meter.end(reason)
    // onData already ignores disconnected sessions. Keep xterm keyboard handling available for selection and copy.
    this.term.options.disableStdin = false
    this.filePane.replaceChildren(div('empty', icon(FolderOpen, 25), 'Disconnected'))
    if (this.extra) this.select()
    this.shell.append(
      div(
        'offline',
        span('truncate', reason),
        ...(this.showLogin ? [btn('Show sign-in', Prompt, this.showLogin, 'small', 'Sign in')] : []),
        btn('Reconnect', RefreshCw, this.reconnect, 'secondary small', 'Reconnect'),
      ),
    )
    this.changed()
  }
  dispose() {
    this.hints?.dispose()
    this.desktop?.dispose()
    this.frames.cancel()
    this.meter.dispose()
    this.disposed = true
    clearTimeout(this.copyTimer)
    window.removeEventListener('pointerup', this.releaseSelection, true)
    window.removeEventListener('pointercancel', this.releaseSelection, true)
    this.observer.disconnect()
    this.term.dispose()
    this.blocks.destroy()
    this.files?.dispose()
    this.docs.forEach((d) => d.destroy())
    this.node.remove()
  }
}
