"""Run after installing pycdlib. The temporary boot sector signals success to QEMU."""
import io, json, os, subprocess, tempfile
from pathlib import Path
import pycdlib

root = Path(__file__).resolve().parents[1]
exe = root/'src-tauri/target/release/moonterm.exe'
assert b'MOON_TEST' in exe.read_bytes()
tmp = root/'tests/tmp'
tmp.mkdir(exist_ok=True)
work = Path(tempfile.mkdtemp(dir=tmp))
print(work,flush=True)
iso = pycdlib.PyCdlib()
iso.new(interchange_level=1,vol_ident='MOONTEST')
code = bytes.fromhex('BA F4 00 B0 15 EE FA F4 EB FD').ljust(510,b'\0')+b'\x55\xaa'
iso.add_fp(io.BytesIO(code.ljust(2048,b'\0')),2048,iso_path='/BOOT.IMG;1')
iso.add_eltorito('/BOOT.IMG;1')
image = work/'Boot, test.iso'
iso.write(str(image))
(work/'invalid.iso').write_bytes(b'not installation media')
iso.close()
(work/'test.json').write_text(json.dumps(dict(vmRun=True,iso=str(image))))
subprocess.run([str(exe)],env={**os.environ,'MOON_TEST':str(work)},timeout=70,check=True)
result = (work/'result.txt').read_text(encoding='utf8')
print(result)
assert result.startswith('PASS')
assert (work/'profile/boot-result').read_text() == '43'
print('Guest executed the ISO boot sector.')
