void (async () => {
  const invoke = (op, options = {}) => window.__TAURI_INTERNALS__.invoke('dispatch', {message:{op,...options}})
  const finish = result => invoke('fixture',{task:'finish',result})
  const delay = n => new Promise(resolve => setTimeout(resolve,n))
  let step = 'setup'
  const expectFailure = async (promise, detail) => {
    try { await promise } catch (e) { if (String(e).toLowerCase().includes(detail)) return; throw e }
    throw Error('Expected rejection for ' + detail)
  }
  try {
    const terminal = new Map()
    const api = window.__TAURI_INTERNALS__
    const handler = api.transformCallback(({payload}) => {
      if (payload.kind !== 'data') return
      const {session,bytes} = payload
      const text = atob(bytes)
      terminal.set(session,(terminal.get(session)||'')+text)
      if (text.includes('\x1b[6n')) invoke('input',{session,text:'\x1b[1;1R'})
    })
    await api.invoke('plugin:event|listen',{event:'moon',target:{kind:'Any'},handler})
    async function waitFor(session,phrase) {
      for(let i=0;i<100;i++){
        if(terminal.get(session)?.includes(phrase)) return
        await delay(100)
      }
      throw Error('Missing '+phrase+' in '+JSON.stringify(terminal.get(session)))
    }
    const {port,proxyPort,password,folder} = window.fixture
    const address = '127.0.0.1:' + proxyPort
    const base = {host:'127.0.0.1',port,user:'tester',name:'Local fixture',auth:'password',key:'',transport:'ssh',id:crypto.randomUUID()}
    const rejected = {...base,transport:'sftp',options:{proxy:'http://' + address}}
    const blocked = crypto.randomUUID()
    await invoke('probe',{profile:rejected,session:blocked})
    await expectFailure(invoke('connect',{profile:rejected,session:blocked,verified:true,secret:password}),'file channel')
    await invoke('disconnect',{session:blocked})
    await expectFailure(invoke('probe',{profile:rejected,session:crypto.randomUUID()}),'403')
    for (const mode of ['direct','socks-auth','http-auth','socks','http']) {
      const session = crypto.randomUUID()
      const transport = mode === 'socks' ? 'sftp' : mode === 'http' ? 'terminal' : 'ssh'
      const scheme = mode.startsWith('socks') ? 'socks5' : 'http'
      const proxyAuth = mode.endsWith('-auth')
      const proxy = mode === 'direct' ? '' : scheme + '://' + (proxyAuth ? 'test:p%40ss%2Fword@' : '') + address
      const profile = {...base,transport,host:proxy ? 'relay-only.invalid' : base.host,options:{proxy,proxyAuth}}
      step = mode + ' probe'
      await invoke('probe',{session,profile})
      const args = {session,profile,secret:password,verified:true}
      if (proxyAuth) {
        await expectFailure(invoke('saveProfile',{profile}),'proxy credentials')
        await expectFailure(invoke('layouts',{layouts:[{profiles:[profile]}]}),'proxy credentials')
        const clean = {...profile,options:{proxy:scheme+'://'+address,proxyAuth:true}}
        const profiles = await invoke('saveProfile',{profile:clean})
        const saved = profiles.find(p => p.id === profile.id)
        if (!saved.options.proxyAuth || saved.options.proxy !== clean.options.proxy) throw Error('Profile round trip')
        await expectFailure(invoke('connect',{...args,profile:{...profile,options:{}}}),'route')
        await expectFailure(invoke('probe',{session:crypto.randomUUID(),profile:{...profile,options:{proxy:scheme+'://'+address,proxyAuth:true}}}),'credentials')
      }
      step = mode + ' connect'
      await invoke('connect',args)
      if (transport !== 'sftp') {
        await waitFor(session,'test ready')
        await invoke('input',{session,text:mode+'\r'})
        await waitFor(session,'ack')
      }
      if (proxyAuth) {
        step = mode + ' block'
        const block = await invoke('block',{session,command:'fixture-ping'})
        if(block.output !== 'fixture-pong' || block.code !== 0) throw Error('Block failed')
        step = mode + ' diagnostics'
        await invoke('cryptoInfo',{profile})
        step = mode + ' SFTP recovery'
        await invoke('input',{session,text:'drop-files\r'})
        for (let i=0;i<50;i++) {
          await delay(100)
          try { await invoke('retryFiles',{session}); break }
          catch(e) { if (!String(e).includes('already connected') || i === 49) throw e }
        }
      }
      if (transport !== 'terminal') {
        step = mode + ' transfer'
        const name = mode + '.bin'
        await invoke('upload',{session,path:'/',local:folder+'/'+name,job:crypto.randomUUID()})
        const listing = await invoke('list',{session,path:'/'})
        if (!listing.entries.some(e=>e.name===name)) throw Error('Missing remote file')
        await invoke('download',{session,path:'/'+name,local:folder+'/'+mode+'/'+name,job:crypto.randomUUID()})
      }
      await invoke('disconnect',{session})
    }
    step = 'proxy form'
    const field = (selector,value) => {
      const node = document.querySelector(selector)
      if (!node) throw Error('Missing ' + selector)
      node.value = value
      node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input',{bubbles:true}))
    }
    const wait = async selector => {
      for (let i=0;i<100;i++) {
        const node = document.querySelector(selector)
        if (node) return node
        await delay(100)
      }
      throw Error('Missing '+selector+' '+(document.querySelector('.formError')?.innerText || ''))
    }
    field('.focused input[id^=host]','relay-only.invalid')
    field('.focused .hostGrid input[type=number]',port)
    field('.focused input[placeholder=Username]','tester')
    field('.focused select[aria-label=Authentication]','Password')
    document.querySelector('.extraOptions').open = true
    field('.proxyMode select','socks5')
    field('.proxyHost input','127.0.0.1')
    field('.proxyPort input',proxyPort)
    document.querySelector('.proxyAuth input').click()
    field('.proxyUser input','test')
    field('.proxyPassword input','p@ss/word')
    document.querySelector('button[title="Save session"]').click()
    await wait('.drawer input[placeholder="Display name"]')
    field('.drawer input[placeholder="Display name"]','Proxy test')
    ;[...document.querySelectorAll('.drawer button')].find(b=>b.textContent.trim()==='Save').click()
    await wait('.profileBtn[title="Open Proxy test"]')
    const state = await invoke('ready')
    const saved = state.profiles.find(p=>p.name==='Proxy test')
    if (!saved?.options.proxyAuth || saved.options.proxy !== 'socks5://'+address ||
        JSON.stringify(state).includes('p@ss/word') || JSON.stringify(state).includes('p%40ss')) throw Error('Proxy save')
    step = 'proxy form connect'
    field('.focused .credentials input[type=password]',password)
    document.querySelector('.focused form').requestSubmit()
    await wait('.entry[title$="direct.bin"]')
    await finish('PASS')
  } catch (error) {
    await finish(step + ': ' + String(error))
  }
})()
