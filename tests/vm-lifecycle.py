"""Run with the fixture build and installed WSL VM runtime, using an isolated profile."""
import json, os, subprocess, tempfile, time
from pathlib import Path
root = Path(__file__).resolve().parents[1]
exe = root/'src-tauri/target/release/moonterm.exe'
assert b'MOON_TEST' in exe.read_bytes()
tmp = root/'tests/tmp'
tmp.mkdir(exist_ok=True)
work = Path(tempfile.mkdtemp(dir=tmp))
print(work,flush=True)
iso=work/'test.iso'
iso.write_bytes(bytes(32769)+b'CD001'+bytes(65530))
guests=work/'profile/Virtual Machines'
for mode in ('start','recover'):
    (work/'test.json').write_text(json.dumps(dict(vmLifecycle=mode,iso=str(iso))))
    (work/'result.txt').unlink(missing_ok=True)
    subprocess.run([str(exe)],env={**os.environ,'MOON_TEST':str(work)},timeout=155,check=True)
    result=(work/'result.txt').read_text(encoding='utf8')
    print(result,flush=True)
    assert result.startswith('PASS')
    if mode=='start':
        guest=next(x for x in guests.iterdir() if x.is_dir())
        assert b'Lifecycle guest' not in (guest/'machine.json').read_bytes()
        assert (guest/'storage.dpapi').stat().st_size>64
        with open(guest/'disk.qcow2','rb') as f:
            f.seek(32)
            assert int.from_bytes(f.read(4),'big')==2  # QCOW2 LUKS
        time.sleep(8)
        assert (guest/'tpm/tpm2-00.permall').is_file()
assert iso.exists() and not any(x.is_dir() for x in guests.iterdir())
print('Both guest folders gone. Source ISO preserved.')
