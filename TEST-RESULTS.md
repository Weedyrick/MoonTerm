# MoonTerm 1.10.3 verification

- Windows x64 release tests passed with 52 Rust tests and four optional live checks skipped. TypeScript, frontend regression tests and the UI build passed.
- The ZapX Windows fixture covered filter retention, forgetting a key, clearing a pending key on service changes, switching graph ranges, pausing and resuming, canceling actions, power controls and backups. Additional simulated panel checks covered offline refresh, stale responses, missing dates, zero readings and exhausted backup slots. No live ZapX credentials or infrastructure were used.
- Windows fixtures passed for workspace restoration, terminal input, connections and saved login handling, including refusal after a host key change. Tests used disposable data and loopback connections.
- npm audit reported no advisories. A local comparison of the Rust lockfile against RustSec advisory ranges at bc59f0e found no remaining matches after updating zip from 6.0.0 to 9.10.1. This check does not establish that the application is free of vulnerabilities.
- Microsoft Defender reported no threats in the unsigned Windows EXE. The production build opened a responsive window, initialized a disposable database and exited with code 0. Checks found no local Windows profile paths or fixture markers in the executable.

SHA-256 for MoonTerm.exe is `fd9f366d9a8b93afcf3e99aeeaec9e8ba55bf4187540b11cf6cf5830438c3a70`.

# MoonTerm 1.10.2 verification

The UI type check, production bundle and Node tests passed locally. The added tests cover ZapX session defaults, omission of extra inventory fields, paste confirmation and clipboard isolation during broadcast. A separate simulated DOM check exercised the panel with synthetic data, including rejected credentials, missing IPs, filtering and closing while loading.

The preceding development build used Rust MSVC on Windows x64. All 50 enabled Rust tests passed. Four opt-in external checks were skipped. The native test build passed `--check-zapx` using a simulated provider and `--check-terminal` using an isolated local SSH server. ZapX checks included key verification, charts, cancellation, power controls and creating, restoring and deleting backups. The connection suite also passed after isolating test window clicks. It covered dashboard navigation, saved profiles, connection defaults, SFTP recovery and reconnecting. No personal API key or live infrastructure was used.

The final unsigned 1.10.2 Windows x64 EXE passed a Microsoft Defender custom scan. Checks of the executable found no local Windows user profile paths or test driver markers. It opened a responsive MoonTerm window, initialized its isolated WebView and database and exited with code 0. Its SHA-256 digest is `544d1b55a17de4ec97f8e1ac596159fd14b6eb3e661c170113c6cfa573bad672`. The release results below are historical.

## MoonTerm 1.9.1 verification

Tested December 16, 2026 on Windows x64. The unsigned release executable reported version 1.9.1, opened a fresh isolated workspace and exited normally. Its SHA-256 digest is 5eb340d5bd6ee0b4ab022b1ce16ad3dbf2f1130fc4dba0d197a086823a38833d.

- The frontend type check, production build and frontend tests passed.
- Rust passed 35 tests. Four opt-in tests were ignored.
- The separate fixture build passed the connection and desktop suites using disposable loopback servers. Tests covered SFTP channel recovery with filters, reconnecting with open documents, offline file controls, file transfer integrity, split views, workspace restoration and 22 distinct theme IDs.
- The live ClamAV engine check was skipped. No production servers were used.

## Earlier release history

## MoonTerm 1.9.0 verification

Tested December 13, 2026 on Windows x64. The integration suite used disposable AsyncSSH, raw TCP and Telnet endpoints bound to 127.0.0.1. The SSH shell only echoed test input. Synthetic Linux files, filesystem statistics and Unix modes came from the isolated SFTP server. The integration suite used no production server, existing SSH session or attached serial device.

## 1.9.0 checks

The Windows build passed 34 offline Rust tests. Four opt-in tests for online services were skipped. The frontend tests covered 171 command names, 177 option examples, prompt filtering, clipboard ordering and failure recovery. The storage tests verified that a delayed failure cannot pause a different account or overwrite a newer choice to ask first. Forgetting a password or the associated host pin removed the stored password and withdrew automatic password saving.

### Automatic root login

The test SSH server accepts a simulated username of `root`. It has no operating system account or privileged shell. Its generated key and test password are disposable. Test profiles use an isolated database. No live root credentials or server configuration changes were involved.

The root suite opened MoonTerm eight times against the same disposable SSH service. Every successful terminal check copied a unique server banner and root prompt through the focused terminal's Copy button into an isolated test clipboard. One early test run closed the window as soon as the terminal pane appeared, before the second connection had authenticated. Waiting for the banner and prompt fixed that race. The final server counts matched exactly.

| Scenario | Expected and observed result |
| --- | --- |
| Set up an imported session | Selecting Root filled the username. Changing the username cleared a typed password. A non-root profile stayed intact. No password was saved before fingerprint approval. One SFTP login and one shell login succeeded. |
| Reopen the saved session | A double-click opened one session. Asking first retained the saved password. Explicitly resuming automatic login succeeded. Four successful logins across two combined sessions. |
| Refuse the saved password and restart | One rejected login. A second click and restart caused no further requests. A replacement password required explicit consent to store. |
| Use a key with terminal only | One successful login with the disposable key. The test confirmed the unique shell prompt. |
| Refuse the key and restart | One rejected login. Reconnect requested review. Restart kept the pause. |
| Forget a password | No login attempt. The saved password and the option to save its replacement were cleared. |

### Login, clipboard and import regression tests

Both saved-password suites passed. The regular suite covered eight successful sign-ins across password and key sessions. The offline-save variant confirmed zero login attempts when saving, followed by two approved connections after restart. Both stopped on a changed host key. The portable import check searched only a generated folder, verified cancellation and imported five profiles, four with no username.

The terminal test confirmed the exact lines received by the SSH fixture. It exercised automatic and manual suggestions, keyboard and mouse insertion, a server executable name, an option containing an equals sign and dismissing suggestions without running anything. It also verified plain-text copy via the toolbar, right-click and keyboard, retry after a busy clipboard, copy after disconnect and Ctrl+C without a selection. This run used an isolated clipboard. The earlier native Windows clipboard check is documented below.

### Connection and file checks

The extended suite recovered the SFTP channel without losing the open terminal, restored the server home folder when the selected folder did not exist and reconnected with an open document. The settings, import and synthetic PC dashboard checks passed.

The full suite scanned an isolated remote file with the installed ClamAV engine. It also verified both transfer directions and the digest of a local file. The editor detected an external write and preserved a UTF-8 byte order mark and CRLF line endings. The test server recorded a simulated file mode of 0640.

The full run verified byte-for-byte transfers, a passphrase-protected test key, two simulated Linux servers, four resizable panes, a virtual serial port with a live speed change, loopback TCP and Telnet and a local Command Prompt. It used a stub for Remote Desktop. A restart restored the split layout with zero network connections.

The first workspace run received extra text in a focused AI test draft. The automated test window now ignores physical typing during the scripted checks. The rerun passed. The draft stayed intact across three switches between windows and was absent after restart. Left and right docking, dimensions, minimized tabs, floating tools, the standalone window and two named layouts restored as expected. These test-only input controls are absent from the shipped executable.

## 1.8.1 checks

The Rust tests passed 32 offline checks with four optional online tests skipped. The frontend suite verified 171 command names and 177 examples. It also simulated a pending Windows clipboard write that failed during a paste. No old clipboard data was pasted. Subsequent writes succeeded in the correct order.

The Windows integration run used a disposable loopback SSH server and an opt-in native clipboard test. An actual Windows clipboard write and read-back matched the generated marker. The check used the terminal selection path. Cancel sent no input. The confirmed check saw the shell echo, selected the ls suggestion and erased its line without submitting a command. The WebView test also verified the keyboard shortcuts, unselected Ctrl+C and copy after disconnect with its isolated clipboard. Closing the confirmation initially caused a resize to dismiss the suggestion. Waiting for the resize before typing fixed the test.

The saved-login suite reconnected immediately after an approved password save and repeated the login after a restart. Eight expected logins completed across the combined sessions and the two single-channel key sessions. The password remained absent from the returned workspace state.

## Earlier terminal checks in 1.8.0

A separate Node test bundled the TypeScript functions and validated 171 names, 177 option examples, server-name filtering and prompt detection. It checked wrapped lines, a selection, hidden input prompts, alternate screens, text after the cursor and scrollback.

The offline Rust suite passed 32 tests including retry and exhaustion cases for a busy clipboard. Four opt-in network and updater checks were skipped.

| Check | Observed result |
| --- | --- |
| Terminal selection | In the WebView, Ctrl+Shift+A selected output. Ctrl+C, Ctrl+Insert, Ctrl+Shift+C, default right-click and a copy event returned plain text. The test also enabled copy on selection. A failed write preserved the selected text for another try. |
| Interrupt and disconnect | Without a selection, Ctrl+C reached the SSH server as an interrupt. The same shell accepted the next line. Toolbar and keyboard copy both worked with the terminal disconnected. |
| Completion | Typed l, ls and df. Expanded the list, moved between rows, dismissed, clicked and accepted with Right Arrow. The shell received the completed line only after Enter. Manual and disabled modes applied in the live tab. |
| More names | The disposable SFTP directory contained one executable, a nonexecutable file and a filename containing shell syntax. Only the plain executable name appeared. The test then cleared the names. |
| Refused SSH login | The fixture returned the too-many-authentication-failures disconnect after the first successful session. MoonTerm displayed the sign-in choices and stopped. The server counted two successful connections for the original session and one rejected connection. |
| Incomplete import | Reopening an imported session without a username reused the sign-in tab. Enter in the username field moved to the password input. |

Windows denied creation of a separate private clipboard for a native round trip. The tests used a process-local clipboard in the fixture build and exercised the same retry routine as the shipping build. No personal clipboard data was read or replaced. That earlier run left Windows clipboard writes unverified. The 1.8.1 check above covers the native clipboard.

The extended connections and full application suites also passed on 1.8.0. They covered reconnecting an ended shell, SFTP recovery while the terminal remained open, editing, transfers with real ClamAV, separate and combined sessions, simulated monitoring, four panes and restoring a layout without network connections. The saved-login test repeated the Ed25519 host-key case with disposable credentials. The prior-version checks below remain labeled with their original coverage.

## Selecting a saved session

The 1.7.1 tests used isolated Windows workspaces and a disposable SSH server. Clicking a saved password profile with no password opened a sign-in card with the correct server and port and focused the password field. Enter started host-key verification. A portable profile with no username focused the username field and Enter moved to the password field. Neither missing field caused a connection attempt.

After restarting, the workspace remained disconnected. A rapid double-click launched just one terminal and one SFTP channel. Clicking the active session again focused it. Opening a separate tab with a mismatched fingerprint stopped before authentication. An explicit review of the saved login left the password field empty and the server untouched.

The app opened a terminal-only key profile from search with Enter and an SFTP-only key profile from the command palette. The fixture initially counted public key validation calls, which can happen for both a key offer and its signed request. The final test counts the start and successful completion of each login. Six starts matched six completions across the two combined password sessions, one SSH key session and one SFTP key session. The offline save test separately verified zero logins before restarting and two after explicit approval. The settings test exercised all three opening behaviors.

The 1.7.1 Rust test run passed 30 offline tests. The four opt-in network and updater checks below were performed on 1.7.0. The remaining sections include baseline verification from 1.7.0. All integration tests below use disposable servers. No user server addresses or login details are included in this package.

## SSH host keys and saved logins

| Check | Observed result |
| --- | --- |
| SSH handshake | Ran the Windows app against three disposable SSH servers with Ed25519, RSA and ECDSA P-256 host keys on nonstandard ports. Each showed first-contact verification, opened the terminal and SFTP through Windows OpenSSH, and matched the pin after restart |
| Password setup | Imported two test MobaXterm sessions, set a common sign-in method, filled a blank username and preserved the other username. Switched from agent mode using **Use password**. The password was saved only for the opted-in profile after fingerprint review |
| Offline save | A fourth loopback test used **Save session** before any connection. A duplicate profile had no password. Rejection left the host key list empty. The test server received only the two expected authentication requests after the later explicit approval |
| Restart | The second app process received no test password. No connection started on launch. The input stayed empty. Changing the username hid the saved-login indicator. The original profile could connect after an explicit click |
| Changed key | Substituted a different saved fingerprint and retried. The app blocked the mismatch. The password tests counted two authentications for each successful terminal and SFTP pair. No extra login followed the changed key |
| Stored data | The test password and endpoint did not appear as plaintext in the SQLite file. The UI received presence information. Forgetting the password cleared both saved indicators. Unit tests covered wrong profile ID, user, host, port, sign-in method and fingerprint, plus invalidation on edits, deletion and forgetting a pin |
| Import metadata | Checked PuTTY's explicit Windows username option with a simulated account, a MobaXterm username embedded in the address, placeholders, a nonstandard port and preservation of blank values when the username is unknown |
| Error reporting | Loopback tests distinguished an address-family mismatch, a refused port and a port that returned a non-SSH response |

The automated suite uses generated passwords and synthetic imports. Its results do not establish the cause of an earlier handshake failure on another server.

## Workspace, docking and Windows controls

| Check | Observed result |
| --- | --- |
| Docking | Docked the assistant on either side, adjusted its width from the inside edge and restored it with F6. Two opposite docks left usable space in the middle. Shrinking the window moved the older tool to the bottom bar |
| Minimize | Minimized and restored the last tab, another tab and a tool. Verified the native Windows minimized state for the entire app and restored the workspace |
| Separate window | Verified the main frame was minimized, the tool window was visible and the live webview belonged to that window. Resized it and restored via the workspace button, a simulated taskbar restore and a native close request. The unsent test draft stayed in the same field |
| Live session | Opened a disposable local Command Prompt, minimized and restored its tab, switched to the separate native session window and returned to the same terminal component. Sent exit and observed normal shell termination |
| Named layouts | Saved two workspaces and switched between them with no duplicate session tabs. Selected a startup layout and changed its dock width after saving. Renamed and updated a third test layout, canceled deletion, then removed it |
| Fresh process | Reopened a new test process on the same isolated profile. Checked adjusted dock width, floating tool position and width, separate window size, minimized items and disconnected startup. The assistant input was empty |
| Storage | Verified panel settings use an independent protected database record and leave the existing layout record intact. The test database did not contain the unsent draft marker in plaintext |

These checks used one Windows desktop and a compact test size. They did not exercise changes between physical monitors with different display scaling.

## AI assistant

| Check | Observed result |
| --- | --- |
| Floating panels | Moved the assistant by its title bar, resized with all four sides and all four corners, maximized and restored with both the title bar and the button, then reopened and reset it. Tested with synthetic pointer events in the Windows WebView |
| Keyboard | Enter submitted a real local question. Ctrl+Enter submitted a follow-up. Shift+Enter and input composition events kept their native behavior. Holding Enter did not resend. Hosted Enter opened the paid review without an API call |
| Local model and runtime | Verified the installed Q4_K_M model SHA-256 as fd3761cda0340df4d970f29dd72e7ef4d7b92ee6f891a3ec0bca592d2000fb75. Checked the llama.cpp b13171 Vulkan archive and all 24 pinned components against both runtime directories, omitting the Vulkan library for CPU |
| Real local responses | Saved a fictitious fact, closed F6 and reopened it. Qwen answered with the correct fact from the matching note on the RTX 3050. Switched to CPU for a follow-up and received the right color. Canceled a third request |
| Timing | In the 1.7.0 UI run the short GPU reply took 8.0 seconds including checks and startup. The CPU follow-up took 8.2 seconds. Times depend on hardware and the question |
| Web and local memory | Read a public Rust page and two public Python documentation pages across the test runs. Saved an attributed page, reviewed it in the notebook, removed both entries and verified an empty notebook. Checked the test database for plain text note, URL and simulated key markers |
| Public Crowbot catalog | Retrieved 19 live models and displayed their rates at test time. Reviewed and canceled an unsent prompt with no API key |
| Remembered key | Saved and replaced a dummy API key using Enter and field change. Launched a second copy under a different path in the same isolated profile and confirmed it saw no saved key. Checked that the key marker was absent from the encrypted SQLite bytes, the ready response and the reopened form. Used the saved key for a simulated balance check after relaunch. Verified that Forget key clears the saved entry and memory-only use leaves no saved key |
| Simulated Crowbot account | The isolated test build uses a fake balance and completion, with real authenticated requests disabled. Verified balance formatting, review invalidation after a token limit change, reply and usage display, updated balance and state clearing on close. Verified missing confirmation and missing key rejection |
| Boundaries | Public URL validation, robots.txt rules, restricted link selection, safe handling of provider output and both distribution download endpoints passed. The desktop assistant received no automatic terminal, file, profile or server context |

The installed model was prepared separately from the EXE and used for local inference. The download endpoints were tested with byte ranges. A fresh installation using the in-app 2.54 GB download was not repeated. No Crowbot sign-up, real account balance request, deposit or paid completion was made. The test did not exercise a bank or payment provider.

## This PC

The Rust tests exercised native Windows CPU, memory, adapter, storage and address APIs. They identified the test process's own disposable TCP listener and UDP endpoint on loopback. Tests checked the shape of the results without saving the Windows details. UI fixtures use synthetic names, addresses, network activity and hardware for screenshots.

| Check | Observed result |
| --- | --- |
| Overview | Measured distinct incoming and outgoing rates and verified CPU deltas, adapter selection and pause and resume |
| Apps and addresses | Tested grouping, app selection, likely incoming and outgoing labels, IPv6 protocol filtering, UDP port search and clearing filters. PC name and addresses started hidden |
| Hardware | Verified address and MAC visibility control, two simulated drives, processor details and Windows edition |
| History | Verified initial activity, pause and resume records, filtering by category and clearing the event list |
| Navigation | Switched from This PC to Connections, returned with the toolbar button and restored the previous tab. Checked the compact view at 895 × 590 |

## Profile migration

The test source files were synthetic. The test build disables access to real PuTTY, KiTTY and WinSCP registry sessions. The shipping build contains the read-only Windows registry adapter. No real third-party sessions or key files were inspected or imported during verification.

| Check | Observed result |
| --- | --- |
| Portable search | Chose a temporary directory with the folder picker. Filtered to MobaXterm, toggled its two results off and on, canceled another search and verified that the two existing rows stayed intact. Searched all three clients, skipped both repeated sessions, renamed a conflict, cleared and reselected the full list. Imported five profiles in one action. Opening one of the four with no username focused the login field. Confirmed that the connection backend rejects missing logins |
| Search limits | The fixture restricts searches to its temporary folder. Rust tests checked app-specific candidate counts, cancellation and omission of unrelated files, keys and password markers. No real drive or private session collection was scanned |
| Client discovery | Detected five synthetic stores with no profile loaded before choosing a source. Scanned two PuTTY sessions without importing the KiTTY section. Deselecting and reselecting PuTTY kept the edited name. MobaXterm contributed five sessions from the INI and an export. Scanning all five clients produced ten unique rows. Cancel left the library empty. A later PuTTY scan saved the new session, skipped a name already in use and restored the added session on restart. The expanded list showed six entries in the compact window |
| Source formats | Combined a MobaXterm session file, UTF-16 PuTTY and KiTTY .reg export, portable KiTTY file, WinSCP INI and OpenSSH config |
| Selection and mapping | Six of nine eligible rows selected initially. Resolved a duplicate, linked an OpenSSH path, mapped a portable drive, chose password entry on connect and edited a group in bulk. Reopened all nine new profiles with the three existing ones intact |
| Omitted fields | Synthetic password and login-command markers stayed out of the preview and stored data. A proxy-dependent entry was skipped. Binary and key file markers were rejected |
| Persistence | Canceling a second preview left the saved count unchanged. Verified mapped username and path fields, COM8 at 460800 baud and an SFTP folder. Checked that imported data was absent from plaintext SQLite bytes |
| Atomic save | Duplicate names and invalid path references rejected a whole batch. Existing session data was preserved |

## Settings, session management and recovery

| Check | Observed result |
| --- | --- |
| Settings | Used Ctrl+, to search preferences. Verified that an invalid SSH port prevented saving and the slow link preset populated its values |
| Defaults | An open draft retained its initial user. A new tab used the new SSH port and username. Relaunch preserved font size, renderer, artwork, keepalive and graph window selections without connecting |
| Session import | Invalid addresses were rejected. Three valid entries saved together in one group. In-memory database tests checked rejection of duplicates, invalid ports, excess entries and non-agent authentication with no partial changes. Tested live search, collapsing and reopening the group and switching to the open tabs list |
| Address entry | Parsed a bracketed IPv6 SFTP URI and folder, then switched to SSH. The connections themselves used the loopback IPv4 fixture |
| Missing folder | A nonexistent starting path fell back to the server home directory and displayed a notice |
| Connection details | Read a real reply time for a directory request on the established SFTP connection |
| File channel failure | The server closed its SFTP channel. The original SSH shell received another line before a manual file reconnect loaded the directory |
| Reconnect | One reconnect kept the original tab with a document open. Ctrl+Shift+R on the next ended session reused its tab |
| Resizable layouts | Changed row and column percentages by keyboard, checked the resulting pane sizes, saved the layout and checked both proportions on relaunch |
| Editor | Confirmed that the default wrapping setting applied to the next document |
| Data protection | Checked that test address, user and imported group and session names were absent from the plaintext SQLite bytes |

## Themes and file checks

| Check | Observed result |
| --- | --- |
| Theme gallery | Previewed each of the 21 palettes, canceled back to Moonlight, pinned Lilac and applied it. Verified a pinned theme on relaunch |
| Terminal and SFTP | Paused and resumed terminal input, changed and reset zoom and bookmarked a remote folder |
| Checksum comparison | Matched a remote SHA-256 to an independent Python calculation. A changed value showed a mismatch. The downloaded file's digest also matched |
| Real FreshClam | Passed the installed certificate directory to the updater and tested it on an isolated copy of official definitions. ClamAV 1.5.5 verified daily 28210, main 63 and bytecode 339 were up to date. The test made no change to the system database, local custom signature files, permanent configuration or trust stores |
| ClamAV setup | Simulated a missing engine, the WinGet installer, the official download action, first signature setup and the ready state. The test build cannot launch either installer or updater |
| Real ClamAV scans | Windows ClamAV 1.5.5 scanned a temporary SFTP file copy and the local downloads folder. The scanner returned no detections. A separate cancellation was acknowledged |
| Transfer checks | Enabled both switches, scanned before uploading and before committing the download. Both reports showed no detections. Confirmed byte equality and no leftover partial download |
| Interrupted transfers | Canceled a guarded upload and a guarded download while ClamAV was running. Both source files matched their initial bytes. The destination folders had no final or temporary copies |
| Incomplete reports | Unit tests rejected missing summaries, zero scanned files, errors, skipped files, warnings and encrypted content. A simulated detection was classified separately |

The setup tests made no real installation or signature changes. The live scanner used existing definitions on benign test files. No malware samples were used. These checks establish how MoonTerm handled the reports, without testing antivirus detection rates.

## Live monitoring and sessions

| Check | Observed result |
| --- | --- |
| 34 Rust tests | Passed including three opt-in public network checks and an isolated FreshClam run. Covered AI payloads, public web reading, native PC statistics, Linux counters, socket addresses, split Telnet messages, legacy profiles, COM validation, endpoint settings, ClamAV report classification, package selection, atomic profile imports, portable search, deferred login, separate workspace storage, protected API key storage, server handshake errors, imported usernames and saved-login protection |
| Resource history | Two synthetic processors at 30% and 10%, six charts, monitored session sorting, threshold event history and alert filtering |
| Linux sampling | Two sessions showed 20% CPU, changing network rates, available memory, uptime and root disk numbers |
| Threshold alerts | A simulated 75% full filesystem crossed the 70% threshold for two consecutive samples |
| IPv4 and IPv6 | Verified a TCP peer, IPv6 listener, UID and UDP filters and a newly appearing listener |
| Large socket table | The client flagged truncated data, limited the table to 3,000 rows and opened the second of 43 pages |
| Restricted SFTP | The monitor reported unavailable counters and stopped polling. File and terminal sessions stayed open |
| Multiple sessions | Four monitoring sessions alongside a fifth terminal-only connection. Tested four visible panes, labels, live counters, expand, restore, Ctrl-click and tab number selection |
| Tab organization | Checked a pinned profile, disconnected duplication, custom tab name, drag reorder and close confirmation |
| Relaunch | The saved four-pane layout opened disconnected. No password was repopulated |
| Traffic and sockets | Both TCP test transports exchanged data. The listener received the expected line endings, plus Telnet window-size negotiation |
| Serial | A virtual COM4242 session opened at 230400 baud, changed live to 38400 and copied the new rate to a disconnected tab |
| Local terminal | A dedicated Windows Command Prompt opened, received an echo and exited |
| Remote Desktop | The test-only launcher returned the constructed arguments without starting a real RDP client |

## Existing tools

| Check | Observed result |
| --- | --- |
| System OpenSSH | Private key, encrypted key and password authentication passed |
| Connection modes | Combined SSH and SFTP, SFTP-only and SSH terminal-only opened |
| Host identity | First use required confirmation. The next connection recognized the key. A mismatched SHA-256 key was refused before authentication |
| ConPTY | Input and resize events reached the test server. Remote exit appeared in the terminal |
| Command blocks and snippets | Captured output and exit 7, expanded a scoped variable snippet without running it |
| Text, JSON, binary and image viewers | Passed |
| Editing | Preserved the UTF-8 BOM and CRLF. Rejected a conflicting save and left the other writer’s content intact |
| SFTP permissions | Read back 0640 on simulated Unix metadata |
| Dual-pane file transfer | Upload and download matched all 1,048,832 original bytes. No temporary upload file remained |
| File operations | Created, renamed and removed an empty test folder |
| Display | Inspected compact, light, dark and high-contrast modes and split layouts |
| SQLite | Test secrets, endpoint, profile and snippet names and test directory did not appear in plaintext |

## Test observations

TypeScript compilation and Rust formatting checks passed. The production Clippy run finished with seven style warnings in the existing AI, file, migration and monitoring code. There were no lint errors.

One run timed out looking for a ClamAV report while a new session tab was focused and the report panel was closed. A fresh run opened the report, checked the temporary SFTP file, scanned both transfer directions and verified the folder. The original tab switch was not reproduced. The saved-login test driver also needed to open a new session to get back from the file browser to the saved list. The corrected driver passed the three host key variants.

In the first window tests the view retained the smaller window's dimensions on return. A delayed focus event also caused the main window to return early. MoonTerm now matches the view to the destination window and verifies the main frame's actual minimized state. The subsequent tests kept the tool visible until explicitly returning to the workspace.

The original test driver selected the first tab icon to close a session. After the minimize control was added, that click minimized the tab. Both close checks now select the named Close tab button. The final suite passed the close prompts for live TCP and Telnet sessions and closed all remaining test sessions with confirmation.

An early fixture build started the test driver again when the saved profile list was read. The test launcher now runs once per process. A Windows socket reset during deliberate disconnect testing also caused the Python runner to wait during teardown. The revised runner uses selector sockets and bounded waits for its child processes. The final connection suite checked relaunch after a clean exit.

A later loopback run received Telnet window-size negotiation after the test message and before Enter. The driver initially expected uninterrupted text in the raw byte stream. It now separates the three expected Telnet control sequences, checks the CRLF-terminated payload and also checks the option responses. Regression cases cover that exact ordering, an escaped size byte and an unexpected option. The subsequent full suite passed, including restoring the split layout with no automatic connections.

## Release

ClamAV 1.5.5 scanned the finished EXE with 3,628,256 known signatures and reported one file scanned, zero detections and exit code 0. This result applies only to that scan and definition set.

The 9,423,144-byte Windows x64 shipping build excludes the test driver and simulated billing responses. Its SHA-256 is **9f9718f6e4fddd5bebd3ec2487cf71d9a0cf5eb17926fe35597d1ec125ef8828**. The signed executable opened in Windows and remained running for interactive use. The embedded Authenticode signature, PE image digest and signer matched the supplied public certificate. Windows reported an untrusted root for the self-signed publisher. Windows trust settings were left unchanged.

The suite does not test real Linux permissions or server load, hardware security keys, third-party MFA, physical serial drivers, actual Remote Desktop login, PowerShell or WSL sessions. These are local functional checks, with no claim of a security audit or feature parity with other products.

