<p align="center"><img src="ui/src/logo.svg" width="64" alt=""></p>
<h1 align="center">MoonTerm</h1>
<p align="center"><strong>SSH, remote files and live server monitoring in one Windows workspace</strong></p>
<p align="center">
  <a href="https://github.com/Weedyrick/MoonTerm/releases/latest">Latest release</a> ·
  <a href="GUIDE.md">User guide</a> ·
  <a href="#update-moonterm">Update</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="TEST-RESULTS.md">Test results</a>
</p>

MoonTerm is a portable Windows x64 desktop app for people who work across several Linux servers. Open a shell and its SFTP browser together, compare traffic across tabs, or put four terminals side by side. Save the arrangement under a project name and return to it later. Restoring a workspace opens the tabs disconnected.

## What's new in 1.10.2

- [ZapX servers](GUIDE.md#connect-a-zapx-server) connects to VPS, dedicated and game servers with your own personal key. Use **Manage** for live charts and confirmed power actions. VPS and game servers also support listing, creating, restoring and deleting backups.
- Terminal paste stays in the focused tab during broadcast. Pasting tabs and additional control characters requires confirmation.
- The sidebar, settings and workspace use the same version label.

- Windows builds remap local profile paths. The EXEs and portable ZIPs for versions 1.9.1 through 1.10.1 were withdrawn because they contained build paths. Their source remains available.

## Download 1.10.2

Choose the portable ZIP for the app and documentation, or download the standalone EXE. Extract ZIP files before opening them.

| Download | What you get |
| --- | --- |
| **[MoonTerm.exe](https://github.com/Weedyrick/MoonTerm/releases/download/v1.10.2/MoonTerm.exe)** | The unsigned Windows x64 application. Run it directly. |
| **[Portable ZIP](https://github.com/Weedyrick/MoonTerm/releases/download/v1.10.2/MoonTerm-1.10.2-win-x64.zip)** | The same EXE, guide, test results, dependency notices and executable checksum. |
| **[Source ZIP](https://github.com/Weedyrick/MoonTerm/releases/download/v1.10.2/MoonTerm-1.10.2-source.zip)** | The tagged source, dependency lockfiles, build scripts and tests. |

Windows needs the Microsoft Edge WebView2 Runtime. SSH and SFTP use the Windows OpenSSH Client. The optional local AI model and ClamAV engine are separate downloads.

**Verify the download.** Compare `Get-FileHash .\MoonTerm.exe -Algorithm SHA256` with [SHA256SUMS.txt](https://github.com/Weedyrick/MoonTerm/releases/download/v1.10.2/SHA256SUMS.txt). This build is unsigned. Windows may display an unknown publisher warning.

![The Connections dashboard comparing two SSH sessions, incoming and outgoing traffic, CPU, memory and disk use](docs/images/fleet.png)

*MoonTerm 1.9.0 running against an isolated test server with simulated Linux metrics.*

## Privacy

Keep your workspace database, SSH keys, API tokens, session exports and logs out of public reports. For ZapX, use a personal key with only the permissions you need. Close the ZapX panel to clear its active session. [ZapX guide](GUIDE.md#connect-a-zapx-server)

## First connection

1. Select **New session → SSH**. Enter the server address, port and username. Leave **Open SFTP with the terminal** enabled to browse files alongside the shell.
2. Choose an SSH agent, an OpenSSH key, a password or an interactive prompt. Verify the fingerprint with the server administrator before trusting a new host.
3. Use **Files** to browse and edit, or press **F8** to compare connected servers. Linux monitoring reads available `/proc` files over SFTP.
4. Save the session. Press **Ctrl+K** to find it again or **Ctrl+Shift+Space** to save the window layout.

| New connection | Four live terminals |
| --- | --- |
| [![Connection types and SSH settings](docs/images/home.png)](docs/images/home.png) | [![Four tiled SSH terminals](docs/images/four.png)](docs/images/four.png) |

## What you can do

| Area | Features |
| --- | --- |
| [Connections](GUIDE.md#connection-modes) | SSH with optional SFTP, SFTP alone, serial COM ports with live baud changes, Telnet, raw TCP, local shells and Windows Remote Desktop launch. |
| [Terminal](GUIDE.md#linux-command-suggestions) | Linux command suggestions, keyboard and mouse clipboard controls, command blocks, snippets, search and a built-in terminal check. |
| [Files](GUIDE.md#files-and-permissions) | Dual-pane transfers, previews, remote text editing, conflict checks, Unix permissions, SHA-256 comparison and optional ClamAV scans. |
| [Monitoring](GUIDE.md#monitor-your-linux-servers) | Compare network rates, CPU, RAM, load, storage, uptime and socket tables. Open **This PC** with **F7** for Windows hardware, adapters and connections. |
| [Sessions](GUIDE.md#import-saved-profiles) | Review imports from MobaXterm, PuTTY, KiTTY, WinSCP and OpenSSH. Search portable folders, resolve duplicates and edit groups in bulk. |
| [Workspace](GUIDE.md#arrange-your-tools) | Choose from 22 themes. Dock, resize, minimize or pop out tools, including the assistant. Switch between named layouts. |
| [Optional AI](GUIDE.md#use-the-ai-assistant) | **F6** opens local Qwen, a notebook, a web reader and optional hosted Crowbot chat. Review hosted requests before sending. |

## What's new in 1.10.1

- New VMs keep an encrypted disk by default. The current Windows account protects the keys. Existing unencrypted disks stay unchanged.
- Choose **Disposable** to remove a VM when it stops. **Kill** forces an immediate stop. **Destroy** removes a stopped VM and its local files after confirmation. Keep backups and ISO files outside the guest folder.
- Reopen MoonTerm to manage running guests within the same Windows session. MoonTerm does not save RAM snapshots.
- Windows 11 guest cards show the active accelerator. If needed, run `./Setup-Windows11.ps1 -EnableKvm` in PowerShell to grant and test KVM access for the default Ubuntu user.

## What's new in 1.10.0

- Local VM library with expandable disks, ISO boot and editable hardware profiles.
- Windows 11 preset with an isolated software TPM 2.0 and Microsoft-enrolled UEFI Secure Boot. See the [setup guide](GUIDE.md#windows-11-guests). Requires QEMU for Windows, Ubuntu WSL2, WSLg and the [guest runtime setup script](Setup-Windows11.ps1). These dependencies are separate from the EXE.
- VNC desktops in tabs and smoother terminal redraws for rapidly updating tools such as nload.

## What's new in 1.9.2

- **Sign in inside the terminal.** A session with only a host and port opens a `login as:` and password prompt in the tab, then offers to save the login. Ctrl+V pastes in the terminal.
- **Sealed vault.** Saved logins use AES-256-GCM with a per-user RSA-3072 key and Windows DPAPI. The saved usernames and addresses are sealed too. An optional vault passphrase locks the vault, with auto-lock after inactivity.
- **Security log.** Host key decisions, connections, failed logins and saved-login changes are recorded in a sealed log you can export.
- **Port forwarding and jump hosts.** Local (-L), remote (-R) and dynamic (-D) forwards and a ProxyJump host per session, with jump host keys pinned like the target.
- **Post-quantum handshake.** The host-key check prefers ML-KEM-1024 and ML-KEM-768 hybrid key exchange. Point the optional OpenSSH client setting at an OpenSSH 10 `ssh.exe` to use ML-KEM for the terminal session too.
- **More tools.** Encrypted backup export and import, type the saved password at a sudo prompt, server tool commands in the Blocks view, negotiated crypto details, broadcast typing and clipboard auto-clear.

## What's new in 1.9.1

- **Connection recovery.** Cancel pending SSH connections reliably. Retry a dropped SFTP channel while keeping the terminal open. Filters and sorting return when the same folder reopens.
- **File editing.** Disconnected tabs keep open documents and disable file actions. MoonTerm checks that the connection is still the same before saving.
- **Workspace.** Search across multiple session fields, filter pinned servers and switch visible panes with **Ctrl+Shift+Page Up** or **Page Down**.
- **Appearance and monitoring.** Try the Copper Dusk theme and see peak receive and transmit rates for the displayed graph samples.

[Read the guide](GUIDE.md) · [See what was tested](TEST-RESULTS.md)

## Update MoonTerm

1. Download the EXE or portable ZIP from the [latest release](https://github.com/Weedyrick/MoonTerm/releases/latest) and verify it.
2. Save any edits and finish active sessions before closing the older copy. Keep the old EXE as a backup.
3. Replace the EXE at the same path and reopen it under the same Windows account. This preserves the lookup for a saved Crowbot key. A renamed or moved EXE needs its own key.

MoonTerm keeps the WebView profile, temporary files, exports and default downloads under `%LOCALAPPDATA%\MoonTerm`. The workspace database stays at `%LOCALAPPDATA%\MoonTerm\workspace.sqlite3`. Windows DPAPI protects saved values for the current user. The EXE does not carry your profiles between computers. Imports omit passwords, private key contents and saved trust decisions. [Storage and signing details](GUIDE.md#data-and-signing)

## Build from source

Use PowerShell 7 on Windows x64 with Node.js and npm, Rust MSVC, Visual Studio C++ Build Tools and the Windows SDK. From the extracted source folder run

```powershell
.\Build.ps1 -RestoreUi
```

The unsigned development build is `src-tauri\target\release\moonterm.exe`. For the integration suite, install Python 3.11 or newer and run `.\Build.ps1 -Test`. The test application uses disposable loopback servers and a separate profile.

The client uses Tauri 2 and Rust, TypeScript, React, xterm.js and CodeMirror. [Build and test options](GUIDE.md#source-build) · [Prepare a release](RELEASING.md) · [Current limitations](GUIDE.md#scope)
