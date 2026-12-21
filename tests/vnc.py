"""Exercise the fixture binary with a loopback-only RFB test server."""
import asyncio, json, os, struct, tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
keys = []
buttons = []
connections = 0

async def desktop(reader, writer):
    global connections
    connections += 1
    attempt = connections
    read = reader.readexactly
    try:
        writer.write(b'RFB 003.008\n')
        assert await read(12) == b'RFB 003.008\n'
        writer.write(b'\x01\x02')
        assert await read(1) == b'\x02'
        writer.write(bytes(range(16)))
        await read(16)  # Simulate successful authentication for the UI fixture.
        if attempt == 3:
            writer.write(struct.pack('>II',1,6)+b'denied')
            await writer.drain()
            await read(1)
            return
        writer.write(bytes(4))
        await read(1)
        writer.write(struct.pack('>HHBBBBHHHBBB3xI',64,48,32,24,0,1,255,255,255,16,8,0,4)+b'Test')
        sent = False
        while True:
            op = (await read(1))[0]
            if op == 2:
                count = int.from_bytes((await read(3))[1:],'big')
                await read(count*4)
            elif op == 3:
                await read(9)
                if not sent:
                    writer.write(b'\0\0\0\1'+struct.pack('>HHHHi',0,0,64,48,0)+bytes([255,0,0,0])*64*48)
                    sent = True
            elif op == 5:
                buttons.append((await read(5))[0])
            elif op == 4:
                msg = await read(7)
                if msg[0]:
                    keys.append(int.from_bytes(msg[-4:],'big'))
                if 0xffff in keys and not msg[0]:
                    break
            else:
                await read({0:19}[op])
    except asyncio.IncompleteReadError:
        pass
    finally:
        writer.close()

async def main():
    if b'MOON_TEST' not in (root/'src-tauri/target/release/moonterm.exe').read_bytes():
        raise RuntimeError('Build the fixture executable first')
    server = await asyncio.start_server(desktop,'127.0.0.1',0)
    port = server.sockets[0].getsockname()[1]
    tmp = root/'tests/tmp'
    tmp.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(dir=tmp))
    print(work,flush=True)
    (work/'test.json').write_text(json.dumps(dict(vncRun=True,port=port)))
    async with server:
        proc = await asyncio.create_subprocess_exec(str(root/'src-tauri/target/release/moonterm.exe'),
            env={**os.environ,'MOON_TEST':str(work),'MOON_PORT':str(port)})
        try:
            await asyncio.wait_for(proc.wait(),35)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    result = (work/'result.txt').read_text(encoding='utf8')
    print(result)
    assert result.startswith('PASS') and {0xffe3,0xffe9,0xffff} <= set(keys) and 1 in buttons

asyncio.run(main())
