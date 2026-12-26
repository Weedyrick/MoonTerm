# MoonTerm 1.10.3 user guide

Extract the Windows x64 ZIP and open **MoonTerm.exe**. MoonTerm uses the Microsoft Edge WebView2 Runtime and the Windows OpenSSH Client tools for SSH and SFTP. Session data stays in your Windows profile.

## Connect a ZapX server

Open **ZapX servers** in the sidebar or search for ZapX with **Ctrl+K**. Each person uses their own ZapX account. MoonTerm does not use the ChatGPT connector or share its sign-in.

1. In ZapX, open **Settings → API Access**. Create a personal key with only the permissions you need. Viewing, metrics, power actions and backups may require separate grants. The [ZapX Customer API](https://zap-hosting.com/en/api) requires an active ZapX Pass. Without API access, choose **Manual setup** and enter your server address yourself.
2. Choose **VPS**, **Dedicated servers** or **Game servers**. Paste the key into **Personal API key**. **Test key** checks the account endpoint without changing any service. **Load servers** requests the selected inventory. Both clear the field, so enter the key again after testing. Clear your system clipboard and any clipboard history separately.
3. Filter the returned list by name, ID, game, address, status or region. **Refresh servers** keeps your filter and reuses the key for this session. **Forget key** clears the list and returns to sign-in. A server without an assigned IP has no connection buttons.
4. Choose **SSH**, **SFTP** or **RDP**. Review the address, port and account in the new tab. Confirm the SSH fingerprint independently before trusting a new host. The API key cannot sign you into the operating system.

### Manage a server

Choose **Manage** on a server. Review its name and ID before taking action.

- Resource charts refresh every 30 seconds while visible. Choose the last hour, 24 hours or 7 days for VPS and dedicated servers. Long histories show up to 120 evenly spaced samples, so brief peaks can be missed. **Refresh** requests fresh samples. **Pause** stops polling and **Resume** fetches an update. The sample time reflects the provider's data. VPS graphs show CPU, memory, network and disk activity. Game server graphs accumulate CPU, memory and storage samples while open. Dedicated hardware can report power, fan speed and temperatures. Missing sensors are omitted.
- **Start**, **Stop** and **Restart** require confirmation. Stopping or restarting interrupts sessions. Dedicated hardware uses graceful shutdown and restart requests.
- **Load backups** lists VPS or game backups and available slots when supplied. **Create backup** requests a new backup without replacing an existing one. **Restore** overwrites server data. **Delete** permanently removes the selected backup. Verify its date and ID, then type the displayed action and confirm. The dedicated server API has no equivalent backup controls.
- Acceptance may mean an operation is queued. Reload backups or inventory to verify the outcome. Check the provider panel before repeating an interrupted request.

MoonTerm holds the key in memory for panel requests to ZapX over HTTPS. Changing service type, choosing **Forget key**, closing the panel or locking the vault clears the active inventory and key. Minimizing keeps the session open. Closing the panel does not cancel a submitted action. Saved SSH, SFTP and RDP profiles do not contain the API key. Revoke unused keys in ZapX.

## Create a local virtual machine

1. Open **Virtual machines** in the left sidebar, or use **Ctrl+K** and search for **Virtual machines**.
2. Choose **Create VM**, select Ubuntu, Windows, CachyOS, Other Linux or Other OS, and give the machine a name. Browse to a trusted x86-64 installation ISO on this PC. MoonTerm uses the original ISO read-only. The presets supply hardware defaults and do not download an OS.
3. Adjust memory, cores and maximum disk capacity. UEFI is the default. Choose Legacy BIOS for older installers. Leave NAT enabled for outbound internet access or choose Offline. If hardware acceleration fails, edit the powered-off VM and choose Software.
4. Choose **Create machine** then **Boot ISO**. In the guest window, install to the new virtual disk. The installer is first in the boot order for one boot. Use **Start from disk** for normal starts after installation.
5. Shut down from inside the guest. The **Shut down** button sends a power button request. The guest can ignore it or ask for confirmation. The VM controller stays open when the main app closes. Reopen MoonTerm under the same Windows account to reconnect to its controls.

### Storage and removal

- **Keep encrypted disk** is the default for new machines. The disk and installed OS persist across shutdowns and Windows sign-outs. Windows sign-out can terminate running processes. Save work and shut down the guest first. MoonTerm starts the next session from disk and does not create guest RAM snapshots.
- **Disposable** applies only when creating a VM. After the first successful launch MoonTerm removes the saved disk key. Stopping the guest triggers deletion of its files. An interrupted cleanup is retried on the next library refresh when the disk is idle. Do not use disposable mode for work you need to keep.
- **Kill** asks QEMU to exit immediately without a guest shutdown. Unsaved work can be lost and the disk may require repair. Only use it when a normal shutdown fails. A disposable VM is destroyed when it stops.
- **Destroy** is available for a stopped machine and requires confirmation. It removes the local account-protected key, virtual disk, configuration, TPM, firmware and logs in the VM folder. Keep installation media outside that folder. External files, backups, snapshots and copies on other devices are outside its scope. This does not sanitize physical storage. MoonTerm cannot prevent the host from paging memory or creating system dumps.

New virtual disks use QCOW2 with LUKS encryption. Windows DPAPI protects the per-machine keys and configuration for the current Windows account. New Windows 11 guests also encrypt their software TPM state. UEFI variables and diagnostic logs are separate files. Anyone with access to your unlocked account may be able to launch your VM. Older unencrypted disks are labeled **Legacy disk** and remain unchanged. These keys are separate from the MoonTerm connection vault. Backups require the original Windows DPAPI profile and the complete powered-off VM directory.

### Windows 11 guests

Choose **Windows 11** for a dedicated TPM 2.0 emulator and UEFI Secure Boot with Microsoft certificates. The default is 4 cores, 8192 MiB and a 96 GiB expandable disk. Use a signed Windows 11 x64 ISO. Click inside the guest and press a key when the installer prompts you to boot from DVD. The separate **Windows** preset retains the native QEMU settings for older installations.

For a new host, install QEMU for Windows under Program Files, then set up an Ubuntu 26.04 WSL2 distribution named Ubuntu with WSLg. Run **Setup-Windows11.ps1** once from PowerShell. It extracts Ubuntu packages from the configured APT indexes to %LOCALAPPDATA%\MoonTerm\Runtime\Win11. The script needs working package indexes, internet access and a Windows drive mounted under WSL. To permit the current non-root Ubuntu account to use hardware acceleration, run `./Setup-Windows11.ps1 -EnableKvm` in PowerShell. It checks /dev/kvm, adds only the default Ubuntu user to the kvm group if needed, and tests creation of a KVM VM. It does not change other accounts or enable nested virtualization. Restart the guest with **Auto** and look for **Running · KVM** on its card. Auto acceleration selects KVM when the Ubuntu user can access /dev/kvm. Software emulation is much slower and may take time to display firmware. Leave room in the WSL memory limit for the guest and QEMU.

The Windows 11 guest runs in a WSLg window. Security state is local to each VM in secure-vars.fd and the tpm subfolder. Back up the whole powered-off VM folder and keep the BitLocker recovery key separately. Do not discard or share TPM state. Switching an existing guest to a new firmware profile can prevent booting or trigger BitLocker recovery. Prefer a new VM. MoonTerm checks the TPM connection at launch. A complete Windows installation has not been validated.

MoonTerm stores each VM under **%LOCALAPPDATA%\MoonTerm\Virtual Machines**. Its folder contains machine.json, disk.qcow2, a boot log and, for UEFI machines, firmware.fd. Disk files grow on demand. Check free space on the host before installing. To back up a VM, shut it down completely and copy its entire folder. Retain storage.dpapi with any persistent VM backup.

The local installation uses QEMU for Windows in **%LOCALAPPDATA%\MoonTerm\Runtime\QEMU**. A separate installation under **%ProgramFiles%\qemu** is also detected. QEMU and its firmware files are required in addition to MoonTerm.exe.

## Connect through a proxy

1. Choose **SSH** or **SFTP** and enter the destination server and its SSH port as usual.
2. Expand **Connection settings**. Under **Proxy**, choose **SOCKS5** or **HTTP CONNECT**. Enter the proxy hostname or IP address separately from the proxy port. The defaults are 1080 and 8080 respectively.
3. If needed, check **Use proxy authentication**. Enter the proxy username and password separately from your server login. Use a trusted network because these proxy protocols send credentials without transport encryption.
4. Choose **Connect** and verify the destination host fingerprint. **Connection details** shows the proxy address. If the proxy fails, MoonTerm stops. Choose **Direct** to turn off proxy routing.

The proxy resolves destination hostnames. The terminal, file channel, command blocks and connection diagnostics use the same route. For a terminal alone, turn off **Open SFTP with the terminal**. Saved sessions and layouts keep the proxy address and authentication preference. Reenter proxy credentials when reopening a session.

Use either a proxy or a jump host for each session. Proxy sessions ignore external OpenSSH configuration files so the connection cannot be redirected. Enter the actual destination and select any required key in MoonTerm.

## Port forwarding, jump hosts and run after login

Open **Connection settings** on an SSH session to find the tunnel and jump options.

- **Local forwards (-L)** map a local port to a host reachable from the server: `8080:127.0.0.1:80` or `127.0.0.1:8080:127.0.0.1:80`, one rule per line. Up to 16 rules of each type.
- **Remote forwards (-R)** open a port on the server that reaches your PC: `9000:localhost:9000`.
- **Dynamic forwards (-D)** open a SOCKS proxy on the local port: `1080` or `127.0.0.1:1080`.
- **Jump host** connects through a bastion: `user@bastion:22` or `bastion.example` (bracketed IPv6 is supported). The jump host key is verified and pinned like the target key, and both fingerprints appear on first contact.
- **Run after login** types one command into the shell once it starts producing output. It is not used with the OpenSSH prompt sign-in mode.
- Forwarding uses OpenSSH with `ExitOnForwardFailure=yes`, so a busy port stops the connection with an error instead of silently skipping the tunnel. The SFTP channel and command blocks never bind the forwarded ports a second time.

## Vault, auto-lock and encrypted backup

Open **Vault** in the sidebar.

- **Lock vault** clears the in-memory key. While the vault is locked, saved logins cannot be used or changed and the Security log cannot be read.
- **Unlock** asks for the passphrase. **Set or change passphrase** protects the per-user RSA vault key with PBKDF2-HMAC-SHA256 (210,000 rounds) and AES-256-GCM in addition to Windows DPAPI. Use at least 8 characters. **Remove passphrase** returns to DPAPI protection only.
- **Auto-lock minutes** locks the vault after that many minutes without keyboard or mouse activity (0 turns it off).
- **Export encrypted backup** writes one file protected by its own passphrase: sessions, host keys and saved logins (the logins are re-encrypted for the backup, not copied as DPAPI blobs). **Import encrypted backup** replaces sessions, host keys and saved logins with the backup contents after confirming the passphrase.
- **OpenSSH client** lets you choose another `ssh.exe`, for example from OpenSSH 10 or Git for Windows. The host-key check already prefers ML-KEM; a newer client brings ML-KEM to the terminal session as well. The path must be an absolute `.exe` path.

## Broadcast, clipboard and saved-password typing

- Pasting into a terminal sends clipboard text only to that terminal, even during broadcast. Tabs, line breaks and other control characters require confirmation. Typing still reaches all broadcast targets.

- With at least two connected terminals visible, click the radio icon in the toolbar to broadcast typing to the other visible terminals. Paused terminals and file editors are excluded. Broadcasting stops when the participating sessions change. Turn it off before entering any sensitive text.
- **Clipboard auto-clear** removes copied text from the Windows clipboard after the configured number of seconds (Settings, default 30) if it has not been replaced.
- **Terminal actions → Type saved password** sends the saved password for the focused session to the terminal and presses Enter, for `sudo` or login prompts. MoonTerm asks for confirmation first and records the action in the security log.

## Server tools and negotiated crypto

- **Terminal actions → Server tools** fills the Blocks command box with read-only checks: failed services, recent logs, top processes, listening ports and Docker containers. Review the command and run it from Blocks.
- **Connection details → Check crypto** runs a handshake without sign-in and shows the negotiated key exchange, host key algorithm and cipher. A post-quantum hybrid is labelled.

## Security log export

In the **Security log** panel, **Export log** writes the events as plain JSON to a file path you choose. If the vault is locked, the panel asks for the vault passphrase first. The log stays capped at the last 500 events.

## Remote folder navigation

Use the arrows beside the remote path to move back and forward through up to 50 folders per session. While the file browser has focus, **Alt+Left** and **Alt+Right** move through history, **Ctrl+L** selects the path and **Ctrl+F** selects the filename filter. The copy button copies the current folder path. Refreshing a folder or failing to open one leaves history intact.

## Workspace improvements in 1.9.1

- Open **Themes** and choose **Copper Dusk** for a dark background with amber highlights.
- In **Saved**, combine terms such as `prod alex 22` to match the group, account and port together. Click the star in the search box to limit results to pinned sessions. Click it again to clear that filter. Use **↑** and **↓** in the search box to highlight a result, then **Enter** to open it. **Open tabs** also matches status words such as `draft` or `minimized`.
- In split and tiled layouts, press **Ctrl+Shift+Page Down** or **Ctrl+Shift+Page Up** to cycle through visible panes in tab order.
- In **Files**, combine the name filter with the entry type menu. Press **Esc** in the name field to reset both filters. If the file channel drops while SSH stays open, **Retry SFTP** restores the filters, sorting and hidden-file setting when the same folder reopens. With no entry selected, the footer totals the visible regular files without counting folder contents.
- Network charts show separate receive and transmit peaks for the displayed samples. Hover over the live Linux rate in the status bar to check CPU, memory and root disk usage.

## Start here

| To see or do this | Open |
| --- | --- |
| Save, switch or update a workspace | **Ctrl+Shift+Space** · Workspace layouts |
| Show only the front tool or session in a separate window | **Ctrl+Shift+Enter** · Pop out |
| Ask a local or hosted model, read documentation or keep notes | **F6** · AI assistant |
| My Windows computer, apps, network or specs | **F7** · This PC |
| Compare connected Linux servers and inspect traffic | **F8** · Connections |
| Copy terminal text | Select text and press **Ctrl+C**. The toolbar Copy button copies the visible screen if nothing is selected. |
| Get help typing a Linux command | At an SSH shell prompt type **ls**, use **Ctrl+Space** for more options, then **→** to insert |
| Set up one-click sign-in | **Saved → … → Show sign-in → Automatic login** |
| Start a saved SSH session | Click its name in **Saved** or find it with **Ctrl+K** |
| Show a login prompt before connecting | **Settings → Connections → Opening a saved SSH or SFTP session → Ask every time** |
| Bring over saved sessions from another client | **Ctrl+Shift+U** · Import profiles |
| Fix saved usernames or choose password sign-in | **Logins** beside **Import profiles** |
| Review a file or set up ClamAV | **F9** · ClamAV & file checks |
| Search commands and open tabs | **Ctrl+K** · Commands |
| Change the default connection, theme or terminal | **Ctrl+,** · Settings |

## Arrange your tools

Drag a panel by its title bar and resize it from a side or corner. Double-click its title to maximize or restore. **Reset panel position and size** returns it to the default position. MoonTerm saves placement for the assistant and other reusable tools automatically in the current Windows profile. You can close and reopen the app without saving a named layout just to remember a position.

| Control | What happens |
| --- | --- |
| **Dock left** or **Dock right** | Anchors the panel beside the workspace. Drag the inside edge to change its width. Click the selected dock button or drag the title bar to float it again |
| **−** on a tab or tool | Moves it to the **Minimized** bar along the bottom. Click its name to restore it. A running session stays connected. **F6** also restores the assistant |
| **Pop out** in a panel title | Keeps the panel in a resizable Windows window and minimizes the main MoonTerm window. The button shows a small window icon on narrow panels |
| **Show only this tab** in the tab context menu | Keeps a single session visible in its own window. The window button on the main toolbar opens the front panel or session |
| **Workspace** in the separate window | Returns to the main window. Restoring MoonTerm from the taskbar or closing the separate window also returns to the workspace |
| Windows minimize button | Minimizes the entire current window. **Split view and layouts → Minimize MoonTerm** is also available |

You can use one dock on each side. When another tool takes the same side, the earlier one moves to the bottom bar. On a small screen MoonTerm keeps the newer dock visible. Open the session library with the sidebar button when it collapses.

One tool or session can pop out at a time. It stays in the same app process. Its normal window size and position are remembered separately when you return to MoonTerm. Closing a panel with **Done** or the panel’s own **×** ends that panel. Minimize it to keep its current draft while MoonTerm runs.

## Save different workspaces

1. Arrange your tabs and tools, then choose **Workspace layouts** in the top toolbar or press **Ctrl+Shift+Space**.
2. Give the arrangement a name and choose **Save as**. Save another setup under a different name. Each includes the session profiles, order, selected tab, tile or split proportions, minimized items, sidebar and panel positions.
3. Use **Open** to switch. MoonTerm reuses matching tabs. Other live tabs go to the bottom bar, keeping their connections and unsaved editors intact. **Update** replaces a saved arrangement after confirmation. **Rename** and the trash button manage the list.
4. With **Settings → Workspace → On launch** set to **Last saved layout**, the most recently saved layout opens on restart. Choose **Use on launch** to move another saved layout to the top. **Start blank** starts with one empty tab instead.

Restored sessions always open disconnected. The assistant, Settings, Themes, Import profiles, transfers, keyboard shortcuts and ClamAV can reopen as part of a saved layout. A restored panel starts with fresh contents. MoonTerm does not reopen confirmation prompts, import previews, unsaved editor contents or AI drafts. Save your files before exiting. When a layout is reopened on startup, subsequent panel moves in that workspace take precedence over its original positions. Use **Open** to recall the saved snapshot explicitly.

## Use the AI assistant

Press **F6**. You can use either provider independently. Both return text. MoonTerm never executes answers and never attaches terminal history, profiles, passwords, private keys, files or PC statistics. Avoid putting sensitive data in questions or notes. Check suggestions before relying on them. Local conversations and the hosted draft are cleared when the assistant closes.

### Local Qwen

1. Choose **Local Qwen**. On a new PC, select **Download local AI** for the optional 2.54 GB download. Allow 3 GB of disk space plus working memory. The build PC already has the model. The EXE and source ZIP exclude the weights.
2. Choose Vulkan GPU or CPU. If the GPU driver is unavailable or memory is tight, try CPU. Type a question and press **Enter** to send it. Use **Shift+Enter** for a new line. **Ctrl+Enter** still sends. **Stop** cancels the current task. The first question checks the model file. Each turn starts its own local process, loads the model and exits when finished. There is no listening port or background model service.
3. Use **Include last exchange** for a short follow-up. The panel keeps up to 15 local turns on screen and includes only a shortened previous exchange in a follow-up. **Clear local conversation** clears the visible history and previous exchange.

MoonTerm uses the [tinyopsec Qwen3 4B Instruct 2507 abliterated GGUF](https://huggingface.co/tinyopsec/Qwen3-4B-Instruct-2507-abliterated-GGUF) at revision d36084e8fa75d47e74dc9b26240394e3f74a5098 and the Windows x64 Vulkan release of [llama.cpp b13171](https://github.com/ggml-org/llama.cpp/releases/tag/b13171). This is a community modification of Qwen. Output may be wrong or unsafe. The Q4_K_M model is 2,497,279,520 bytes. The model, runtime archive and individual runtime components have pinned SHA-256 digests. Setup uses a staging folder and leaves existing installations intact. The optional files are under **%LOCALAPPDATA%\MoonTerm\ai\qwen3-4b-2507**. To free space, close MoonTerm and remove only this model folder.

### Web reader and notebook

Open **Web reader**, enter a public HTTPS article or documentation page and choose **Read page**. Optionally follow up to two links on that same site. The reader checks robots.txt, requires a public IPv4 address and skips other origins, login information, custom ports and query strings. It accepts static text and HTML up to 2 MiB. Some sites require JavaScript or block readers. No background crawling, cookies or scripts are used.

Review the extracted text, then choose **Save page**. Reread the same URL and choose **Update saved page** to replace a saved copy. You can also type your own note in **Notebook**. The limit is 100 sources with up to 12,000 characters each. Notes are protected for your Windows account. **Forget** removes a source from the notebook. Clear the current local conversation as well to discard any excerpts already in that conversation.

For local questions, select **Match question** to retrieve up to three short excerpts by keyword, select a specific source or choose **No sources**. Expand a numbered source to see what Qwen received. This is local retrieval. Model weights stay fixed. No saved material is automatically shared with Crowbot.

### Crowbot accounts and credits

1. Choose **Crowbot → Account & top up** to open [Crowbot’s own site](https://chat.crowbot.sh/). Create or sign in to your account, keep your account number private and use **Top up** there to fund it. See the [Crowbot quickstart](https://crowbot.sh/docs/quickstart). Crowbot handles checkout, the balance and billing.
2. Choose **Load models** to see the public list and current input and output rates per million tokens. This works without an account. Select a model and an output limit. Prices can change and the output limit leaves input costs separate.
3. Paste a dedicated API key into the masked field. **Remember for this EXE and Windows user** starts checked. Press **Enter** or click **Save key**. Leaving the field, using the key or closing the assistant also saves it while checked. To use a key just for this panel, uncheck Remember before entering it.
4. Look for **Saved for this EXE and Windows user**. The key is protected with Windows DPAPI in the local database. MoonTerm looks it up by the full path of the EXE. Replacing the EXE in place keeps the same lookup. A renamed or moved copy needs its own key. Use **Forget key** before moving the EXE to remove the old entry. Forgetting a key locally does not revoke it at Crowbot.
5. **Check balance** requests the balance from Crowbot. **Change key** replaces the saved key. **Clear** clears the draft, response, balance and any unsaved key. Use **Forget key** to remove a saved key.
6. Type a separate question. Press **Enter** or choose **Review hosted request**, verify the prompt and model, then choose **Send to Crowbot** to authorize a potentially billable request. Use **Shift+Enter** for a new line. Editing the prompt, key, model or token limit cancels a pending review. Requests include standard assistant instructions and that single question. A request that has left the PC can still be billed if you stop waiting. There is no automatic paid retry or provider fallback.

The [Crowbot API](https://crowbot.sh/docs/api) integration uses the public model list at **api.crowbot.sh/v1/models**, an authenticated balance check at **api.crowbot.sh/api/me**, and non-streamed text replies at **api.crowbot.sh/v1/chat/completions**. Requests go directly to the provider. The panel displays token use and updated balance when supplied by the service.

## Import saved profiles

Choose **Import profiles** in the sidebar or press **Ctrl+Shift+U**.

1. Click the client you use, or **Scan all apps**. **Found on PC** means a source is available in a standard location for your Windows account. The initial check does not read the saved sessions. Click an app with results to deselect its sessions. Click again to select its ready sessions. Your edits stay in the preview.
2. If a portable copy is missing, choose **Scan folder or drive**. Pick MobaXterm, PuTTY, KiTTY or all three. Select a local drive, browse to a folder or paste a path. Choose **Start scan** to include subfolders. **Stop scan** discards the unfinished search and keeps the previous preview. Use **Browse** on the main panel to open one specific export.
3. Choose **Select all** to include every row across filters, or use the checkbox above the list to select only visible rows. **Rename conflicts** adds a number to duplicate names without changing your library. **Select ready** keeps only sessions ready to import and leaves PPK references unchecked. **Edit selected** sets a common group, username or login method. A blank username is allowed. **Ask on open** means the login field gets focus before any connection.
4. Review the number selected and choose **Import all** or **Import selected**. MoonTerm saves the batch together without connecting. **Clear** resets the preview. **Cancel** leaves the library unchanged.

Use **Expand list** to hide the sources, **Show sources** to bring them back, or **Needs review** to see warnings. Use the pencil to edit one entry. Search matches the client, name, host, username, group and key path. Filtering keeps the selections you've made.

### Where the sessions come from

| Source | How to bring sessions over | Supported settings |
| --- | --- | --- |
| MobaXterm | Choose **MobaXterm** to check MobaXterm.ini in standard locations and .mxtsessions / .moba files in Documents\MobaXterm. For custom folders, browse to the INI or a session export | SSH bookmarks, folders, port, login name, compression, file browser mode and key path. Select **Map MobaXterm drive** when reviewing a portable drive placeholder and supply its actual drive letter |
| PuTTY | Click **PuTTY** for this Windows user's saved sessions, or select an exported .reg file | SSH, raw TCP, Telnet and supported serial settings, including speed, stop bits, parity, flow control and data bits |
| KiTTY | Choose **KiTTY** for registry sessions and KiTTY\Sessions in local or roaming app data. Browse for other portable files or a .reg export | Same protocol set as PuTTY. Uses the group or folder when available |
| WinSCP | Choose **WinSCP** for registry sites and standard WinSCP.ini locations. Browse for a different INI file | SFTP sites, including absolute starting folders. Other file transfer protocols are skipped |
| OpenSSH | Choose **OpenSSH** for %USERPROFILE%\.ssh\config or browse to a local config with explicit Host aliases | Address, port, username, first identity path, address family, timeout, compression and keepalives. Simple universal defaults are included |

Portable searches recognize MobaXterm.ini, MobaXterm_*.ini, .mxtsessions and .moba exports, PuTTY or KiTTY named .reg files, sessions.reg in those apps' folders and KiTTY session files under a recognizable Sessions folder. A portable program alone has no settings to import. If your export has a different name, choose it directly with **Browse**. The registry reader treats .reg files as text and never applies them to Windows.

Choose the narrowest folder you can. Local searches skip links, offline files, network drives and selected system, key and build folders. Each preview holds up to 1,000 profiles. The maximum file size is 8 MiB. Standard discovery allows up to 32 MiB per client. A portable search stops at 64 MiB of candidate files, 2,000 candidates, 150,000 folders or 2 million entries, and skips folders deeper than 64 levels. If a limit is reached, choose a smaller folder.

### Set up imported logins

1. Open **Logins** next to **Import profiles** in the sidebar. You can also use **Session actions → Edit login** on a single profile. Existing imports work without another scan.
2. Select sessions individually, or filter by name, address or group and choose **Select visible**. **Missing username** narrows the list to sessions that still need one. MoonTerm fills only empty usernames unless **Replace existing usernames** is checked. An individual edit starts with that option selected.
3. Choose **Password** under **Sign-in method** if you normally type a password. Check the selection count and any warnings, then choose **Update logins**. Existing tabs stay as they are. Open the updated session from the sidebar.
4. Enter the password in the connection form. **Remember on this PC** is optional. With that option on, **Save session** saves it offline. **Connect** waits for successful SFTP sign-in on combined and file-only sessions. In terminal-only mode, it saves after host-key approval and before starting OpenSSH. Verify the first fingerprint independently. A lock beside the session indicates a saved password. A login error can mean a previously entered password needs correction.
5. Open the session and choose **Password** to use its saved password. For a different login choose **Session actions → Show sign-in**. Type a different password to use it once, or select **Update saved password** to keep the replacement. **Forget password** removes the stored copy and clears automatic password saving on that profile. These actions only affect MoonTerm. They do not change a server password or close existing connections.

For a single session that uses SSH agent mode, choose **Session actions → Show sign-in → Use password**. PuTTY and KiTTY sessions that explicitly use the local account can pick up your current Windows username during import. Other blank usernames remain blank. A login stored only in another application's protected vault needs to be entered in MoonTerm. Key passphrases remain temporary.

On first use, check the address, key path and SSH fingerprint before connecting. A path is a reference to an existing file. Preview does not check whether a file exists. For a PuTTY PPK, select a separately exported OpenSSH key or use the OpenSSH agent. PPK references are initially unchecked. If you keep a PPK reference, MoonTerm requires a compatible key before it can connect. Choose **Ask for password when connecting** to enter it in the connection form.

**Excluded from imports.** Passwords, passphrases, private key contents, agent credentials, saved trust decisions, macros and startup commands are excluded. MoonTerm does not decrypt vaults or follow Include files. Recognized gateways and proxy routes are skipped. Conditional OpenSSH settings and client-specific templates may be incomplete. Review inherited settings and routing separately before connecting. Keep the original exports private because they can contain data MoonTerm ignores.

See the [MobaXterm guide](https://mobaxterm.mobatek.net/documentation.html), [community bookmark format notes](https://gist.github.com/Ruzgfpegk/ab597838e4abbe8de30d7224afd062ea), [PuTTY FAQ](https://www.chiark.greenend.org.uk/~sgtatham/putty/faq.html), [PuTTYgen export options](https://www.puttyssh.org/0.70/htmldoc/Chapter8.html), [KiTTY configuration notes](https://www.itagaki.eek.jp/docs/KiTTY/kitty_settings.html), [WinSCP settings](https://winscp.net/eng/docs/rawsettings) and [OpenSSH client configuration](https://man.openbsd.org/ssh_config) for format and client details.

## Settings

Open **Settings** in the sidebar, select the gear on the top bar or press **Ctrl+,**. Search across all 39 controls. A dot marks changed settings. **Reset this section** changes only the fields in that section. Choose **Save settings** to commit pending changes, or **Cancel** to discard them. The theme gallery and ClamAV screens save their own choices separately.

| Section | What you can change | When changes take effect |
| --- | --- | --- |
| Workspace | Theme, density, Moonrise or Northern lights artwork, minimal header, launch layout, sidebar width, sidebar visibility and motion | Appearance updates when saved. Launch choices apply on restart. Dragging the sidebar also saves the width |
| Connections | Saved session opening behavior, new tab type, SSH username and port, address family, timeout, keepalive interval, unanswered probes, compression, baud rate and local shell | Opening behavior applies when selecting a saved SSH or SFTP session. Other defaults apply to new forms |
| Terminal | Font, size, line spacing, scrollback, cursor shape and blink, ligatures, GPU rendering, right click, automatic copying, paste review and visual bell | Open terminals update when saved. Reducing scrollback can discard older output. Pastes containing line breaks, control characters or common invisible formatting marks always require review |
| Files & editor | Open the file sidebar with SSH, show hidden files, editor type size, line wrap, tab width and indentation | Sidebar and wrapping defaults apply to new sessions and documents. Display size, indentation and hidden file visibility update in open sessions |
| Monitoring | Sample interval, alert level, bits or bytes per second and chart length | Rate units and chart lengths update across MoonTerm. Sample intervals and alert thresholds initialize new sessions. Monitoring starts on request |

The **Defaults** button below the connection form opens global connection settings. Each preset adjusts timeout, keepalive interval and missed reply count together. **Standard** uses 15 seconds, 30 seconds and 3 missed replies. **Fast feedback** uses 8, 15 and 2. **Slow link** uses 45, 45 and 5. Shorter intervals can cause OpenSSH to give up sooner on a slow connection. Review the numbers before saving. Set keepalive to 0 to disable it.

## Session library and address lists

**Saved** shows profiles on this PC. **Open tabs** includes drafts, running sessions and disconnected terminals. Search either list and press Enter to open the first match. Click a group name to fold or expand it. The session menu can pin, unpin, duplicate, rename or copy a destination. A small dot next to a saved profile marks a running tab for that profile.

### Automatic login

1. Open **Saved → … → Show sign-in** and enter the account you want in **Username**. Use **Save session** to keep a username change for next time.
2. **SSH agent** is the default. Choose **Private key**, **Password** or **OpenSSH prompt** explicitly for a different method. Switching usernames clears typed passwords and automatic sign-in consent.
3. Select **Automatic login** to use this account and method when you click the saved session. Interactive prompts and keys requiring a typed passphrase need manual input. Verify the host fingerprint on first use.
4. Combined SSH and SFTP saves after SFTP signs in. Terminal-only mode saves after host approval, before OpenSSH starts. **Save session** saves offline.
5. To stop automatic sign-in, use **… → Ask before login**. This keeps the saved password and leaves open terminals alone.

A refused automatic sign-in can mark the profile **Review**. A terminal-only connection also pauses if OpenSSH exits with status 255 in its first 30 seconds. This can indicate a network problem. Check the address, account and sign-in method. To enable automatic sign-in again, reopen the profile and check **Automatic root login**. When replacing a stored password, select **Update saved password**. Editing the account, host or port clears a password still being typed.

### Sign in inside the terminal (host and port only)

An SSH session can be saved with only a host and port. Select **Password** and click **Connect** with the username field empty. MoonTerm opens the tab and prompts `login as:` and `<user>@<host>'s password:` inside the terminal. The username is echoed; the password is not. Press Ctrl+C to cancel. Type or paste the password with Ctrl+V, Ctrl+Shift+V, Shift+Insert or right-click. After a successful sign-in MoonTerm offers **Save login**; choose **Not now** to keep it unsaved. A saved login is bound to that host, port, username and server key, and is available when you choose **Password**.

### Saved login encryption

Saved logins use two layers of encryption. Each login is encrypted with AES-256-GCM using a fresh random key and nonce. That key is wrapped with a per-user RSA-3072 vault key, and both the vault key and the sealed login are protected with Windows DPAPI for the current Windows account only. The saved username, address and password are stored inside sealed records, so copying `workspace.sqlite3` to another account or PC does not reveal them. Earlier single-layer saved logins remain readable and are upgraded the next time the password is saved.

### Security log

The sidebar **Security log** shows access and security events: host key decisions, successful connections, refused logins and saved-login changes. The log is sealed with the same RSA, AES-GCM and DPAPI protection and is kept to the last 500 entries. **Clear log** removes it after confirmation. The log is visible only inside MoonTerm for this Windows account.

### Post-quantum key exchange

The host-key check prefers post-quantum hybrid key exchange: ML-KEM-1024 with NIST P-384 first, then ML-KEM-768 hybrids, before the classical algorithms. Servers that offer ML-KEM, such as OpenSSH 10, negotiate the post-quantum hybrid they support. The Windows OpenSSH session client decides the key exchange for the terminal itself; servers without a shared post-quantum algorithm still connect with the strongest classical algorithm they share.

### Click to sign in

Select an SSH or SFTP session from **Saved**, press Enter on a search result or choose a host in the command palette. The default **Connect when ready** uses the saved username and sign-in method. A saved password, agent or configured OpenSSH key can start a connection immediately. **OpenSSH prompt** starts interactive sign-in in the terminal. First contact still needs fingerprint approval. A changed key stops sign-in.

Opening a saved agent profile with no username or key path starts with the username and password fields visible. Choose **SSH agent** or **Private key** from Authentication if appropriate. This leaves the saved profile unchanged until you save it.

If the username or password is missing, fill in the focused field. In password mode, Enter moves from the username to the empty password field, and Enter from the password starts sign-in. Select **Remember on this PC** before connecting to keep that password. For a key that requires a passphrase, use **Session actions → Show sign-in** before connecting. Use **Sign in** on an ended terminal to review login details.

If you see **Too many authentication failures**, choose **Show sign-in** and check your username. Select **Password** or choose one **Private key**. Password mode skips public keys. With **Settings → Connections → Limit SSH agent keys** enabled, OpenSSH only offers default or configured identities. If you rely on an agent key with no matching identity configured, you can select its key file or turn this option off. The setting applies to new MoonTerm connections and leaves your agent and system configuration unchanged.

A combined session with a password, key or agent opens SFTP first and then starts the terminal after a successful sign-in. A refusal stops that attempt. Successful combined sessions still use two connections. When the server explicitly declines the SFTP subsystem, MoonTerm can continue with the terminal. If the server closes the file connection without explaining why, clear **Open SFTP with the terminal** in **Connection settings**. **OpenSSH prompt** starts only the terminal. **Retry SFTP** needs a key or agent that works without an interactive prompt. Saving a remembered password during a combined or file-only connection waits for successful file-channel sign-in. **Save session** remains available offline.

Under **Settings → Connections**, choose **Ask every time** to show the login form first or **Review connection settings** to open the full editor. Use the session's **…** menu for **Show sign-in** or **Edit connection** just once. Selecting an active or connecting session brings it into focus. Choose **Open in new tab** for a separate connection. Opening a group, restoring a layout, duplicating a session and importing profiles never sign in. Other connection types still show their settings first.

Open **Import profiles** and choose **Paste addresses** before adding files, or search **Paste session addresses** in Ctrl+K. Paste up to 100 addresses at once. Put an optional display name before the vertical bar. Supply a default username for SSH and SFTP entries without one. Blank lines and lines starting with # are ignored.

```text
Build server | ops@build.example.org:2222
Archives | sftp://ops@files.example.org/archive
Office PC | rdp://desktop.example.org
```

The preview flags invalid entries and duplicate names. Review the list and save the profiles together. A validation failure leaves the saved list unchanged. The importer accepts addresses for SSH, SFTP, TCP, Telnet, VNC and RDP. Do not include passwords or key material. SSH and SFTP profiles start with agent or default key authentication. Use **Logins** or **Session actions → Edit connection** to make changes. Saving or importing profiles never starts a connection.

The Host field also accepts an address with a protocol. For instance **sftp://ops@[::1]:2222/logs** fills in the SFTP method, user, IPv6 host, port and starting folder. Review the fields and choose Connect. If the requested folder is unavailable, MoonTerm tries the server home folder and reports the change.

## Connection health and recovery

- During setup the form shows elapsed time and the current step. Canceling an SSH host-key check stops its pending lookup. A host key mismatch still prevents sign-in.
- Press **Ctrl+Shift+I** or use the information button on an open session. **Connection details** shows elapsed time, application traffic, sign-in method, SSH fingerprint when applicable and up to 32 recent session events kept in memory. A terminal opening means the local process started. Look at the shell for authentication prompts and server feedback.
- **Measure response** uses one read-only request on the active SFTP channel. The time includes server processing. A ten-second timeout ends the check. Copying the summary explicitly copies the address, username, displayed metadata and event list to the Windows clipboard. It excludes passwords, private keys and terminal contents.
- If the SFTP process exits separately, the SSH terminal stays open. **Retry SFTP** requests a new file channel using the same verified host identity and current session authentication. It does not replay any command or resume failed transfers. Check the destination before retrying a transfer. Restart monitoring manually if needed.
- **Reconnect** or **Ctrl+Shift+R** reopens an ended session on request. An ordinary ended terminal is replaced in its current tab. If a document, command block or transfer needs the old tab, MoonTerm keeps it and opens a new one. Reconnecting does not carry over the old scrollback to the new terminal. Sessions with a saved password check the server identity again on reconnect. One-time passwords, key passphrases, interactive, local and serial sessions return to the form for review. Right-click an ended tab and choose **Edit connection** to review any profile first.
- MoonTerm does not retry failed authentication automatically. Correct the settings or credentials before asking it to reconnect.

## Personalize the workspace

Open **Themes** in the sidebar or press **Ctrl+Shift+Y**. Choose a tile to preview the workspace and terminals. **Apply theme** saves your selection and pinned favorites, and **Cancel** reverses the preview. You can search across 21 palettes, filter for light or dark colors or select **Follow Windows**. The original dark, light and high-contrast choices remain available as Moonlight, Daylight and High Contrast.

Under **Connection settings**, give individual terminals a saved color scheme. A server-specific terminal palette takes priority over the workspace palette. A distinct color can help identify a production console alongside a development console. Check the destination shown above the split pane before typing.

The **Terminal actions** menu offers zoom, copy visible text, clear scrollback, scroll to the latest output and pause typing. Zoom affects just that tab. **Pause terminal input** is a local typing and paste guard. Output continues, and Blocks, file changes and running commands can still operate. It provides no server-side access controls.

## Optional ClamAV and file checks

Press **F9** or choose **ClamAV & file checks**. The EXE includes the controls and uses separately installed Windows programs. ClamAV is optional. SHA-256 checks work independently.

1. MoonTerm looks for **clamscan.exe** and **freshclam.exe** under **%ProgramFiles%\\ClamAV**. If the scanner is missing, choose **Install with WinGet**, review the command and click **Start installer**. Windows handles the interactive installation. Use the default x64 installation directory. The install request uses the exact **Cisco.ClamAV** package in the winget source and skips upgrades. If WinGet is unavailable, use **Official downloads** to open the [Windows installer page](https://www.clamav.net/downloads), or copy its URL with the adjacent button. Click the refresh button after installation.
2. Choose **Get signatures** or **Update signatures**, check the destination and confirm. MoonTerm runs FreshClam once with a temporary update configuration. It passes the installed ClamAV certificate folder to FreshClam and ClamScan when the bundled clamav.crt exists. **Database details** shows that location. This avoids an incorrect default of C:\ClamAV\certs on Windows without changing trust settings. If the standard installation already contains main or daily definitions, MoonTerm uses its database directory, including custom signatures. Otherwise it uses **%LOCALAPPDATA%\\MoonTerm\\clamav\\database**. An administrator-managed database may need updates by its existing updater. The client requests no elevation for updates. It leaves your permanent ClamAV configuration intact.
3. Pick **File** or browse to a **Folder**. You can also paste an absolute drive path. For a folder, tick **Folder** and confirm the recursive scan. **Scan with ClamAV** runs on this PC in the background. **Recent checks** lets you cancel the current scan or review reports. The client keeps reports in memory. It never requests removal, repair or quarantine.
4. In the remote file pane use a file's **Scan or checksum** menu item. For a scan, MoonTerm reads the file over SFTP into a temporary copy under your local profile. The app removes that copy after the check. A crash can leave a partial copy on disk. No scanner is installed on the remote host. In the local file pane select a file or folder and click **Scan / SHA-256**.
5. For individual files choose **SHA-256**. In **Report**, copy the digest or paste a trusted expected value to compare. A remote checksum reads the file over SFTP without writing a local copy. Matching hashes establish equality with the supplied digest. They say nothing about who published it.
6. You can enable checks before uploads or before saving downloads independently. Both start off. Uploads check the local source before sending it. Downloads check a temporary file before renaming it to the final name. Detections, unavailable engines, stale definitions, errors, unsupported content and incomplete results can stop a checked transfer. The source stays intact. These switches apply to the SFTP transfer buttons. The editor, previews, Blocks and programs running in a terminal have separate behavior.

**Limits.** Single-file scans have a 256 MiB limit. The ClamAV configuration requests alerts on encrypted content or exceeded scan limits and rejects definitions more than seven days old. One scan runs at a time to limit memory use. Loading signatures can take several seconds. Single-file scans time out after ten minutes and folder scans after two hours. Folder results cover the content ClamAV could examine. A result of **No detections** cannot guarantee safety. No daemon, background update schedule, network listener or automatic remediation is configured.

For more detail see the [ClamAV scanning guide](https://docs.clamav.net/manual/Usage/Scanning.html), [signature management guide](https://docs.clamav.net/manual/Usage/SignatureManagement.html) and [WinGet installation options](https://learn.microsoft.com/en-us/windows/package-manager/winget/install).

## See this PC

Press **F7** or click **This PC** in the top bar. The dashboard works without opening a remote session. Click **Back to tabs** or press **Esc** to return to your workspace. **F8** switches to server monitoring.

- **Overview** shows incoming and outgoing speed alongside CPU, memory and the first fixed drive. The initial rate needs two readings. The total counts bytes observed while this view is open and sampling. The default uses connected physical adapters when available. Select an individual adapter to inspect a virtual network, VPN or Wi-Fi connection separately. Adapter line rates and current traffic are shown separately.
- **Apps & connections** groups Windows socket entries by executable name. Choose **Inspect** to see matching entries and filter by app, process ID, port, address, TCP or UDP, or IP version. **Connected** counts established TCP connections. **Listening** indicates a local port waiting for connections. TCP direction is an estimate based on connection state and whether the same process has a matching listener. **Local** marks loopback. UDP shows bound local ports. Windows may omit an app name or release a process ID between readings. Views are capped at 8,192 entries and indicate any missing tables.
- **Network adapters** shows link speed, status, errors, dropped packets and total counters. **Show IPs** reveals local addresses, gateways, DNS servers, hardware addresses and the PC name. Choose **Hide IPs** before sharing your screen. App names and ports remain visible. This switch resets when reopening the view.
- **PC specs** displays the Windows edition and build, processor, logical processor count, memory, active display adapters, motherboard information and local fixed drive space when Windows provides them.
- **History** shows the latest 180 observations in memory. Switch between adapter changes, changes in active TCP counts per app, and pause or resume events. Average and peak speeds are based on the chart samples for the adapters selected in Overview. **Clear history** clears the event list. Leaving This PC clears both the samples and the event list.

The normal refresh interval is one second for live counters. Choose 1, 2, 5 or 10 seconds. App connections update at most every two seconds and hardware details every 30 seconds. **Pause** freezes local readings. Leaving This PC stops its polling and clears its in-memory view. Existing server monitors have their own pause controls.

All PC metrics are read locally. The charts include local network traffic and show adapter rates. Socket counts do not measure per-app bandwidth. Windows can count traffic at several adapters, and a short-lived connection can occur between samples. This is a view of this Windows PC. It cannot see all traffic between other devices on your router. There is no packet capture, port scan, DNS lookup of remote addresses, firewall control or traffic blocking.

The native Windows readers use [GetAdaptersAddresses](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getadaptersaddresses), [TCP connection tables](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedtcptable), [UDP endpoint tables](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getextendedudptable) and [system CPU counters](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getsystemtimes).

## Monitor your Linux servers

1. Open one or more sessions using **SSH** with SFTP enabled, or **SFTP** on its own. Choose **Monitor** on a session to start sampling that host. Press **F8** for the comparison dashboard. **Monitor all** starts the visible, connected SFTP sessions. Filter by name, address, group or protocol to limit the selection. This action never opens a saved session.
2. Select a row to inspect it. Sort by name, CPU, RAM, disk use or either traffic direction. Choose **Alerts first** to surface high usage, errors and stale readings. **Open** focuses its tab and **Clone** opens a disconnected copy without a password. **Back to tabs** or **F8** returns to the workspace. Monitoring continues while a session stays connected. Choose **Pause** or **Pause all** to stop collecting new samples.
3. **Server traffic** shows receive and transmit rates, cumulative totals, packets, errors and drops from Linux interface counters. Use the interface dropdown to isolate an adapter. The aggregate excludes loopback. A packet may travel across several virtual interfaces. Server totals may therefore include the same traffic more than once.
4. **Connections** reads the selected host’s TCP and UDP tables, including IPv6, local and peer endpoints, socket state, user ID and queue sizes. Search for an IP, port or UID, filter by protocol and state, or copy filtered rows. New endpoint and state combinations are highlighted for one sample. A state change can count as both an arrival and a departure. The switch at the bottom changes Linux address decoding for a big-endian server.
5. **Session I/O** shows MoonTerm’s terminal, file-transfer and command-block payloads. This includes local console output and excludes SSH framing, monitoring reads and file previews. These numbers describe the app's activity. The separate server counters include other applications and users visible in the server’s network namespace.
6. Pick a sampling interval of 2, 5, 10 or 30 seconds. CPU and network rates need two readings. The plot defaults to 60 samples. Settings offers 30, 60, 90 or 120 samples. Enable a resource alert at 70, 80, 90 or 95 percent to see an in-app warning after two consecutive CPU, memory or root disk readings reach the selected threshold. Alerts start off and apply to that session.

7. Open **Resources** for CPU, RAM, root storage, load, swap and inode history. Hover over a graph to inspect earlier values. Peaks cover the visible sample window. Logical CPU bars compare consecutive readings by Linux CPU number, with up to 512 processors displayed. **Copy samples** puts the displayed measurements, socket totals and network rates on the clipboard as tab-separated text with UTC timestamps. Missing data has blank cells.
8. **Event history** combines monitoring starts, pauses, alerts, recoveries and failures for filtered tabs. Select **Alerts only** to hide routine events. Click an event to inspect its session. Each tab keeps its latest 80 events in memory. The combined list shows the 160 most recent matches.

Monitoring reads fixed files under **/proc** and requests filesystem statistics for **/** over the existing SFTP connection. It never runs a remote command or installs an agent. A restricted or non-Linux account may have no usable counters. The disk and inode display requires the SFTP statvfs extension. The socket total includes kernel socket families beyond TCP and UDP. The detailed tables are read only while the Connections subview is selected. Each has a 1 MiB read cap, with up to 3,000 rows displayed across all four tables and 70 rows per page. Short-lived connections can fall between samples. No packet contents are collected. Monitoring history stays in memory until the tab closes.

## Connection modes

| Choice | Behavior |
| --- | --- |
| SSH | Open a terminal plus SFTP. Under Connection settings, clear **Open SFTP with the terminal** for a shell-only session. |
| SFTP | Open dual-pane files without starting a terminal. This mode supports the SSH agent, a key file or password. |
| Serial | Refresh detected COM ports or enter one by name. Set a preset or custom speed from 50 to 4,000,000 baud, 5–8 data bits, 1 or 2 stop bits, parity and flow control. The device and driver determine which combinations work. |
| Telnet | Open a text terminal with basic option negotiation, terminal type and window resizing. |
| TCP | Open a raw TCP text terminal to a single host and port. |
| Local | Start Windows PowerShell, Command Prompt or the default WSL distribution if installed. |
| VNC | Control a VNC desktop in a MoonTerm tab. Use **Fit**, **View only** or **Ctrl+Alt+Del** on its toolbar. |
| RDP | Launch Windows Remote Desktop in a separate window, full screen or across monitors. Windows handles sign-in and owns that window. RDP is outside MoonTerm’s live session list. |

Choose **New session → VNC** and enter the server address and TCP port, or paste `vnc://desktop.example.org:5901`. The default port is 5900. Choose **Open VNC**. If requested, enter credentials in the tab. Saved profiles retain the address and port. VNC credentials are temporary. Use a trusted network or a separately configured SSH tunnel because VNC traffic may be unencrypted. MoonTerm uses [noVNC 1.7.0](https://github.com/novnc/noVNC/tree/v1.7.0) over a direct TCP connection. Servers requiring unsupported security modes or interactive certificate verification will disconnect.

Serial, Telnet and TCP settings include CR, LF or CR+LF for Enter, DEL or BS for Backspace, and optional local echo. Telnet and raw TCP are unencrypted. Avoid sending sensitive data. Opening a serial port can reset some devices. **Baud** changes the speed of the open port and reads the applied speed back from the driver. Saved profiles are unchanged by a live speed adjustment.

SSH settings include IPv4 or IPv6 preference, connection timeout, keepalive interval, missed reply limit, compression, terminal type and an absolute starting folder for SFTP. Host discovery has a separate timeout capped at 20 seconds. SSH and SFTP accept addresses such as **user@host:2222** and **ssh://user@[::1]:2222**. The client supports direct hosts. Profile restoration never starts an SSH connection or opens a serial port.

## First SSH connection

1. Enter a directly reachable hostname or IP address, port and username. The default port is 22.
2. Choose **SSH agent** for your agent or default OpenSSH identity, **Private key** for an OpenSSH key file, or **Password**. The folder button opens an in-app key browser. PuTTY PPK keys need conversion to OpenSSH format. **OpenSSH prompt** enables interactive sign-in in the terminal. Its separate SFTP and Blocks connections need noninteractive credentials.
3. **Save session** stores the profile, including the key path when applicable. Set a display name, group and optional pin. A group’s open button stages its members in disconnected tabs. When **Remember on this PC** is selected, the password goes into a separate protected record for the session.
4. Select **Connect**. Verify the first SHA-256 fingerprint against an independent trusted source. MoonTerm refuses a changed key and shows both fingerprints. **Host keys** displays app pins and the current user's OpenSSH records. OpenSSH files do not supply first-seen dates. Removing an app pin leaves those files alone.
5. Use **Terminal** for interactive work. **Blocks** runs each command in a separate SSH process with its own working directory, output, exit status and timing. Ctrl+Enter runs a block. Only commands entered in Blocks are recorded as blocks. Output stays in memory. Each stream has a 1 MiB display cap and each block has a five-minute timeout. Closing the local channel does not guarantee a remote job stopped.

A regular session opens separate SSH and SFTP connections. A server can count two authentication attempts. Check your credentials before connecting. MoonTerm uses a separate SSH handshake to verify the server's identity before sign-in. It honors the selected address family and the 3–120 second timeout. It asks for a public key without sending login credentials, then Windows OpenSSH checks the approved key on the actual connection. Direct network access to the address and port is required. A host reachable only through a jump chain or a configuration alias may fail this step.

If a connection fails before fingerprint verification, check the exact host and port from the working session and choose **Automatic** under **Connection settings → Address family**. A refused connection, an address lookup failure or a key exchange failure all happen before login. Re-entering a password cannot fix those errors. If the fingerprint changes, stop and confirm the change with the server administrator. Forgetting a MoonTerm host key also removes stored passwords for that endpoint and turns off automatic password saving on those profiles.

## Files and permissions

Select **All** for all item types and use the eye to include names starting with a dot. The server still decides which paths your account can open.

If opening a file or folder shows **Access denied**, check the path, owner and mode. When owner permissions are missing, **Apply and retry** asks the SFTP server to add owner read for a file or owner read and traversal for a folder. The change applies to one item. It does not grant access to a different account or change the contents of a folder. MoonTerm verifies the new mode before trying again.

If the server refuses, **Copy access request** puts the account and path on your clipboard for you to share with the administrator. Nothing is sent automatically. For other changes use the item's **Permissions** editor.

The left **Files** pane is the server. The bookmark icon stores folders per host, port and username in the protected workspace. It also shows the 12 most recently visited folders in this session. The sort button orders by name, size or last modification. Select the same option again to reverse the sort. Double-click a directory to browse, or a regular file to view. Select a file and choose the pencil to edit. Right-click or open the row menu for properties, permissions, download, rename, path copy and deletion. There is no recursive deletion.

Use **Files** beside **Blocks** to see the local folder next to the remote listing. Set the local folder before downloading. Double-click a local file to stage an upload. Both directions show a confirmation, transfer progress and cancellation. Duplicate names are refused. Uploads use a private temporary file and a final rename. If a connection fails, a hidden .moonterm-*.tmp file can remain.

- Text editing supports UTF-8 up to 4 MiB, preserves BOM and LF or CRLF, and opens mixed line endings read-only. Ctrl+F finds text. Ctrl+S reviews a save.
- The viewer handles PNG, JPEG, GIF and WebP up to 12 MiB. Binary previews show the first 4 KiB in hex. Download larger files for local inspection.
- A save verifies the staged content and checks the source hash before POSIX rename. The directory must be writable and the server must support the rename extension. Owner and group must match. The editor preserves ordinary Unix mode bits and refuses special mode bits. Replacement can change ACLs, extended attributes or hard links. The comparison and rename are separate operations.
- **Permissions** edits owner, group and other read/write/execute bits. Review the old and new octal modes before applying. It affects one item. Changing permissions or editing server configuration can interrupt access.

## Check an SSH terminal

After signing in, wait at an empty Linux shell prompt. Open **Terminal actions (…) → Check terminal → Run check**. Enable automatic or manual Linux suggestions in Terminal settings if the action is missing. This replaces your Windows clipboard with a temporary marker.

Leave the pane idle while MoonTerm types `ls`, verifies the suggestion and places `ls -la` plus the marker on the line. The check selects only the marker, copies it through the same code as a terminal selection and compares the clipboard with the marker. It uses Backspace to clear its own text, never Enter. A status bar reports the result. If the check stops because your prompt or focus changed, inspect the unfinished line before continuing. Use only an empty shell prompt, outside editors or interactive applications.

## Copying terminal output

Drag across the text you need and press **Ctrl+C**, **Ctrl+Shift+C** or **Ctrl+Insert**. The default right-click action copies a selection and pastes when nothing is selected. **Ctrl+C** without a selection still sends the normal interrupt. Press **Ctrl+Shift+A** to select the entire scrollback. Copy stays available after disconnect.

The toolbar Copy button uses selected text when available and otherwise copies the visible terminal, combining soft-wrapped rows. **Terminal actions → Copy visible terminal** always takes the screen. If Windows is briefly busy, MoonTerm retries up to twice and leaves your selection intact if the write fails. Turn on **Settings → Terminal → Copy on selection** to copy automatically when the drag ends. Be mindful of sensitive output and your Windows clipboard history. Multiline and control-character pastes require confirmation.

## Linux command suggestions

Type `ls` at the end of an SSH shell prompt to see examples such as `ls -la` for hidden files and `ls -lh` for readable sizes. **Ctrl+Space** expands the list. Use **↑** and **↓** in the expanded list, then press **→** or click a row to insert only the missing text. Check the result and press **Enter** yourself. **Esc** hides hints and **Tab** continues to use the shell's own completion. **Settings → Terminal → Linux command suggestions** offers **As I type**, **Ctrl+Space only**, and **Off**.

The built-in list covers 171 command names and 177 options or examples. It works offline from the visible text echoed at the end of an ordinary single-line prompt. It collects no history and makes no AI calls. Hints stay out of alternate-screen applications, hidden password entry and wrapped lines. Custom prompts, paths, aliases and complex syntax may require the shell's own **Tab** completion.

To include more names in a combined SSH and SFTP tab, select **Terminal actions → Load server command names** and confirm. MoonTerm lists the bin and sbin directories under /, /usr and /usr/local through the active file connection. Eligible plain names from executable files and links stay in memory for this tab. No program runs and no file contents are read. The result depends on directory permissions and may differ from the commands available in your shell. Choose **Clear server command names** to remove them or disconnect.

## Keyboard and layouts

| Shortcut | Action |
| --- | --- |
| Ctrl+, | Open Settings |
| Ctrl+Shift+Space | Workspace layouts |
| Ctrl+Shift+Enter | Pop out or return to the workspace |
| Ctrl+Shift+minus | Minimize the active session tab |
| Ctrl+Shift+I | Inspect the current connection |
| Ctrl+Shift+U | Import saved profiles |
| Ctrl+Shift+R | Reconnect an ended session or review sign-in |
| F6 | Local Qwen, Crowbot, Web reader and Notebook |
| F7 | Toggle This PC, live local activity and specifications |
| F8 | Toggle Connections and Linux monitoring |
| F9 | ClamAV, scan history and checksums |
| Ctrl+Shift+Y | Theme gallery |
| Ctrl+Shift+L | Pause or resume typing in the active terminal |
| Ctrl+plus / Ctrl+minus / Ctrl+0 | Zoom the focused terminal or reset zoom |
| Ctrl+Shift+T | Duplicate a profile in a disconnected tab |
| Ctrl+Shift+G | Tile the active tab with up to three others |
| Ctrl+click a tab | Add or remove it from the tiled layout |
| Ctrl+Shift+M | Expand or restore the focused pane |
| Ctrl+1 through Ctrl+9 | Jump to a numbered tab |
| Ctrl+K | Find an action, host, snippet, file or pane |
| Ctrl+Shift+N / Ctrl+Shift+W | Open or close a session tab |
| Ctrl+Tab | Cycle session tabs |
| Ctrl+Shift+D | Split into two panes |
| Ctrl+Shift+B | Toggle the sidebar |
| Ctrl+Shift+K | Search saved sessions |
| Ctrl+Shift+J | Open Blocks |
| Ctrl+C | Copy selected text or interrupt with no selection |
| Ctrl+Shift+A | Select all terminal output |
| Ctrl+Shift+C / Ctrl+Insert | Copy selected terminal text |
| Ctrl+V / Ctrl+Shift+V / Shift+Insert | Paste in the terminal |
| Ctrl+Space / → / Esc | Show more command suggestions, insert a choice or dismiss |
| Ctrl+Shift+F | Search terminal output |
| F5 | Refresh remote files |

Drag tabs to reorder them. Right-click a tab to rename it, duplicate it or change its layout. The split menu offers side-by-side, stacked and tiled layouts. The identity strip above each pane shows the destination and live rates. Double-click a tab or use the expand icon to focus a pane and restore the arrangement. Drag a divider to adjust the proportions between 20% and 80%. A focused divider accepts arrow keys in 2% steps, or 10% with Shift. Home, Enter or a double-click centers a divider. **Balance panes** centers both. Save a named layout to keep the proportions. Under Settings, choose whether to restore the last saved layout or start fresh. Connections always start disconnected. Snippets support an optional exact host and literal {{variables}}. Check quoting before running. The palette opens expanded snippets for review.

## Data and signing

MoonTerm stores per-user data in **%LOCALAPPDATA%\MoonTerm**. When updating, replace the executable where you installed it.

| Folder or file | Purpose |
| --- | --- |
| workspace.sqlite3 | Encrypted workspace, settings, session data and vault records |
| Temp | Process temporary files, SSH host pins, incoming transfer staging and scan files |
| WebView | WebView2 profile, browser caches and local storage |
| Downloads | Initial local folder for file transfers |
| Exports | Default location for manual backup and log exports |
| ai and clamav | Optional model files and local scanner definitions |

The eye and file filters do not change access rights. Windows manages DPAPI keys outside the app. OpenSSH still reads the user's existing configuration and identities. User-selected destinations, remote files and remote temporary siblings used for safe SFTP replacement remain at their intended locations. Temporary files and exports may contain unencrypted content. Keep the folder private.

MoonTerm stores its sessions, settings, host pins, snippets, local notebook, remembered SSH passwords, remembered Crowbot keys, window geometry and layouts as DPAPI-protected values in SQLite at %LOCALAPPDATA%\MoonTerm\workspace.sqlite3. Protection is scoped to the current Windows user. Copying the EXE to another machine does not carry these records with it. A saved SSH password is matched to a profile ID, username, address, port and approved host fingerprint. An offline save binds to the verified fingerprint on first use if no pin exists. Duplicating a session with a new ID leaves the stored password behind. Editing the login, removing the session or forgetting its host pin removes the stored password. Active SSH sessions can still reuse their in-memory encrypted value until closed. Windows user protection does not isolate data from other software running as that account. A temporary OpenSSH pin file contains the public host key with a salted OpenSSH host hash so that password prompts can show the real hostname. OpenSSH receives secrets through an askpass helper using a DPAPI-encrypted value during an active session. User files and the WebView2 runtime profile are separate from the encrypted database. This build has no cloud sync, session recording or telemetry service. Hosted chat is optional and initiated from F6.

MoonTerm 1.10.3 is unsigned. Windows may display an unknown publisher warning. Compare the SHA-256 hash of MoonTerm.exe with SHA256SUMS.txt from the GitHub release. The signature verification script applies only to signed builds.

## Source build

The project uses Tauri 2, Rust, React and TypeScript, xterm.js with WebGL and a fallback renderer, CodeMirror, portable-pty, serialport, russh for host-key checks, russh-sftp and the Windows OpenSSH executables. Locked dependencies are in src-tauri/Cargo.lock and ui/package-lock.json.

Run **.\Build.ps1** in PowerShell 7 with a current Rust MSVC toolchain, Visual C++ build tools, Windows SDK and Node.js. **-RestoreUi** refreshes locked frontend dependencies. **-Test** runs the Rust unit tests, builds a test-only driver and runs a Python 3.11+ AsyncSSH loopback fixture before rebuilding the shipping target. The fixture uses disposable keys and files, simulated Linux counters and Unix modes, a virtual serial loop, test-only RDP argument handling and loopback TCP listeners. It also opens its own local Command Prompt for an echo and exit check. With an installed Windows ClamAV engine and current signatures, the fixture scans disposable files using the real engine. Its setup and update calls are simulated. **-SigningThumbprint** accepts a certificate in the current user's Personal store and creates a signed release. Add **-VersionedRelease** to place the output under release\1.10.3 while an older build is open. Unsigned builds leave the signed release alone.

For an additional cancellation check on a development PC with the scanner and current signatures, run the following in the project directory after building the UI and preparing the Python test environment. This test only uses the fixture build and disposable files. It checks both original files and both destination directories.

```powershell
cargo build --manifest-path src-tauri\Cargo.toml --release --locked --features fixture
.\.testenv\Scripts\python.exe -X utf8 tests\run.py --check-cancellation
cargo build --manifest-path src-tauri\Cargo.toml --release --locked
```

The **-Test** build includes workspace, portable import, remembered login, root sign-in, terminal and extended connection tests. Run **tests\run.py --check-root** with a fixture build to exercise automatic login and refusal handling against a disposable loopback service. Its simulated root username has no operating system privileges. Run **tests\run.py --check-terminal** to repeat the clipboard, command suggestions and refused sign-in tests with a loopback server and isolated test clipboard. Adding **--check-windows-clipboard** also replaces the Windows clipboard with a generated test marker and verifies the native read-back. The option is off by default. Run **tests\run.py --check-login** to repeat the password and host-key tests using disposable credentials and an Ed25519 server key. Add **--rsa** or **--ecdsa** for the other host key types. Use **--check-login --offline-save** to verify saving without connecting, duplicating a profile, declining first contact and approving a later attempt. Run **tests\run.py --check-workspace** with the fixture build to exercise docking, minimizing, native window switching, a local Command Prompt and layout restoration after restart. Run **tests\run.py --check-portable** with a fixture build to exercise selection, cancellation, name conflicts, bulk import and deferred login against a temporary folder. Use Python 3.11 or newer. Run **tests\run.py --check-pc** with a fixture build to exercise just the local dashboard using synthetic hardware and socket records. Run **tests\run.py --check-connections** with the same fixture build to repeat that suite separately. This starts a disposable loopback SSH server, deliberately closes its SFTP channel, confirms the terminal works and verifies manual recovery, saved preferences and session import.

For optional AI verification, run **tests\run.py --check-ai** with the fixture build and verified model directory under **ai-runtime\qwen3-4b-2507**. The driver asks a real local question, reads a public documentation site and requests the public Crowbot catalog. The test build disables real account requests. It uses an offline response for billing and completion checks. The opt-in Rust tests with **-- --include-ignored** contact public documentation, model distribution, catalog and official FreshClam endpoints. The FreshClam test requires an installed engine and existing definitions. It runs against a temporary copy of the official definitions.

## Scope

MoonTerm supports Windows connection management, in-tab VNC, local virtual machines, local and Linux monitoring, file transfers and optional text assistants. You can configure SSH port forwarding and a jump host per session. Remote LSP, multi-hop jump-chain editing, background synchronization, session recording, multiplayer and a bundled X11 server are outside this build.

