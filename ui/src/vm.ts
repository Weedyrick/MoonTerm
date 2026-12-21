import {
  Box,
  Plus,
  Monitor,
  Disc3,
  Play,
  Power,
  Settings2,
  FolderOpen,
  RefreshCw,
  Cpu,
  HardDrive,
  ChevronLeft,
  Trash2,
  CircleStop,
  LockKeyhole,
} from 'lucide'
import { btn, call, confirmAction, div, el, icon, labeled, panel, size, span, toast } from './common'

type Config = {
  name: string
  os: string
  iso: string
  ram: number
  cores: number
  disk: number
  uefi: boolean
  network: boolean
  fast: boolean
  disposable: boolean
  encrypted?: boolean
}
type VM = {
  accel?: string
  id: string
  config: Config
  running: boolean
  control: boolean
  missing: boolean
  size: number
}
type Library = {
  items: VM[]
  root: string
  ready: boolean
  cpus: number
  ram: number
  available: number
  invalid: number
}
const presets: Record<string, number[]> = {
  Ubuntu: [4096, 2, 40],
  'Windows 11': [8192, 4, 96],
  Windows: [8192, 4, 96],
  CachyOS: [6144, 4, 64],
  'Other Linux': [4096, 2, 32],
  'Other OS': [2048, 2, 32],
}

export async function virtualMachines() {
  if (document.querySelector('.vmHub')) {
    toast('Virtual machines is already open.')
    return
  }
  const body = div('vmHub dialogBody'),
    content = div('vmContents'),
    error = div('vmError')
  const controls = el('fieldset', 'vmControls', content)
  error.hidden = true
  error.setAttribute('role', 'alert')
  body.append(error, controls)
  let busy = false,
    editing = false,
    closed = false,
    selected = ''
  let state: Library
  const request = (action: string, args = {}) => call('vm', { action, ...args })
  async function perform(f: () => Promise<void>) {
    if (busy || closed) return
    busy = controls.disabled = true
    error.hidden = true
    try {
      await f()
    } catch (e) {
      error.textContent = String(e)
      error.hidden = false
      body.scrollTop = 0
    } finally {
      busy = controls.disabled = false
    }
  }
  function button(label: string, pic: Parameters<typeof btn>[1], fn: () => Promise<void>, primary = false) {
    return btn(label, pic, () => perform(fn), primary ? 'primary' : 'secondary', label)
  }
  const create = () => edit()
  function library() {
    editing = false
    const count = state.items.length,
      running = state.items.filter((v) => v.running).length
    const header = div(
      'vmHero',
      icon(Box, 27),
      div(
        'vmGrow',
        el('strong', '', 'Local machines'),
        span(
          '',
          count + ' saved · ' + running + ' running · ' + size(state.available * 1048576) + ' RAM free',
        ),
      ),
      btn('Refresh machines', RefreshCw, () => perform(refresh)),
      btn('Create VM', Plus, create, 'primary', 'Create VM'),
    )
    content.replaceChildren(header)
    if (!state.ready)
      content.append(
        div(
          'vmError',
          'QEMU is missing. Install QEMU for Windows in Program Files or restore MoonTerm’s Runtime\\QEMU folder.',
        ),
      )
    if (state.invalid)
      content.append(div('vmError', state.invalid + ' machine configuration(s) could not be read.'))
    if (!count)
      content.append(
        div(
          'vmEmpty',
          icon(Monitor, 38),
          el('strong', '', 'Install an operating system'),
          span(
            '',
            'Choose an x86-64 ISO for Ubuntu, Windows, CachyOS or another OS. Your VM runs in a separate window.',
          ),
          btn('New virtual machine', Plus, create, 'secondary', 'New virtual machine'),
        ),
      )
    for (const vm of state.items.sort(
      (a, b) =>
        Number(b.id === selected) - Number(a.id === selected) || a.config.name.localeCompare(b.config.name),
    )) {
      const m = vm.config
      const actions = div('vmActions')
      const card = div(
        'vmCard' + (vm.id === selected ? ' vmSelected' : ''),
        div(
          'vmRow',
          icon(Monitor, 21),
          div(
            'vmGrow',
            el('strong', 'truncate', m.name),
            span(
              '',
              m.os +
                ' · ' +
                (m.os === 'Windows 11' ? 'TPM 2.0 · Secure Boot' : m.uefi ? 'UEFI' : 'BIOS') +
                ' · ' +
                (m.network ? 'NAT' : 'Offline'),
            ),
          ),
          span(
            'vmState' + (vm.running ? ' live' : ''),
            vm.running ? 'Running · ' + (vm.accel || 'in use') : vm.missing ? 'Unavailable' : 'Off',
          ),
        ),
        div(
          'vmFacts',
          icon(Cpu, 15),
          m.cores + ' vCPU · ' + size(m.ram * 1048576) + ' RAM',
          icon(HardDrive, 15),
          m.disk + ' GiB disk · ' + size(vm.size) + ' file',
        ),
        div(
          'vmFacts',
          icon(LockKeyhole, 15),
          m.encrypted ? 'Encrypted disk' : 'Legacy disk · unencrypted',
          span(
            m.disposable ? 'vmEphemeral' : '',
            m.disposable ? 'Disposable · erased on stop' : 'Persistent · disk only',
          ),
        ),
        actions,
      )
      if (vm.accel === 'Software' && m.os === 'Windows 11' && m.fast)
        card.insertBefore(
          div(
            'vmHelp',
            'KVM is unavailable for this Ubuntu account. Run Setup-Windows11.ps1 -EnableKvm and restart the guest.',
          ),
          actions,
        )
      const iso = span('truncate vmMedia', m.iso)
      iso.title = m.iso
      card.insertBefore(iso, actions)
      const action = async (op: string) => {
        const name = '“' + m.name + '”'
        if (
          op === 'destroy' &&
          !(await confirmAction(
            'Destroy ' + name + '?',
            'Permanently remove this VM’s disk, keys, firmware, TPM state and local files. The original ISO and external backups stay intact. This cannot be undone.',
            'Destroy permanently',
            true,
          ))
        )
          return
        if (
          op === 'kill' &&
          !(await confirmAction(
            'Kill ' + name + '?',
            m.disposable
              ? 'This immediately stops the guest and destroys the disposable VM.'
              : 'Unsaved work will be lost. The disk may need repair on the next boot.',
            'Kill now',
            true,
          ))
        )
          return
        if (
          m.disposable &&
          op === 'shutdown' &&
          !(await confirmAction(
            'Shut down ' + name + '?',
            'This disposable VM will be erased when the guest stops.',
            'Shut down and erase',
            true,
          ))
        )
          return
        selected = vm.id
        await request(op, { id: vm.id, confirm: op === 'kill' || op === 'destroy' ? vm.id : undefined })
        toast(
          op === 'shutdown'
            ? 'Power button pressed. Confirm inside the guest if asked.'
            : op === 'destroy'
              ? 'VM directory removed.'
              : op === 'kill'
                ? 'Guest stopped.'
                : 'VM opened in a separate window.',
        )
        await refresh()
      }
      if (vm.running) {
        if (vm.control)
          actions.append(
            button('Shut down', Power, () => action('shutdown')),
            button('Kill', CircleStop, () => action('kill')),
          )
        else actions.append(span('', 'Shut down from the guest window.'))
      } else {
        if (!vm.missing)
          actions.append(
            button('Boot ISO', Disc3, () => action('install'), true),
            button('Start from disk', Play, () => action('start')),
          )
        if (!vm.missing) actions.append(btn('Edit machine', Settings2, () => edit(vm), 'secondary', 'Edit'))
        actions.append(button('Destroy', Trash2, () => action('destroy')))
      }
      actions
        .querySelectorAll('button[title=Kill],button[title=Destroy]')
        .forEach((b) => b.classList.add('vmDestructive'))
      content.append(card)
    }
    content.append(
      div(
        'vmHelp',
        'Boot ISO starts the installer once. After installation, use Start from disk. Shut down inside the guest before closing its window.',
      ),
      div('vmPath', icon(FolderOpen, 15), state.root),
    )
  }
  async function refresh() {
    state = await request('list')
    if (!closed) library()
  }
  function edit(vm?: VM) {
    if (busy) return
    editing = true
    error.hidden = true
    const old = vm?.config
    const input = (value: string) => {
      const i = el('input')
      i.value = value
      return i
    }
    const name = input(old?.name || 'Ubuntu'),
      iso = input(old?.iso || '')
    name.maxLength = 64
    iso.placeholder = 'Choose an .iso file or paste its full path'
    const browse = button('Browse', FolderOpen, async () => {
      const path = await request('pick')
      if (path) iso.value = path
    })
    const number = (min: number, max: number, value: number) => {
      const i = input(String(Math.min(max, value)))
      i.type = 'number'
      i.min = String(min)
      i.max = String(max)
      i.required = true
      return i
    }
    const ram = number(512, state.ram, old?.ram ?? 4096),
      cores = number(1, state.cpus, old?.cores ?? 2),
      disk = number(4, 2048, old?.disk ?? 40)
    disk.readOnly = !!old
    const os = el('select')
    for (const preset of Object.keys(presets)) os.add(new Option(preset, preset))
    os.value = old?.os || 'Ubuntu'
    const hint = div('vmHelp')
    os.disabled = old?.os === 'Windows 11'
    function notes() {
      const secure = os.value === 'Windows 11'
      hint.textContent = secure
        ? 'TPM 2.0 and UEFI Secure Boot are enabled. Use a signed x64 Windows 11 ISO. Requires Ubuntu WSL and WSLg. Auto uses software emulation if KVM is unavailable.' +
          (old && old.os !== 'Windows 11'
            ? ' Back up your VM and BitLocker recovery key before changing firmware.'
            : '')
        : os.value === 'Windows'
          ? 'For TPM 2.0 and Secure Boot choose Windows 11. This preset uses standard Windows QEMU.'
          : 'Use a trusted x86-64 installation ISO. The virtual disk grows as you use it.'
      uefi.disabled = secure
      if (secure) uefi.value = 'yes'
      uefi.options[0].text = secure ? 'UEFI · Secure Boot' : 'UEFI'
      fast.options[0].text = secure ? 'Auto · KVM or software' : 'Windows hypervisor'
      ram.min = secure ? '4096' : '512'
      cores.min = secure ? '2' : '1'
      disk.min = secure ? '64' : '4'
    }
    let previous = os.value
    os.onchange = () => {
      if (!old) {
        if (name.value === previous) name.value = os.value
        previous = os.value
        const [memory, cpu, gb] = presets[os.value]
        ram.value = String(Math.min(state.ram, memory))
        cores.value = String(Math.min(state.cpus, cpu))
        disk.value = String(gb)
      }
      notes()
    }
    function choice(on: boolean, a: string, b: string) {
      const select = el('select')
      select.add(new Option(a, 'yes'))
      select.add(new Option(b, 'no'))
      select.value = on ? 'yes' : 'no'
      return select
    }
    const uefi = choice(old?.uefi ?? true, 'UEFI', 'Legacy BIOS'),
      network = choice(old?.network ?? true, 'NAT · shared internet', 'Offline'),
      fast = choice(old?.fast ?? true, 'Windows hypervisor', 'Software · slower')
    const retention = choice(!old?.disposable, 'Keep encrypted disk', 'Disposable · erase on stop')
    if (old && !old.encrypted) retention.options[0].text = 'Keep legacy disk'
    retention.disabled = !!old
    const explanation = div('vmHelp')
    const explain = () => {
      const disposable = retention.value === 'no'
      explanation.classList.toggle('vmEphemeral', disposable)
      explanation.textContent = disposable
        ? 'After the first successful boot, stopping or closing the guest destroys its disk, keys and configuration. No RAM snapshot is kept.'
        : 'Keeps the disk after shutdown and sign-out. Closing MoonTerm leaves the guest running during this Windows session. RAM is never saved by MoonTerm.'
    }
    retention.onchange = explain
    explain()
    notes()
    const submit = button(
      old ? 'Save changes' : 'Create machine',
      old ? Settings2 : Plus,
      async () => {
        for (const field of [ram, cores, disk]) if (!field.reportValidity()) return
        const config: Config = {
          name: name.value.trim(),
          os: os.value,
          iso: iso.value.trim().replace(/^"(.*)"$/, '$1'),
          ram: +ram.value,
          cores: +cores.value,
          disk: +disk.value,
          uefi: uefi.value === 'yes',
          network: network.value === 'yes',
          fast: fast.value === 'yes',
          disposable: retention.value === 'no',
        }
        if (
          !old &&
          config.disposable &&
          !(await confirmAction(
            'Create a disposable VM?',
            'All guest files will be erased when this virtual machine stops.',
            'Create disposable VM',
            true,
          ))
        )
          return
        const result = await request(old ? 'edit' : 'create', { config, id: vm?.id })
        selected = vm?.id || result
        await refresh()
        toast(old ? 'Machine updated.' : 'Machine created. Choose Boot ISO to start installation.')
      },
      true,
    )
    content.replaceChildren(
      div(
        'vmRow',
        btn('Back to machines', ChevronLeft, library),
        el('strong', '', old ? 'Edit machine' : 'New virtual machine'),
      ),
      div('vmGrid', labeled('Operating system', os), labeled('Machine name', name)),
      div('field', span('label', 'Installation ISO'), div('vmRow', iso, browse)),
      hint,
      div('vmSection', 'Hardware'),
      div(
        'vmGrid',
        labeled('Memory (MiB)', ram),
        labeled('CPU cores', cores),
        labeled(old ? 'Disk (GiB) · fixed' : 'Disk (GiB)', disk),
        labeled('Firmware', uefi),
        labeled('Acceleration', fast),
        labeled('Network', network),
      ),
      labeled('Storage after shutdown', retention),
      explanation,
      div(
        'vmHelp',
        'Up to ' +
          state.cpus +
          ' virtual CPUs and ' +
          state.ram +
          ' MiB RAM on this PC. The ISO stays in its original location.',
      ),
      div('vmActions', btn('Cancel editing', null, library, 'secondary', 'Cancel'), submit),
    )
    body.scrollTop = 0
  }
  const done = panel('Virtual machines', body, 'Close', false, { cancel: '' })
  await perform(refresh)
  const timer = setInterval(async () => {
    if (busy || editing || closed || !state || !body.getClientRects().length) return
    const snapshot = state
    try {
      const next: Library = await request('list')
      if (
        !busy &&
        !editing &&
        !closed &&
        snapshot === state &&
        JSON.stringify(next.items.map((i) => [i.id, i.running, i.control])) !==
          JSON.stringify(state.items.map((i) => [i.id, i.running, i.control]))
      ) {
        state = next
        library()
      }
    } catch {
      /* Manual refresh reports errors. */
    }
  }, 3500)
  await done
  closed = true
  clearInterval(timer)
}
