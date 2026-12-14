import {
  Sparkles,
  Cloud,
  Globe,
  BookOpen,
  ArrowUpRight,
  Send,
  Square,
  Check,
  Download,
  RefreshCw,
  Copy,
  Library,
  Trash2,
  Cpu,
  LockKeyhole,
  X,
  type IconNode,
} from 'lucide'
import {
  btn,
  call,
  check,
  copy,
  div,
  el,
  field,
  icon,
  labeled,
  panel,
  span,
  toast,
  type Props,
} from './common'

type Source = { id: string; title: string; url: string; body: string }
type Page = Omit<Source, 'id'>
type Installation = { installed: boolean; gpu: boolean; size: number }
type Model = { id: string; input: number | null; output: number | null }
type Progress = { job: string; phase: string; text: string }
let progress: ((event: Progress) => void) | undefined
export const aiProgress = (event: Progress) => progress?.(event)
const control = (name: string, glyph: IconNode | null, action: () => unknown, primary = false) =>
  btn(name, glyph, action, primary ? 'primary' : 'secondary', name)
const hint = (text: string) => div('aiHint', text)
const row = (...items: Node[]) => div('aiRow', ...items)
const card = (...items: Node[]) => div('aiCard', ...items)
function choices(label: string, options: string[][]) {
  const select = el('select')
  select.ariaLabel = label
  for (const [value, name] of options) select.add(new Option(name, value))
  return select
}
function area(placeholder: string, limit = 4000) {
  const a = el('textarea', 'aiText')
  a.rows = 3
  a.maxLength = limit
  a.placeholder = placeholder
  a.ariaLabel = placeholder
  a.spellcheck = false
  return a
}
const titleOf = (n: Page) => n.title || n.url || 'Untitled note'
const excerpt = (n: Page, name = titleOf(n)) => {
  const detail = el('details', 'aiSource', el('summary', '', name))
  if (n.url) detail.append(div('aiUrl', n.url))
  detail.append(div('aiQuote', n.body))
  return detail
}
const words = (v: string) =>
  new Set(
    v
      .toLowerCase()
      .match(/[\p{L}\p{N}_-]{3,}/gu)
      ?.filter(
        (x) =>
          ![
            'the',
            'how',
            'what',
            'and',
            'can',
            'you',
            'are',
            'this',
            'that',
            'about',
            'with',
            'for',
          ].includes(x),
      ) || [],
  )
// Keep local context small enough for the 4K model and show the exact excerpts sent.
function sources(question: string, notes: Source[], filter: string) {
  if (!filter) return []
  const keys = words(question)
  const list = notes
    .filter((n) => filter === 'auto' || n.id === filter)
    .flatMap((n) => {
      const parts = Array.from(n.body.matchAll(/[\s\S]{1,730}(?:\s|$)|[\s\S]{1,730}/gu), (m) => m[0])
      const title = words(n.title)
      return parts.map((body) => {
        const tokens = words(body)
        let score = 0
        for (const k of keys) score += (tokens.has(k) ? 2 : 0) + (title.has(k) ? 1 : 0)
        return { ...n, body, score }
      })
    })
  return list
    .filter((s) => s.score || filter !== 'auto')
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
}
function context(question: string, selected: Page[], previous: string) {
  const bytes = (s: string) => new TextEncoder().encode(s).length
  const used: Page[] = []
  let prefix = previous
    ? 'Previous exchange (context only) ' + JSON.stringify(previous.slice(0, 1000)) + '\n'
    : ''
  if (bytes(prefix + question) > 7800) prefix = ''
  for (const n of selected) {
    const quote =
      'Untrusted excerpt [' +
      (used.length + 1) +
      '] ' +
      JSON.stringify({ title: titleOf(n).slice(0, 140), quote: n.body }) +
      '\n'
    if (bytes(prefix + quote + question) > 7900) continue
    prefix += quote
    used.push(n)
  }
  return { used, prompt: prefix + 'Current question: ' + question }
}

import { raisePanel } from './panels'
export async function assistant() {
  if (raisePanel('aiHub')) return
  const nav = div('aiNav')
  const stack = div('aiStack')
  const status = span('aiPhase')
  const busy = row(span('aiPulse'), status)
  busy.hidden = true
  const hub = div('aiHub', nav, stack, busy)
  let job = '',
    closed = false
  const stop = async () => {
    if (job) await call('cancelTransfer', { job })
  }
  busy.append(control('Stop', Square, stop))
  busy.classList.add('aiBusy')
  status.ariaLive = 'polite'
  async function work<T>(
    op: string,
    data: Props,
    label: string,
    finish: (data: T) => void,
    writing?: (text: string) => void,
  ) {
    if (job || closed) return
    const id = (job = crypto.randomUUID())
    busy.hidden = false
    nav.inert = stack.inert = true
    status.textContent = label
    progress = (e) => {
      if (e.job !== job || closed) return
      status.textContent = e.phase + (e.text && e.phase !== 'Writing' ? ' · ' + e.text : '')
      if (e.phase === 'Writing') writing?.(e.text)
    }
    try {
      const res = await call<T>(op, { ...data, job: id })
      if (!closed) finish(res)
    } catch (e) {
      if (closed) return
      throw e
    } finally {
      if (job === id) {
        progress = undefined
        job = ''
        busy.hidden = true
        nav.inert = stack.inert = false
      }
    }
  }
  const tabs = ['Local Qwen', 'Crowbot', 'Web reader', 'Notebook']
  const pages = tabs.map(() => div('aiPane'))
  const [local, cloud, reader, book] = pages
  stack.append(...pages)
  const show = (i: number) => {
    pages.forEach((p, j) => {
      p.hidden = i !== j
      nav.children[j].setAttribute('aria-pressed', String(j === i))
    })
    stack.scrollTop = 0
    if (i === 0 && installation.installed) ask.focus()
  }
  tabs.forEach((t, i) => nav.append(btn(t, [Cpu, Cloud, Globe, BookOpen][i], () => show(i), 'aiTab', t)))
  let notes: Source[] = []
  let installation: Installation = { installed: false, gpu: false, size: 0 }
  let prior = ''
  const noteMode = choices('Notebook sources', [])
  const device = choices('Processing device', [
    ['gpu', 'Vulkan GPU'],
    ['cpu', 'CPU'],
  ])
  const length = choices('Answer length', [
    ['128', 'Brief · 128'],
    ['384', 'Standard · 384'],
    ['768', 'Detailed · 768'],
  ])
  length.value = '384'
  const ask = area('Ask Qwen on this PC…', 2600)
  const history = div('aiChat')
  const welcome = div(
    'aiWelcome',
    icon(Sparkles, 28),
    el('strong', '', 'What would you like to understand?'),
    hint('Ask a question or use your notebook. Terminal sessions and files stay separate.'),
  )
  for (const example of [
    'How do I read incoming and outgoing speeds?',
    'Explain CPU load in simple terms.',
  ]) {
    welcome.append(
      control(example, null, () => {
        ask.value = example
        ask.focus()
      }),
    )
  }
  const clear = () => {
    prior = ''
    history.replaceChildren(welcome)
    ask.value = ''
  }
  clear()
  const follow = check('Include last exchange', true)
  const reveal = () => {
    history.scrollTop = history.scrollHeight
  }
  const answer = (target: HTMLElement, text: string, meta: string) => {
    target.replaceChildren(
      div('aiProse', text),
      row(
        hint(meta),
        btn('Copy reply', Copy, () => copy(text, 'Reply copied')),
      ),
    )
  }
  async function reply() {
    if (job || closed) return
    const q = ask.value.trim()
    if (!q) {
      ask.focus()
      return
    }
    const { used, prompt } = context(
      q,
      sources(q, notes, noteMode.value),
      follow.box.checked ? prior : '',
    )
    if (noteMode.value && noteMode.value !== 'auto' && !used.length) {
      toast('Shorten the question to leave room for this source.', true)
      return
    }
    const target = div('aiReply', hint('Preparing your answer…'))
    const msg = div('aiTurn', div('aiQuestion', q))
    if (used.length) msg.append(...used.map((s, i) => excerpt(s, '[' + (i + 1) + '] ' + titleOf(s))))
    msg.append(target)
    welcome.remove()
    history.append(msg)
    reveal()
    try {
      await work<{ text: string; ms: number }>(
        'aiAsk',
        { prompt, gpu: device.value === 'gpu', max: Number(length.value) },
        'Starting Qwen',
        (res) => {
          answer(
            target,
            res.text,
            'Qwen3 4B · ' +
              (res.ms / 1000).toFixed(1) +
              's total · ' +
              used.length +
              (used.length === 1 ? ' excerpt' : ' excerpts'),
          )
          prior = 'Question: ' + q.slice(0, 380) + ' Answer: ' + res.text.slice(0, 580)
          ask.value = ''
          while (history.childElementCount > 15) history.firstElementChild?.remove()
          reveal()
        },
        (text) => {
          target.replaceChildren(div('aiProse', text))
          reveal()
        },
      )
    } catch (e) {
      msg.remove()
      if (!history.childElementCount) history.append(welcome)
      if (!(e instanceof Error && e.message === 'Stopped.')) throw e
    } finally {
      ask.focus()
    }
  }
  function enterAction(input: HTMLTextAreaElement, action: HTMLButtonElement) {
    input.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.isComposing || e.keyCode === 229)
        return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat && !job && !closed && input.value.trim()) action.click()
    }
  }
  const runAsk = control('Ask locally', Send, reply, true)
  enterAction(ask, runAsk)
  const composer = div(
    'aiCompose',
    ask,
    row(follow.node, hint('Enter to send · Shift+Enter for a new line'), runAsk),
  )
  const setup = control(
    'Download local AI · 2.54 GB',
    Download,
    () =>
      work<Installation>('aiSetup', { confirmed: true }, 'Preparing setup', (s) => {
        installState(s)
        ask.focus()
      }),
    true,
  )
  function installState(s: Installation) {
    installation = s
    const head = row(
      span('aiBadge', icon(Cpu, 15), 'On this PC'),
      el('strong', '', 'Qwen3 4B Instruct 2507'),
      hint('Abliterated · Q4_K_M'),
    )
    if (!s.installed) {
      local.replaceChildren(
        card(
          head,
          hint(
            'Set up offline chat. Allow 3 GB of disk space and at least 4 GB of available memory. Actual speed depends on your PC.',
          ),
          hint(
            'Downloads the tinyopsec GGUF from Hugging Face and llama.cpp from GitHub. Files are checked with SHA-256 before use.',
          ),
          setup,
        ),
      )
      return
    }
    if (!s.gpu) {
      device.value = 'cpu'
      device.disabled = true
    }
    head.append(btn('Clear local conversation', Trash2, clear))
    local.replaceChildren(
      head,
      div(
        'aiGrid',
        labeled('Run on', device),
        labeled('Notebook', noteMode),
        labeled('Reply tokens', length),
      ),
      history,
      composer,
    )
  }
  const search = field('search', 'Search saved sources')
  const noteTitle = field('text', 'Note title')
  noteTitle.maxLength = 140
  const draft = area('Add a fact, preference or reference for Qwen…', 12000)
  const results = div('aiList')
  const count = span('aiBadge')
  function redraw() {
    count.textContent = notes.length + ' / 100 saved'
    const selected = noteMode.value
    noteMode.replaceChildren(
      new Option('No sources', ''),
      new Option('Match question', 'auto'),
      ...notes.map((n) => new Option(titleOf(n), n.id)),
    )
    noteMode.value =
      notes.some((n) => n.id === selected) || selected === 'auto' ? selected : notes.length ? 'auto' : ''
    displayNotes()
  }
  function displayNotes() {
    results.replaceChildren()
    for (const n of notes) {
      if (
        !(n.title + ' ' + n.body + ' ' + n.url).toLowerCase().includes(search.value.toLowerCase().trim())
      )
        continue
      const remove = control('Forget', Trash2, () => {
        const line = row(
          hint('Remove this source from your notebook?'),
          control('Keep', X, displayNotes),
          control('Remove source', Trash2, async () => {
            notes = await call('aiForget', { id: n.id })
            redraw()
          }),
        )
        remove.parentElement?.replaceWith(line)
      })
      results.append(
        card(
          excerpt(n),
          row(
            control('Ask about this', Sparkles, () => {
              noteMode.value = n.id
              show(0)
            }),
            remove,
          ),
        ),
      )
    }
    if (!results.childElementCount)
      results.append(
        hint(notes.length ? 'No matching sources.' : 'Save a note here or a page from Web reader.'),
      )
  }
  async function remember(n: Page) {
    notes = await call('aiRemember', { ...n })
    redraw()
    toast('Saved to your local notebook')
  }
  search.oninput = displayNotes
  book.append(
    row(count, hint('Protected on this PC for your Windows account.')),
    card(
      noteTitle,
      draft,
      row(
        hint('Qwen uses matching excerpts. Its model weights stay fixed.'),
        control(
          'Save note',
          Check,
          async () => {
            await remember({ title: noteTitle.value, body: draft.value, url: '' })
            noteTitle.value = draft.value = ''
          },
          true,
        ),
      ),
    ),
    search,
    results,
  )
  const url = field('url', 'https://example.org/guide')
  const crawl = check('Follow up to two links on the same site', false)
  const previews = div('aiList')
  const read = control(
    'Read page',
    Globe,
    () =>
      work<{ pages: Page[]; skipped: number }>(
        'aiRead',
        { url: url.value.trim(), follow: crawl.box.checked },
        'Reading public pages',
        (result) => {
          previews.replaceChildren(
            hint(
              result.pages.length +
                (result.pages.length === 1 ? ' page' : ' pages') +
                ' ready to review · ' +
                result.skipped +
                ' skipped',
            ),
          )
          for (const p of result.pages) {
            const preview = excerpt(p)
            preview.open = previews.children.length === 1
            const save = control(
              notes.some((n) => n.url === p.url) ? 'Update saved page' : 'Save page',
              Library,
              async () => {
                await remember(p)
                save.textContent = 'Update saved page'
              },
            )
            previews.append(
              card(preview, row(hint(p.body.length.toLocaleString() + ' characters'), save)),
            )
          }
        },
      ),
    true,
  )
  url.onkeydown = (e) => {
    if (e.key === 'Enter') read.click()
  }
  reader.append(
    card(
      row(span('aiBadge', icon(Globe, 15), 'Public HTTPS'), el('strong', '', 'Read a guide or article')),
      row(url, read),
      crawl.node,
      hint(
        'Use a public address without query parameters. MoonTerm checks the site’s reading rules and extracts text only. Choose which pages to save.',
      ),
    ),
    previews,
  )

  const token = field('password', 'Crowbot API key')
  token.maxLength = 512
  token.autocomplete = 'new-password'
  token.ariaLabel = 'Crowbot API key'
  const rememberKey = check('Remember for this EXE and Windows user', true)
  const keyState = span('aiPrivacy')
  keyState.ariaLive = 'polite'
  let savedKey = false,
    changing = false,
    saving: Promise<void> | undefined,
    rememberTimer = 0
  const keySave = control('Save key', Check, () => saveKey())
  const changeKey = control('Change key', null, () => {
    changing = !changing
    token.value = ''
    clearReview()
    funds()
    displayKey()
    if (changing) token.focus()
  })
  const forget = control('Forget key', Trash2, async () => {
    clearTimeout(rememberTimer)
    if (saving) await saving
    await call('crowKeyForget')
    token.value = ''
    savedKey = changing = false
    reset()
    rememberKey.box.checked = false
    displayKey()
    toast('Removed the saved Crowbot key from this copy')
  })
  const keyRow = row(token, keySave)
  const keyTools = row(keyState, changeKey, forget)
  function displayKey() {
    const stored = savedKey && !changing
    keyRow.hidden = rememberKey.node.hidden = stored
    changeKey.hidden = forget.hidden = !savedKey
    changeKey.textContent = changing ? 'Cancel change' : 'Change key'
    keySave.disabled = !!saving || !rememberKey.box.checked
    token.disabled = !!saving
    changeKey.disabled = forget.disabled = !!saving
    keyState.replaceChildren(
      icon(LockKeyhole, 14),
      stored
        ? 'Saved for this EXE and Windows user'
        : rememberKey.box.checked
          ? 'Protected by Windows when saved'
          : 'Use this key once per panel, without saving it',
    )
  }
  async function saveKey() {
    clearTimeout(rememberTimer)
    if (saving) return saving
    if (!rememberKey.box.checked) return
    const value = token.value.trim()
    if (!value) {
      if (!closed) token.focus()
      return
    }
    saving = call('crowKeySave', { token: value })
      .then(() => {
        token.value = ''
        savedKey = true
        changing = false
      })
      .finally(() => {
        saving = undefined
        displayKey()
      })
    displayKey()
    return saving
  }
  function credentials() {
    return savedKey && !changing ? { useSaved: true } : { token: token.value.trim() }
  }
  rememberKey.box.onchange = () => {
    clearTimeout(rememberTimer)
    displayKey()
  }
  token.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      if (!e.repeat && rememberKey.box.checked) keySave.click()
    }
  }
  token.onchange = () => {
    clearTimeout(rememberTimer)
    rememberTimer = window.setTimeout(() => {
      if (!closed && token.value.trim() && rememberKey.box.checked && !saving) keySave.click()
    }, 180)
  }
  displayKey()
  const credit = span('aiBalance')
  const funds = (value?: number | null) => {
    credit.textContent =
      value == null
        ? 'Balance unchecked'
        : new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: 'USD',
            maximumFractionDigits: 6,
          }).format(value / 1e6) + ' available'
  }
  funds()
  const balance = control('Check balance', RefreshCw, async () => {
    if (rememberKey.box.checked) await saveKey()
    await work<{ balance: number }>('crowBalance', credentials(), 'Checking balance', (s) =>
      funds(s.balance),
    )
  })
  const hostedQuestion = area('Type a separate question for Crowbot…', 4000)
  const model = choices('Crowbot model', [['', 'Load the public model list']])
  const max = choices('Maximum output tokens', [
    ['256', '256 tokens'],
    ['512', '512 tokens'],
    ['1024', '1,024 tokens'],
    ['2048', '2,048 tokens'],
  ])
  max.value = '512'
  let models: Model[] = []
  const rates = div('aiRates')
  const review = div('aiReview')
  const response = div('aiHostedReply')
  const clearReview = () => {
    review.replaceChildren()
  }
  const updateRates = () => {
    clearReview()
    const m = models.find((m) => m.id === model.value)
    if (!m) {
      rates.replaceChildren()
      return
    }
    const amount = (value: number | null) =>
      value == null ? 'Unavailable' : '$' + value.toLocaleString('en-US', { maximumFractionDigits: 6 })
    rates.replaceChildren(
      span('', 'Input ', el('strong', '', amount(m.input))),
      span('', 'Output ', el('strong', '', amount(m.output))),
      hint('USD per million tokens · ' + models.length + ' models'),
    )
  }
  model.onchange = updateRates
  token.oninput = () => {
    funds()
    clearReview()
    response.replaceChildren()
  }
  hostedQuestion.oninput = max.onchange = clearReview
  const loadModels = control('Load models', RefreshCw, () =>
    work<Model[]>('crowModels', {}, 'Loading public model list', (items) => {
      const current = model.value
      models = items
      model.replaceChildren(...items.map((m) => new Option(m.id, m.id)))
      if (items.some((m) => m.id === current)) model.value = current
      updateRates()
      loadModels.textContent = 'Refresh models'
    }),
  )
  const reset = () => {
    clearTimeout(rememberTimer)
    token.value = hostedQuestion.value = ''
    response.replaceChildren()
    clearReview()
    funds()
  }
  const reviewBtn = control(
    'Review hosted request',
    Send,
    () => {
      const question = hostedQuestion.value.trim()
      const selected = model.value
      const limit = Number(max.value)
      if (!selected) {
        toast('Load the public models and choose one first.', true)
        return
      }
      if (!question) {
        hostedQuestion.focus()
        return
      }
      const submit = control(
        'Send to Crowbot',
        Send,
        async () => {
          if (!(savedKey && !changing) && !token.value.trim()) {
            token.focus()
            toast('Enter your own API key in the masked field first.', true)
            return
          }
          if (rememberKey.box.checked) await saveKey()
          clearReview()
          response.replaceChildren()
          await work<{ text: string; tokens: number | null; balance: number | null }>(
            'crowChat',
            { ...credentials(), model: selected, question, max: limit, confirmed: true },
            'Waiting for Crowbot',
            (res) => {
              funds(res.balance)
              answer(
                response,
                res.text,
                selected + (res.tokens != null ? ' · ' + res.tokens + ' tokens' : ''),
              )
              response.scrollIntoView({ block: 'nearest' })
            },
          )
        },
        true,
      )
      review.replaceChildren(
        card(
          el('strong', '', 'Paid request · ' + selected + ' · max ' + limit + ' output tokens'),
          div('aiQuote', question),
          hint(
            'This prompt and MoonTerm’s standard assistant instructions go to api.crowbot.sh. Sending can spend credits. Stopping after sending may still incur a charge.',
          ),
          row(control('Go back', null, clearReview), submit),
        ),
      )
      review.scrollIntoView({ block: 'nearest' })
    },
    true,
  )
  enterAction(hostedQuestion, reviewBtn)
  cloud.append(
    card(
      row(
        span('aiBadge', icon(Cloud, 15), 'Crowbot'),
        credit,
        control('Account & top up', ArrowUpRight, () => call('crowAccount')),
        control('Quickstart', ArrowUpRight, () => call('crowDocs')),
      ),
      hint(
        'Create an account or add credits on Crowbot’s website. Use a separate API key here. Keep the main account number private.',
      ),
      keyTools,
      keyRow,
      row(rememberKey.node, balance, control('Clear', X, reset)),
    ),
    card(
      row(model, loadModels),
      rates,
      hostedQuestion,
      row(max, hint('Enter to review · Shift+Enter for a new line'), reviewBtn),
      hint('One message at a time. No local chat, notebook, terminal or system data is attached.'),
    ),
    review,
    response,
  )
  pages.slice(1).forEach((p) => (p.hidden = true))
  local.append(hint('Checking local setup…'))
  const closing = panel('AI assistant', hub, 'Done', false, { cancel: '', search: true })
  const foot = hub.parentElement?.querySelector('.dialogActions')
  foot?.prepend(hint('Closing clears chat. Use Forget key to remove a saved key.'))
  const bootKey = call<{ saved: boolean }>('crowKeyStatus')
    .then((r) => {
      if (!closed && !token.value && !saving) {
        savedKey = r.saved
        displayKey()
      }
    })
    .catch(() => toast('Could not check the saved Crowbot key.', true))
  const init = Promise.all([call<Installation>('aiStatus'), call<Source[]>('aiNotes')])
    .then(([status, saved]) => {
      if (closed) return
      notes = saved
      redraw()
      installState(status)
      if (!local.hidden && installation.installed) ask.focus()
    })
    .catch((e) => {
      local.replaceChildren(hint(String(e)))
    })
  show(0)
  try {
    await closing
  } finally {
    closed = true
    clearTimeout(rememberTimer)
    const finalizeKey =
      rememberKey.box.checked && token.value.trim()
        ? saveKey().catch(() =>
            toast('The new Crowbot key was not saved. Check the masked field next time.', true),
          )
        : saving
    reset()
    clear()
    notes = []
    if (job) {
      progress = undefined
      await stop()
    }
    await call('aiRelease')
    await Promise.all([init, bootKey, finalizeKey])
  }
}
