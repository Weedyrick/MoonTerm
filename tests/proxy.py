"""Exercise the fixture binary with private loopback SSH, SFTP and proxy listeners."""
import asyncio, base64, json, os, pathlib, secrets, shutil, subprocess, tempfile
import asyncssh

HERE = pathlib.Path(__file__).resolve().parent
EXE = HERE.parent / 'src-tauri/target/release/moonterm.exe'
if not EXE.exists() or b'MOON_TEST' not in EXE.read_bytes():
    raise SystemExit('Build with --features fixture before running this test')

async def main(work):
    password = secrets.token_hex(12)
    received, routes, errors, connections = [], [], [], []
    file_channels = []
    class Server(asyncssh.SSHServer):
        def connection_made(self, conn):
            connections.append(conn.get_extra_info('peername'))
        def password_auth_supported(self):
            return True
        def validate_password(self, user, secret):
            return user == 'tester' and secret == password

    async def shell(proc):
        if proc.command == 'fixture-ping':
            proc.stdout.write('fixture-pong')
            proc.exit(0)
            return
        proc.stdout.write('MoonTerm test ready\r\n')
        try:
            async for line in proc.stdin:
                if line.strip() == 'drop-files':
                    file_channels[-1].close()
                    continue
                received.append(line.strip())
                proc.stdout.write('ack\r\n')
        except (asyncssh.Error, ConnectionError):
            pass

    root = work / 'remote'
    root.mkdir()
    class Files(asyncssh.SFTPServer):
        # Model POSIX mode bits on the isolated Windows directory.
        def __init__(self, chan):
            super().__init__(chan, chroot=str(root))
            file_channels.append(chan)
            self.modes = {}
        def setstat(self, path, attrs):
            if attrs.permissions is not None:
                self.modes[path] = attrs.permissions & 0o7777
        def lstat(self, path):
            attrs = asyncssh.SFTPAttrs.from_local(super().lstat(path))
            if path in self.modes:
                attrs.permissions = (attrs.permissions & ~0o7777) | self.modes[path]
            return attrs

    ssh = await asyncssh.create_server(Server, '127.0.0.1', 0,
        server_host_keys=[asyncssh.generate_private_key('ssh-ed25519')],
        process_factory=shell, sftp_factory=Files)
    port = ssh.get_port()
    async def pump(reader, writer):
        try:
            while data := await reader.read(65536):
                writer.write(data)
                await writer.drain()
        except (OSError, ConnectionError):
            pass
        finally:
            writer.close()

    async def relay(r, w):
        try:
            initial = await r.readexactly(1)
            if initial == b'\x05':
                methods = await r.readexactly((await r.readexactly(1))[0])
                auth = 2 if 2 in methods else 0
                w.write(bytes([5, auth]))
                if auth:
                    assert await r.readexactly(1) == b'\x01'
                    async def field():
                        return await r.readexactly((await r.readexactly(1))[0])
                    assert await field() == b'test' and await field() == b'p@ss/word'
                    w.write(b'\x01\x00')
                assert await r.readexactly(4) == bytes([5,1,0,3])
                host = await r.readexactly((await r.readexactly(1))[0])
                assert host == b'relay-only.invalid'
                assert int.from_bytes(await r.readexactly(2), 'big') == port
                routes.append('socks-auth' if auth else 'socks')
                response = bytes([5,0,0,1,127,0,0,1,0,0])
            else:
                header = initial + await r.readuntil(b'\r\n\r\n')
                if header.startswith(b'CONNECT 127.0.0.1:') and 'ip-probe' in routes:
                    routes.append('denied')
                    w.write(b'HTTP/1.1 403 Forbidden\r\n\r\n')
                    await w.drain()
                    return
                ip_probe = header.startswith(f'CONNECT 127.0.0.1:{port} HTTP/1.1'.encode())
                assert ip_probe or header.startswith(f'CONNECT relay-only.invalid:{port} HTTP/1.1'.encode())
                auth = b'Proxy-Authorization:' in header
                if auth:
                    assert b'Basic ' + base64.b64encode(b'test:p@ss/word') in header
                routes.append('ip-probe' if ip_probe else 'http-auth' if auth else 'http')
                response = b'HTTP/1.1 200 OK\r\n\r\n'
            remote, out = await asyncio.open_connection('127.0.0.1', port)
            w.write(response)
            await asyncio.gather(pump(remote,w),pump(r,out))
        except Exception as exc:
            errors.append(repr(exc))
        finally:
            w.close()

    proxy = await asyncio.start_server(relay,'127.0.0.1',0)
    config = dict(port=port, proxyPort=proxy.sockets[0].getsockname()[1], password=password, folder=str(work))
    (work/'test.json').write_text(json.dumps(config))
    for mode in ['direct','socks-auth','http-auth','socks']:
        (work/mode).mkdir()
        (work/f'{mode}.bin').write_bytes(os.urandom(131073))
    env = dict(os.environ, MOON_TEST=str(work), LOCALAPPDATA=str(work), WEBVIEW2_USER_DATA_FOLDER=str(work/'webview'))
    proc = subprocess.Popen([str(EXE)],env=env)
    try:
        for _ in range(1200):
            if proc.poll() is not None: break
            await asyncio.sleep(.1)
        result = (work/'result.txt').read_text() if (work/'result.txt').exists() else 'No result'
        print(result, routes, received, errors, len(connections),flush=True)
        assert result == 'PASS' and not errors
        assert routes.count('denied') == 2
        assert len(connections) == 3 + len(routes) - 2, 'unexpected direct connection'
        for mode in ['direct','socks-auth','http-auth','socks']:
            assert (work/f'{mode}.bin').read_bytes() == (work/mode/f'{mode}.bin').read_bytes()
        assert received == ['direct','socks-auth','http-auth','http']
        assert all(routes.count(mode) >= 6 for mode in ['socks-auth','http-auth'])
        print('PASS verified shell input, exact file contents and no direct fallback')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proxy.close()
        ssh.close()
        await ssh.wait_closed()

if __name__ == '__main__':
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        parent = pathlib.Path(folder)
        shutil.copyfile(HERE/'proxy-flow.js',parent/'flow.js')
        work = parent/'tmp'/'session'
        work.mkdir(parents=True)
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(main(work))
