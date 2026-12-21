import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-msvc'], {maxBuffer: 16000000}))
const notices = new Map()
const packages = []
function include(name, version, license, source, dir, custom){
  const refs=[]
  const files=fs.readdirSync(dir).filter(x=>/^(licen[cs]e|copying|notice|ofl)(\.|-|$)/i.test(x))
  if (custom) files.push(custom)
  for (const file of new Set(files)) {
    const full = path.resolve(dir,file)
    if(!fs.existsSync(full)||!fs.statSync(full).isFile())continue
    const text=fs.readFileSync(full,'utf8').replaceAll('\r','').trim()
    if(!text)continue
    if(!notices.has(text))notices.set(text,notices.size+1)
    refs.push(notices.get(text))
  }
  packages.push(name+' '+version+'  |  '+(license||'See upstream')+'  |  '+source+'  |  '+refs.join(', '))
}
for(const pkg of metadata.packages){
  if(pkg.name==='moonterm')continue
  include(pkg.name,pkg.version,pkg.license,pkg.repository||'https://crates.io/crates/'+pkg.name,path.dirname(pkg.manifest_path),pkg.license_file)
}
const npm=JSON.parse(fs.readFileSync('ui/package-lock.json','utf8'))
for(const [key,pkg] of Object.entries(npm.packages)){
  if(!key||pkg.dev)continue
  const dir=path.resolve('ui',key)
  const {name}=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'))
  if (name === '@novnc/novnc') {
    include(name,pkg.version,pkg.license,'https://github.com/novnc/noVNC/tree/v'+pkg.version,path.join(dir,'docs'),'../LICENSE.txt')
    include('noVNC bundled pako',pkg.version,'MIT','https://github.com/nodeca/pako',path.join(dir,'vendor/pako'))
    continue
  }
  include(name,pkg.version,pkg.license,'https://www.npmjs.com/package/'+name,dir)
}
const version = metadata.packages.find(pkg => pkg.name === 'moonterm').version
const list=['MoonTerm ' + version + ' — Third-party notices','This list includes dependencies used to build the Windows client. Numbers in the right column refer to the license texts below.','',...packages.sort()]
for(const [text,id] of notices)list.push('\n--------------- '+id+' ---------------\n',text)
const destination=process.argv[2] || 'release'
fs.mkdirSync(destination,{recursive:true})
fs.writeFileSync(path.join(destination,'THIRD-PARTY-NOTICES.txt'),list.join('\n'))

