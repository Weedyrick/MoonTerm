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

## Download 1.9.0

Sign in to GitHub with access to this private repository. Choose one download.

| Download | What you get |
| --- | --- |
| **[MoonTerm.exe](https://github.com/Weedyrick/MoonTerm/releases/download/v1.9.0/MoonTerm.exe)** | The signed Windows x64 application. Run it directly. |
| **[Portable ZIP](https://github.com/Weedyrick/MoonTerm/releases/download/v1.9.0/MoonTerm-1.9.0-win-x64.zip)** | The same EXE, guide, test results, dependency notices, public signing certificate and verification script. |
| **[Source ZIP](https://github.com/Weedyrick/MoonTerm/releases/download/v1.9.0/MoonTerm-1.9.0-source.zip)** | The tagged source, dependency lockfiles, build scripts and tests. |

Windows needs the Microsoft Edge WebView2 Runtime. SSH and SFTP use the Windows OpenSSH Client. The optional local AI model and ClamAV engine are separate downloads.

**Verify the download.** Compare `Get-FileHash .\MoonTerm.exe -Algorithm SHA256` with [SHA256SUMS.txt](https://github.com/Weedyrick/MoonTerm/releases/download/v1.9.0/SHA256SUMS.txt). The publisher uses a self-signed certificate, so Windows may show an unknown publisher. In the extracted portable ZIP, run `.\Verify-MoonTerm.ps1` with PowerShell 7 to check the signature, image digest and included certificate. Compare the fingerprint with a trusted copy. The script leaves Windows trust settings unchanged.

![The Connections dashboard comparing two SSH sessions, incoming and outgoing traffic, CPU, memory and disk use](docs/images/fleet.png)

*MoonTerm 1.9.0 running against an isolated test server with simulated Linux metrics.*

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
| [Workspace](GUIDE.md#arrange-your-tools) | Choose from 21 themes. Dock, resize, minimize or pop out tools, including the assistant. Switch between named layouts. |
| [Optional AI](GUIDE.md#use-the-ai-assistant) | **F6** opens local Qwen, a notebook, a web reader and optional hosted Crowbot chat. Review hosted requests before sending. |

## What's new in 1.9.0

- **One-click root sign-in.** Choose **Saved → … → Set up root login** on a server that already permits it. Select the sign-in method, enable **Automatic root login** and connect. A separate profile preserves an existing non-root account.
- **Pause on failure.** A rejected automatic sign-in marks the profile for review. Terminal-only sessions also pause if OpenSSH exits with status 255 in the first 30 seconds. Check the connection before trying again.
- **Saved-login controls.** Choose **Ask before root login** to keep the saved password and prompt first. Changing the host, port or username clears typed credentials. Forgetting the password turns off automatic password saving.

[Read the sign-in guide](GUIDE.md#automatic-root-login) · [See exactly what was tested](TEST-RESULTS.md)

## Update MoonTerm

1. Download the EXE or portable ZIP from the [latest private release](https://github.com/Weedyrick/MoonTerm/releases/latest) and verify it.
2. Save any edits and finish active sessions before closing the older copy. Keep the old EXE as a backup.
3. Replace the EXE at the same path and reopen it under the same Windows account. This preserves the lookup for a saved Crowbot key. A renamed or moved EXE needs its own key.

The workspace database stays at `%LOCALAPPDATA%\MoonTerm\workspace.sqlite3`. Windows DPAPI protects saved values for the current user. The EXE does not carry your profiles between computers. Imports omit passwords, private key contents and saved trust decisions. [Storage and signing details](GUIDE.md#data-and-signing)

## Build from source

Use PowerShell 7 on Windows x64 with Node.js and npm, Rust MSVC, Visual Studio C++ Build Tools and the Windows SDK. From the extracted source folder run

```powershell
.\Build.ps1 -RestoreUi
```

The unsigned development build is `src-tauri\target\release\moonterm.exe`. For the integration suite, install Python 3.11 or newer and run `.\Build.ps1 -Test`. The test application uses disposable loopback servers and a separate profile.

The client uses Tauri 2 and Rust, TypeScript, React, xterm.js and CodeMirror. [Build and test options](GUIDE.md#source-build) · [Prepare a release](RELEASING.md) · [Current limitations](GUIDE.md#scope)
