"""Run the test-only build against a disposable in-process SSH/SFTP fixture."""
import hashlib, sys, subprocess, re, shutil
import asyncio, json, os, pathlib, posixpath, secrets, stat, tempfile
import asyncssh
from asyncssh.sftp import SFTPServerHandler
# Windows lacks statvfs. Advertise it only in the in-process server and provide synthetic values.
if (b'statvfs@openssh.com', b'2') not in SFTPServerHandler._extensions:
    SFTPServerHandler._extensions += [(b'statvfs@openssh.com', b'2')]

HERE = pathlib.Path(__file__).resolve().parent
FIXTURE_EXE=HERE.parent/"src-tauri"/"target"/"release"/"moonterm.exe"
if not FIXTURE_EXE.is_file() or b"MOON_TEST" not in FIXTURE_EXE.read_bytes():
    raise SystemExit("Build MoonTerm with --features fixture before running the loopback suite.")
TMP = HERE / "tmp"
TMP.mkdir(exist_ok=True)
work = pathlib.Path(tempfile.mkdtemp(dir=TMP))
if any(flag in sys.argv for flag in ["--check-pc","--check-ai","--check-portable","--check-workspace","--check-zapx"]):
    print(work,flush=True)
    if "--check-portable" in sys.argv:
        kit=work/'Travel kit'
        for part in ['Network/KittyPortable/Sessions','Tools/MobaXterm','PuTTYPortable/Data/settings','cancel-probe']:
            (kit/part).mkdir(parents=True,exist_ok=True)
        (kit/'Tools/MobaXterm/MobaXterm.ini').write_text('[Bookmarks]\nStudio=#109#0%studio.example%22%\nOffice=#109#0%office.example%22%dev\n[Passwords]\nignored=OMITTED_TEXT\n')
        (kit/'Network/KittyPortable/Sessions/Travel').write_text('HostName\\travel.example\\\nUserName\\\\\nPassword\\OMITTED_TEXT\\\n')
        (kit/'PuTTYPortable/Data/settings/putty.reg').write_text(r"""Windows Registry Editor Version 5.00
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Console]
"HostName"="console.example"
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Office]
"HostName"="two.example"
""",encoding='utf-16')
        (kit/'export.reg').write_text('OMITTED_TEXT')
    (work/"test.json").write_text(json.dumps(dict(zapxRun="--check-zapx" in sys.argv,workspaceRun="--check-workspace" in sys.argv,pcRun="--check-pc" in sys.argv, aiRun="--check-ai" in sys.argv,portableRun="--check-portable" in sys.argv,folder=str(work))),encoding="utf8")
    proc=subprocess.Popen([str(FIXTURE_EXE)],env={**os.environ,"MOON_TEST":str(work)})
    capture=subprocess.Popen(["pwsh.exe","-NoProfile","-File",str(HERE/"capture.ps1"),str(proc.pid),str(work)],creationflags=0x08000000)
    try:
        assert proc.wait(195)==0
        assert capture.wait(12)==0
    finally:
        if proc.poll() is None: proc.kill()
        if capture.poll() is None: capture.kill()
    result=(work/"result.txt").read_text(encoding="utf8")
    print(result)
    assert result.startswith("PASS")
    if "--check-workspace" in sys.argv:
        assert b'unsent-test-draft' not in (work/'profile/workspace.sqlite3').read_bytes()
        (work/"test.json").write_text(json.dumps(dict(workspaceRestore=True,**json.loads(next(line[6:] for line in result.splitlines() if line.startswith('Frame '))))),encoding='utf8')
        proc=subprocess.Popen([str(FIXTURE_EXE)],env={**os.environ,"MOON_TEST":str(work)})
        capture=subprocess.Popen(["pwsh.exe","-NoProfile","-File",str(HERE/"capture.ps1"),str(proc.pid),str(work)],creationflags=0x08000000)
        try:
            assert proc.wait(55)==0
            assert capture.wait(12)==0
        finally:
            if proc.poll() is None: proc.kill()
            if capture.poll() is None: capture.kill()
        result=(work/'result.txt').read_text(encoding="utf8")
        print(result)
        assert result.startswith("PASS") and "Restart restored" in result
    if "--check-ai" in sys.argv:
        saved=(work/'profile/workspace.sqlite3').read_bytes()
        assert b'FIXTURE-NO-ACCOUNT' not in saved and b'ORCHID' not in saved
        other=work/"second-copy.exe"
        shutil.copyfile(FIXTURE_EXE,other)
        try:
            (work/"test.json").write_text('{"differentCopy":true}',encoding="utf8")
            subprocess.run([str(other)],env={**os.environ,"MOON_TEST":str(work)},check=True,timeout=40)
            result=(work/"result.txt").read_text(encoding="utf8")
            print(result)
            assert result.startswith("PASS") and "Different executable path" in result
        finally:
            other.unlink(missing_ok=True)
        (work/"test.json").write_text('{"keyRestore":true}',encoding="utf8")
        subprocess.run([str(FIXTURE_EXE)],env={**os.environ,"MOON_TEST":str(work)},check=True,timeout=55)
        result=(work/"result.txt").read_text(encoding="utf8")
        print(result)
        assert result.startswith("PASS") and "saved key after restart" in result
    sys.exit(0)
root = work / "sandbox"
root.mkdir()
secret = secrets.token_hex(14)
passphrase = secrets.token_hex(12)
key = asyncssh.generate_private_key("ssh-ed25519")
root_test="--check-root" in sys.argv
if root_test:
    secret += " !@#$%&*+=?Çé"
root_phase=""
login_test=root_test or "--check-login" in sys.argv
terminal_test="--check-terminal" in sys.argv
host = asyncssh.generate_private_key("ssh-rsa" if "--rsa" in sys.argv else "ecdsa-sha2-nistp256" if "--ecdsa" in sys.argv else "ssh-ed25519")
login_attempts=[]
login_successes=[]
modes = {}
auths = []
received = []
resizes = []
check_connections="--check-connections" in sys.argv
if check_connections:
    (work/'sessions.mxtsessions').write_text(r"""[Bookmarks]
SubRep=East
Cluster edge=#109#0%edge.example%2202%operator%%0%-1%NEVER_KEEP%%%%0%0%0%D:\demo\id_ed25519
West edge=#109#0%west.example%22%ops
East gateway=#109#0%east.example%22%admin%%0%0%%%%%0%0%0%D:\demo\east.ppk
North lab=#109#0%north.example%22%ops%%0%0%%%%%0%0%0%_CurrentDrive_:\keys\id
Routed=#109#0%omit.example%22%ops%%%%%jump.example
[Passwords]
ignored=NEVER_KEEP
""",encoding='utf-8')
    (work/'profiles.reg').write_text(r"""Windows Registry Editor Version 5.00
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Console%208]
"Protocol"="serial"
"SerialLine"="COM8"
"SerialSpeed"=dword:00070800
[HKEY_CURRENT_USER\Software\9bis.com\KiTTY\Sessions\Build%20server]
"HostName"="build.example"
"UserName"="builder"
"Password"="NEVER_KEEP"
""",encoding='utf-16')
    (work/'config').write_text('Host Dev-alias\n  HostName dev.example\n  User dev\n  Port 2203\n  RemoteCommand NEVER_KEEP\n')
    (work/'Portable%20lab').write_text('HostName\\tiny.example\\\nUserName\\dev\\\nPassword\\NEVER_KEEP\\\n')
    (work/'sites.ini').write_text('[Sessions\\Cold/Archive]\nHostName=archive.example\nUserName=ops\nRemoteDirectory=/srv/files\nPassword=NEVER_KEEP\n')
    locations=work/'discovery'
    for folder in ['Documents/MobaXterm','Registry','Roaming/KiTTY/Sessions','.ssh']:
        (locations/folder).mkdir(parents=True,exist_ok=True)
    (locations/'Documents/MobaXterm/MobaXterm.ini').write_bytes((work/'sessions.mxtsessions').read_bytes())
    (locations/'Documents/MobaXterm/More.mxtsessions').write_text('[Bookmarks]\nAnalytics=#109#0%example.test%22%user\n')
    (locations/'Documents/MobaXterm/Ignore.txt').write_text('[Bookmarks]\nWRONG=#109#0%example.test%22%user\n')
    (locations/'Registry/putty.reg').write_text((work/'profiles.reg').read_text(encoding='utf-16')+r"""
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Lab%20network]
"HostName"="demo.example"
"UserName"="user"
"Password"="NEVER_KEEP"
""",encoding='utf-16')
    (locations/'Roaming/KiTTY/Sessions/Portable%20lab').write_bytes((work/'Portable%20lab').read_bytes())
    (locations/'Roaming/WinSCP.ini').write_bytes((work/'sites.ini').read_bytes())
    (locations/'.ssh/config').write_bytes((work/'config').read_bytes())
test_sftp=[]
raw_data = bytearray()
telnet_data = bytearray()
# On Windows a deliberate peer reset can interrupt Proactor's socket teardown
# before it detaches the test connection. Use selector sockets plus explicitly
# owned child processes so session close and relaunch checks can always finish.
def launch(*args, **kwargs):
    return subprocess.Popen(list(args), **kwargs)

async def wait_child(proc, seconds=25):
    deadline = asyncio.get_running_loop().time() + seconds
    while proc.poll() is None:
        if asyncio.get_running_loop().time() >= deadline:
            proc.kill()
            await asyncio.to_thread(proc.wait)
            raise TimeoutError("Test child failed to exit in time")
        await asyncio.sleep(.05)
    if proc.returncode: print("child exit",hex(proc.returncode),flush=True)
    return proc.returncode

def counters():
    (root/"proc/net").mkdir(parents=True)
    (root/"proc/sys/kernel").mkdir(parents=True)
    files = {
      "sys/kernel/hostname":"lab-linux",
      "sys/kernel/osrelease":"6.8.0-fixture",
      "loadavg":"0.42 0.66 0.78 2/216 18777",
      "meminfo":"MemTotal: 8388608 kB\nMemFree: 3096576 kB\nMemAvailable: 5000000 kB\nSwapTotal: 1048576 kB\nSwapFree: 819200 kB\n",
      "net/sockstat":"sockets: used 244\nTCP: inuse 21\n",
      "net/tcp":"0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 7\n1: 0100007F:0016 0100007F:BB88 01 00000005:0000000A 00:00000000 00000000 1001 0 7\n",
      "net/tcp6":"0: 00000000000000000000000001000000:01BB 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 7\n",
      "net/udp":"0: 0100007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000 1001 0 7\n",
      "net/udp6":"header\n"
    }
    for name,content in files.items():(root/"proc"/name).write_bytes(content.encode())
    def tick(i):
        (root/"proc/uptime").write_text(f"{981287+i/2} 2718740.88\n")
        (root/"proc/stat").write_text(f"cpu  {22341+12*i} 0 {5128+i*8} {51100+80*i} 0 0 0 0\ncpu0 {13000+15*i} 0 3000 {25100+35*i}\ncpu1 {9341+5*i} 0 2128 {26000+45*i}\n")
        (root/"proc/net/dev").write_text(f"  lo: 23450 100 0 0 0 0 0 0 23450 100 0 0 0 0 0 0\n  eth0: {1278312112+i*123456+(i%11)*12739} 981001 0 2 0 0 0 0 {185001224+i*24900+(i%7)*2589} 19822 1 0 0 0 0 0\n")
    async def loop():
        i=0
        while True:
            await asyncio.sleep(.5)
            i+=1
            tick(i)
    tick(0)
    return asyncio.create_task(loop())

# A WILL/DO or a NAWS update may arrive between keystrokes. Only remove the
# three frames negotiated by this fixture. Match escaped 0xff in the four size bytes.
telnet_frames = re.compile(rb"\xff(?:\xfb\x1f|\xfd\x01|\xfa\x1f(?:[^\xff]|\xff\xff){4}\xff\xf0)")
def telnet_text(data):
    return telnet_frames.sub(b"", data)
assert telnet_text(b"loop-ping\xff\xfb\x1f\xff\xfa\x1f\x00~\x00 \xff\xf0\xff\xfd\x01\r\n")==b"loop-ping\r\n"
assert telnet_text(b"loop\xff\xfa\x1f\x00\xff\xff\x00 \xff\xf0-ping\r\n")==b"loop-ping\r\n"
assert telnet_text(b"loop-ping\xff\xfb\x01\r\n")!=b"loop-ping\r\n"

async def echo(reader,writer,mode):
    buf=telnet_data if mode else raw_data
    if mode:writer.write(bytes([255,253,31,255,251,1]))
    writer.write(b"MoonTerm loopback ready\r\n")
    try:
        while data:=await reader.read(1024):
            buf.extend(data)
            if (b"loop-ping\r\n" in telnet_text(buf) if mode else b"loop-ping\r" in buf):
                writer.write(b"loop-ok\r\n")
                await writer.drain()
    except OSError:pass
    finally:writer.close()

class Server(asyncssh.SSHServer):
    def begin_auth(self, username):
        if login_test or terminal_test: login_attempts.append(True)
        if terminal_test and len(login_attempts)>2:
            raise asyncssh.DisconnectError(2,'Too many authentication failures')
        return True
    def auth_completed(self):
        if login_test or terminal_test or check_connections: login_successes.append(self.accepted_method)
    def password_auth_supported(self):
        return True
    def public_key_auth_supported(self):
        return True
    def validate_password(self, username, password):
        if username == ("reaper" if root_phase=="tab" else "root" if root_test else "tester") and password == secret and root_phase!="refused":
            self.accepted_method='password'
            auths.append("password")
            return True
        return False
    def validate_public_key(self, username, public_key):
        if username == ("root" if root_test else "tester") and public_key == key.convert_to_public() and root_phase!="key-refused":
            self.accepted_method='key'
            auths.append("key")
            return True
        return False

class Files(asyncssh.SFTPServer):
    # Simulate Unix metadata. No real user, account or ACL is ever modified.
    def __init__(self, chan):
        super().__init__(chan,chroot=str(root))
        if check_connections: test_sftp.append(chan)
    def attributes(self, path, a):
        if not isinstance(a,asyncssh.SFTPAttrs):
            a=asyncssh.SFTPAttrs.from_local(a)
        if path.startswith(b"/proc/") and stat.S_ISREG(a.permissions):a.size=0
        a.uid=a.gid=1001
        mode=0o755 if stat.S_ISDIR(a.permissions) else 0o644
        a.permissions=stat.S_IFMT(a.permissions) | modes.get(posixpath.normpath(path),mode)
        return a
    def open(self,path,pflags,attrs):
        name=posixpath.normpath(path)
        if check_connections and name in (b'/.restricted.txt',b'/.blocked.txt') and not modes[name]&0o400:
            raise asyncssh.SFTPPermissionDenied('Permission denied')
        if path.startswith(b"/proc/") and (work/"visibility").exists() and (work/"visibility").read_text()=="off":
            raise asyncssh.SFTPPermissionDenied('Simulated restricted procfs')
        return super().open(path,pflags,attrs)
    def statvfs(self,path):
        return asyncssh.SFTPVFSAttrs(bsize=4096,frsize=4096,blocks=20971520,bfree=5242880,bavail=5142880,files=2000000,ffree=1540000,favail=1530000)
    def stat(self,path):
        return self.attributes(path,super().stat(path))
    def lstat(self,path):
        return self.attributes(path,super().lstat(path))
    async def scandir(self,path):
        if check_connections and posixpath.normpath(path)==b'/.restricted' and modes[b'/.restricted']&0o500!=0o500:
            raise asyncssh.SFTPPermissionDenied('Permission denied')
        async for entry in super().scandir(path):
            entry.attrs=self.attributes(posixpath.join(path,entry.filename),entry.attrs)
            yield entry
    def setstat(self,path,attrs):
        if check_connections and posixpath.normpath(path)==b'/.blocked.txt':
            raise asyncssh.SFTPPermissionDenied('Permission denied')
        if attrs.permissions is not None:
            modes[posixpath.normpath(path)]=attrs.permissions&0o7777
    def posix_rename(self,old,new):
        super().posix_rename(old,new)
        if old in modes:modes[new]=modes.pop(old)
    def rename(self,old,new):
        super().rename(old,new)
        if old in modes:modes[new]=modes.pop(old)

async def shell(proc):
    # A simulated PTY which only echoes input. It never starts an OS shell.
    if proc.command:
        proc.stdout.write("Block output from fixture: "+proc.command+"\n")
        proc.exit(7)
        return
    proc.stdout.write("\x1b[1;36mMoonTerm\x1b[0m  ·  Local test server\r\n")
    proc.stdout.write("Connected to an isolated SSH and SFTP workspace.\r\n\r\n")
    if root_test:
        proc.stdout.write(f"Authenticated fixture console {len(login_successes)}\r\n")
        proc.stdout.write("\x1b[32m"+proc.get_extra_info("username")+"@loopback\x1b[0m:\x1b[34m~\x1b[0m# ")
    else:
        proc.stdout.write("\x1b[32mtester@loopback\x1b[0m:\x1b[34m~\x1b[0m$ ")
    try:
        while True:
            try:
                line=await proc.stdin.readline()
            except asyncssh.BreakReceived:
                if not terminal_test:raise
                proc.channel.clear_input()
                proc.stdout.write("Fixture interrupt\r\ntester@loopback:~$ ")
                continue
            except asyncssh.TerminalSizeChanged as e:
                resizes.append((e.width,e.height))
                continue
            if not line: break
            received.append(line.strip())
            if check_connections and line.strip()=='drop-test-sftp' and test_sftp:
                test_sftp[-1].close()
            if line.strip()=='disconnect-fixture':break
            proc.stdout.write("Echo: "+line.strip()+"\r\n\x1b[32mtester@loopback\x1b[0m:\x1b[34m~\x1b[0m$ ")
    except (asyncssh.Error,ConnectionError):pass
    proc.exit(0)

async def main():
    global root_phase
    if check_connections:
        (root/'.restricted').mkdir()
        (root/'.restricted'/'inside.txt').write_text('inside')
        for filename in ['.restricted.txt','.blocked.txt']:
            (root/filename).write_text('sample')
        modes.update({b'/.restricted':0o240,b'/.restricted.txt':0o200,b'/.blocked.txt':0o200})
    print(work,flush=True)
    (work/"fixture.bin").write_bytes(bytes(range(256))*4097)
    (root/"notes.txt").write_bytes(b"\xef\xbb\xbfHello MoonTerm\r\nSecond line\r\n")
    (root/"config.json").write_text('{\n  "name": "MoonTerm",\n  "enabled": true,\n  "features": ["ssh", "sftp", "editor"]\n}\n',encoding="utf8")
    (root/"report.bin").write_bytes(b"\x00\xff\x01bin")
    (root/".hidden").write_text("hidden")
    if terminal_test:
        (root/'usr/bin').mkdir(parents=True)
        for name in ['moonfixture','moonbad&invalid','moontext']:
            (root/'usr/bin'/name).write_text('')
            if name!='moontext':modes[b"/usr/bin/"+name.encode()]=0o755
    (root/"logs").mkdir()
    (root/"scripts").mkdir()
    (root/"notes").mkdir()
    (root/"welcome.md").write_text("# Test")
    (root/"sample.png").write_bytes(__import__('base64').b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='))
    for leaf in ["key","encrypted"]:
        acl=launch("pwsh.exe","-NoProfile","-File",str(HERE/"create-key.ps1"),str(work),leaf,creationflags=0x08000000)
        assert await wait_child(acl)==0
    (work/"key").write_bytes(key.export_private_key("openssh"))
    (work/"encrypted").write_bytes(key.export_private_key("openssh",passphrase))
    (work/"downloads").mkdir()
    timer=counters()
    raw=await asyncio.start_server(lambda r,w:echo(r,w,False),'127.0.0.1',0)
    telnet=await asyncio.start_server(lambda r,w:echo(r,w,True),'127.0.0.1',0)
    async with await asyncssh.create_server(Server,"127.0.0.1",0,server_host_keys=[host],process_factory=shell,sftp_factory=Files) as listener:
        port=listener.get_port()
        if login_test:
            (work/'login.mxtsessions').write_text(f"[Bookmarks]\nImported loopback=#109#0%127.0.0.1%{port}%<default>\nExisting user=#109#0%example.invalid%22%existing\n[Passwords]\nignored=NEVER_KEEP\n",encoding="utf8")
            try:
                for phase in (["setup","restore","refused","review","key","key-refused","key-review","forget","tab","terml"] if root_test else ["setup","restore"]):
                    root_phase=phase
                    offline_save="--offline-save" in sys.argv
                    cfg=dict(loginTest=phase,offlineSave=offline_save,folder=str(work),port=port)
                    if root_test:cfg["rootTest"]=phase
                    if not offline_save: cfg["testKeyPath"]=str(work/"key")
                    if phase in ("setup","tab","terml"): cfg["secret"]=secret
                    (work/"test.json").write_text(json.dumps(cfg),encoding="utf8")
                    proc=launch(str(FIXTURE_EXE),env={**os.environ,"MOON_TEST":str(work),"MOON_PORT":str(port)})
                    capture=launch("pwsh.exe","-NoProfile","-File",str(HERE/"capture.ps1"),str(proc.pid),str(work),creationflags=0x08000000)
                    assert await wait_child(proc,90)==0
                    assert await wait_child(capture)==0
                    result=(work/"result.txt").read_text(encoding="utf8")
                    print(result,flush=True)
                    assert result.startswith("PASS")
                    data=(work/"profile"/"workspace.sqlite3").read_bytes()
                    assert all(x.encode() not in data for x in [secret,"tester","127.0.0.1","NEVER_KEEP"])
                    if root_test:
                        expected={"setup":(2,2),"restore":(6,6),"refused":(7,6),"review":(7,6),"key":(8,7),"key-refused":(9,7),"key-review":(9,7),"forget":(9,7),"tab":(10,8),"terml":(12,10)}[phase]
                        print(phase,"login requests and completions",len(login_attempts),len(login_successes),flush=True)
                        assert (len(login_attempts),len(login_successes))==expected
                        assert login_successes==(['password']*6+['key','password','password','password'])[:expected[1]]
                        continue
                    expected=(0 if phase=="setup" else 2) + (0 if offline_save else 4)
                    extra_keys=2 if phase=="restore" and not offline_save else 0
                    # A key offer and the subsequent signed request can each call validate_public_key.
                    # Count each SSH login only once, after successful authentication.
                    print("Login attempts",len(login_attempts),"successful logins",login_successes,flush=True)
                    assert login_successes==["password"]*expected+["key"]*extra_keys,login_successes
                    assert len(login_attempts)==len(login_successes)
                    assert auths.count("password")==expected
                if root_test:print("PASS automatic root login, restart, per-session overrides and pause on refusal")
                else:print("PASS verified saved login, host-key mismatch and forget on loopback",host.get_algorithm())
            finally:
                for f in ["test.json","key","encrypted"]:(work/f).unlink(missing_ok=True)
                timer.cancel()
                raw.close()
                telnet.close()
            return
        cancel = "--check-cancellation" in sys.argv
        (work/"test.json").write_text(json.dumps(dict(terminalRun=terminal_test,port=port,cancelTransfers=cancel,connectionRun=check_connections,transferHash=hashlib.sha256((work/"fixture.bin").read_bytes()).hexdigest(),expected=hashlib.sha256((root/"notes.txt").read_bytes()).hexdigest(),raw=raw.sockets[0].getsockname()[1],telnet=telnet.sockets[0].getsockname()[1],secret=secret,key=str(work/"key"),phrase=passphrase,folder=str(work))),encoding="utf8")
        exe=FIXTURE_EXE
        env={**os.environ,"MOON_TEST":str(work),"MOON_PORT":str(port)}
        env.pop("MOON_TEST_NATIVE_COPY",None)
        if terminal_test and "--check-windows-clipboard" in sys.argv:
            env["MOON_TEST_NATIVE_COPY"]="1"
        proc=launch(str(exe),env=env)
        capture=launch("pwsh.exe","-NoProfile","-File",str(HERE/"capture.ps1"),str(proc.pid),str(work),creationflags=0x08000000)
        try:
            assert await wait_child(proc,420)==0
            assert await wait_child(capture)==0
        finally:
            (work/"test.json").unlink(missing_ok=True)
            timer.cancel()
            raw.close()
            telnet.close()
            (work/"key").unlink(missing_ok=True)
            (work/"encrypted").unlink(missing_ok=True)
    result=(work/"result.txt").read_text(encoding="utf8")
    print(result)
    print("Methods",auths,"PTY",received,"Resizes",resizes,"Modes",modes)
    assert result.startswith("PASS")
    if terminal_test:
        assert len(login_attempts)==3 and login_successes==['key','key'],(login_attempts,login_successes)
        assert received==['ls -la','df -h','moonfixture','du -h --max-depth=1','ls','disconnect-fixture'],received
        if "--check-windows-clipboard" in sys.argv:
            assert (work/"clipboard-ok").read_text()=="verified"
            print("PASS Windows native clipboard marker write and read-back inside MoonTerm")
        print("PASS verified inserted suffixes, isolated clipboard, and single rejection without retry.")
        return
    if check_connections:
        assert received[:3]==['drop-test-sftp','shell-still-open','disconnect-fixture'],received
        assert modes[b'/.restricted']==0o740 and modes[b'/.restricted.txt']==0o600 and modes[b'/.blocked.txt']==0o200,modes
        assert len(test_sftp)==4,len(test_sftp)
        # Three authenticated shells and four SFTP channels. A key may be offered twice.
        assert login_successes==["key"]*7,login_successes
        assert "reconnected-shell" in received,received
        data=(work/"profile"/"workspace.sqlite3").read_bytes()
        for forbidden in ["Ops user","West edge","Local lab","tester","127.0.0.1",str(work),"NEVER_KEEP","east.example","Migrated profiles","example_ed25519","Lab network","demo.example"]:
            assert forbidden.encode() not in data
        (work/"test.json").write_text('{"connectionRestore":true}',encoding="utf8")
        proc=launch(str(exe),env={**os.environ,"MOON_TEST":str(work)})
        assert await wait_child(proc)==0
        restored=(work/"result.txt").read_text(encoding="utf8")
        (work/"test.json").unlink(missing_ok=True)
        print(restored)
        assert restored.startswith("PASS") and 'Connection defaults restored' in restored
        print('PASS restored defaults, saved profile protection and channel repair')
        return
    if cancel:
        assert (work/"fixture.bin").read_bytes()==bytes(range(256))*4097
        assert (root/"notes.txt").read_bytes()==b"\xef\xbb\xbfHello MoonTerm\r\nSecond line\r\n"
        assert not (root/"fixture.bin").exists()
        assert not any(root.glob(".moonterm*"))
        assert not any((work/"downloads").iterdir())
        print("PASS canceling either check left both sources intact without destination or partial files")
        return
    assert auths.count('password')==2 and auths.count('key')>=2 and resizes
    assert received and received[0]=="hello moonterm"
    assert (root/"notes.txt").read_bytes()==b"\xef\xbb\xbfEdited by MoonTerm\r\nSecond line\r\n"
    assert (work/"fixture.bin").read_bytes()==(root/"fixture.bin").read_bytes()==(work/"downloads"/"fixture.bin").read_bytes()
    assert modes[b"/notes.txt"]==0o640
    assert not any(root.glob(".moonterm*"))
    data=(work/"profile"/"workspace.sqlite3").read_bytes()
    for forbidden in [secret,passphrase,"Moon fixture","127.0.0.1","Test snippet",str(work)]:
        assert forbidden.encode() not in data
    assert (root/"config.json").read_bytes()==b'{ "otherWriter": true }'
    assert len(auths)==16,auths
    assert not any((work/"profile").glob("scan-*.part"))
    assert not any((work/"downloads").glob(".moonterm-*.part"))
    assert b"loop-ping\r" in raw_data,raw_data
    assert b"loop-ping\r\n" in telnet_text(telnet_data),telnet_data
    assert bytes([255,251,31]) in telnet_data and bytes([255,253,1]) in telnet_data,telnet_data
    assert bytes([255,250,31]) in telnet_data,telnet_data
    (work/"test.json").write_text('{"restore":true}',encoding="utf8")
    proc=launch(str(exe),env={**os.environ,"MOON_TEST":str(work)})
    assert await wait_child(proc)==0
    restored=(work/"result.txt").read_text(encoding="utf8")
    (work/"test.json").unlink(missing_ok=True)
    print(restored)
    assert "Restored split layout" in restored
    print("PASS verified file contents, simulated mode, byte-for-byte transfers, PTY input and profile secrecy")

with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
    runner.run(main())
