import { bridge } from './dev-host.mjs'
import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { mkdirSync, readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { filterCaches, filterDocker } from '../dist/project-resources/src/current.mjs'
import { deactivate } from '../dist/project-resources/src/worker.mjs'
import { attributeDocker } from '../dist/project-resources/src/docker.mjs'
const root = 'dist/project-resources/src/'
mkdirSync('.build',{recursive:true})
const temporary=mkdtempSync(join(realpathSync(tmpdir()),'orca-scope-'))
const alpha=join(temporary,'studio-project'), beta=join(temporary,'science')
for (const folder of [alpha,beta]) mkdirSync(folder,{recursive:true})
const host={workspaces:[process.cwd(),alpha,beta].map((path,i)=>({id:'w'+i,kind:'folder',path,hostId:'local',name:'App',branch:'main'}))}
const context=(i,n=0)=>({workspaceId:'w'+i,displayName:['Project Resources','Studio','Science'][i],branch:'main',
  terminals:Array.from({length:n},(_,k)=>({id:'term'+k}))})
host.context=context(0)
const worker=bridge(host.workspaces,host)
const img='sha256:'+'e'.repeat(64)
async function dockerExample() {
  const cat={roots:new Map([process.cwd(),alpha,beta].map(p=>[p,p]))}
  return attributeDocker(cat,{
    containers:[alpha,beta].map((p,i)=>({Id:String(i+1).repeat(64),ImageID:img,Names:['/web-'+(i+1)],
      Labels:{'com.docker.compose.project.working_dir':p},State:i?'exited':'running'})),
    disk:{LayersSize:1234567890,Images:[{Id:img,RepoTags:['web/base:latest'],Size:987654321,SharedSize:123456789,Containers:2},
      {Id:'sha256:'+'f'.repeat(64),RepoTags:['backend/api:v3'],Size:456789012,SharedSize:123456789,Containers:0}],
      BuildCacheUsage:{TotalSize:5368709120,Items:[
        {ID:'build-1345851',Type:'regular',Size:4294967296,InUse:false,UsageCount:5,Shared:true,LastUsedAt:'2026-12-21T00:00:00Z'},
        {ID:'source-556967',Type:'source.local',Description:'context: '+alpha,Size:1073741824,UsageCount:2,Shared:false,InUse:true}]},
      Volumes:[{Name:'app_data',UsageData:{Size:1234567,RefCount:0}}]}
  },await worker.settings.get('dockerBindings'))
}
function exampleCaches(ticket) {
  if (!ticket) return {message:'Checking cache references…',ticket:'test-cache'}
  assert.equal(ticket,'test-cache')
  const unit=1024**3
  const items=[
    {kind:'model',store:'Hugging Face',location:'~/.cache/huggingface/hub',unit:'studio/vision',label:'studio/vision',
      owners:[alpha],evidence:'Model ID',allocated:6*unit,exclusive:5*unit},
    {kind:'package',store:'uv',location:'~/.cache/uv',owners:[alpha,beta],evidence:'Python exact version',allocated:4*unit,exclusive:unit/2},
    {kind:'model',store:'Ollama',location:'~/.ollama/models',unit:'local/llm:7b',label:'llm:7b',owners:[],allocated:3*unit,exclusive:3*unit},
    {kind:'tool',store:'Xcode DerivedData',location:'~/Library/Developer/Xcode/DerivedData',owners:[beta],evidence:'Xcode WorkspacePath',allocated:unit,exclusive:unit}
  ].map(a=>({latest:1798012800,files:1234,unit:'',label:'',evidence:'',partial:false,unknown:0,linked:0,...a}))
  return {message:'',result:{at:Date.now(),items,warnings:[],files:4936,stores:4,allocated:14*unit,exclusive:9.5*unit,partial:false}}
}
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined})
try {
  const page = await browser.newPage({ viewport:{width:360,height:800},colorScheme:'dark',deviceScaleFactor:2 })
  const errors = []
  const requests = []
  const scans = []
  const count=name=>scans.filter(x=>x===name).length
  const bridges = new Map()
  let hold=false,mode='real',index=0,releaseCurrent,releaseDocker,failDisk=false
  const waitForTrigger=async f=>{for(let i=0;i<100&&!f();i++) await page.waitForTimeout(20);assert(f())}
  function demo() {
    const n=index++
    const tasks=[['codex','agent',736,6.5],['node','dev-server',384,4.4],['disk-witness-mcp','mcp',192,.7],
      ['esbuild','build',140,5.8],['playwright-mcp','mcp',104,.4],['vite','dev-server',100,.4],
      ['node','dev-server',60,.2],['fetch-mcp','mcp',32,.1],['zsh','shell',24,.1],['zsh','shell',20,0]]
      .map(([name,kind,memory,cpu],i)=>({name,kind,pid:5382+i*23,inherited:i===2,root:'/Projects/studio',
        memory:Math.round((memory+(i===0?Math.sin(n/5)*42:0))*1024**2),cpu:cpu*(1+Math.sin(n/2)*.3),
        read:Math.round(23000+12000*Math.sin(n+i)),write:Math.round(20000+13000*Math.cos(n/3))}))
    const total=key=>tasks.reduce((sum,t)=>sum+t[key],0)
    return {state:'ready',key:'terminal-01',mode:'session',name:'Studio',branch:'feature/preview',
      root:'/Projects/studio',at:Date.now(),tasks,partial:false,load:{count:tasks.length,warming:0,
        memory:total('memory'),cpu:total('cpu'),read:total('read'),write:total('write')}}
  }
  page.on('pageerror',e=>{console.error(e);errors.push(String(e))})
  await page.clock.install()
  await page.exposeFunction('getSetting',key=>worker.settings.get(key))
  await page.exposeFunction('setSetting',(key,value)=>worker.settings.set(key,value))
  await page.exposeFunction('send',async (n,name,input)=>{
    const controller=new AbortController()
    requests.push(name)
    bridges.set(n,controller)
    try {
      if ((name==='resources.disk'||name==='resources.cache') && !input.ticket) scans.push(name.slice(10))
      if (failDisk && name==='resources.disk') throw Error('Simulated disk read error')
      if (mode==='demo' && name==='resources.saved') return {}
      if (mode==='demo' && name==='resources.disk') return {at:Date.now(),visited:1,expected:1,errors:0,stopped:0,mounts:0,
        total:[5624,13*2**30,9.5*2**30,0,0,0],top:[],groups:[[112,1,.75],[22,.375,.25],[2500,7.5,5.25],
          [2790,3.5,2.75],[200,.625,.5],[0,0,0]].map(([n,a,b])=>[n,a*2**30,b*2**30,0,0,0]),pending:false}
      if (name==='resources.current' && mode==='demo') return demo()
      if (name==='resources.current' && mode==='defer') {
        const old=demo()
        await new Promise(resolve=>{releaseCurrent=resolve})
        return old
      }
      if (hold && name==='resources.cache' && input.ticket) {
        await new Promise(resolve=>controller.signal.addEventListener('abort',resolve,{once:true}))
        throw Error('cancelled for test')
      }
      if (name==='resources.cache') {
        assert(input.key)
        const frame=exampleCaches(input.ticket)
        if (frame.result) frame.result=filterCaches(frame.result,host.context?.workspaceId==='w1'?alpha:process.cwd())
        return frame
      }
      if (name==='resources.docker') {
        assert(input.key)
        const result=filterDocker(await dockerExample(),alpha)
        if (hold) await new Promise(resolve=>{releaseDocker=resolve})
        return result
      }
      return await worker(name,input,controller.signal)
    } finally {bridges.delete(n)}
  })
  await page.exposeFunction('cancelRequest',n=>bridges.get(n)?.abort())
  await page.addInitScript(()=>{
    let n=0
    globalThis.listeners={}
    globalThis.orca = {on(name,fn) {listeners[name]=fn},files:{async saveAs({data}){globalThis.saved=JSON.parse(data)}},
      settings:{get:getSetting,set:setSetting,onDidChange(fn){listeners.setting=fn}},
      plugin:{request:(name,input,options)=>{
        const id=++n
        options?.signal?.addEventListener('abort',()=>globalThis.cancelRequest(id))
        return globalThis.send(id,name,input)
      }}}
  })
  await page.route('**/*',route => {
    const url = new URL(route.request().url())
    const name = url.pathname.slice(1)
    if (url.hostname !== 'preview.invalid' || !['panel.html','panel.mjs','protocol.mjs','panel.css','language.mjs','draw.mjs','visuals.mjs','processes.mjs'].includes(name)) return route.abort()
    const body = readFileSync(root+name,'utf8')
    if (name.endsWith('.mjs')) return route.fulfill({contentType:'text/javascript',body})
    return route.fulfill({contentType:name.endsWith('css')?'text/css':'text/html',body})
  })
  await page.goto('https://preview.invalid/panel.html')
  const find = selector => page.locator(selector)
  const click = selector => find(selector).click({timeout:4000})
  const overview=async()=>{if(await find('#detail').isVisible())await click('#back')}
  const changeLanguage=async lang=>{
    await click('#options')
    await find('#language').selectOption(lang)
    await page.waitForFunction(()=>!document.getElementById('language').disabled)
    await click('#options')
  }
  const shot = name => page.screenshot({path:'.build/'+name+'.png',scale:'css',fullPage:true})
  const focus=async context=>{
    host.context=context
    await page.evaluate(context=>listeners['workspace.changed']({context}),context)
  }
  const waitText=async(sel,str)=>{
    try {
      await page.waitForFunction(([s,t])=>document.querySelector(s).textContent.includes(t),[sel,str],{timeout:5000})
    }catch(e){console.error(sel,str,(await find(sel).textContent()).slice(0,200));throw e}
  }
  await waitText('#workspace','Project Resources')
  assert.equal(await find('#language').inputValue(),'en')
  assert.equal(await find('#rows,#home,#all,#batch,#machine,#search,#scopeSave').count(),0)
  assert.equal(await find('#scope').innerText(),'Shared workspace')
  await page.waitForFunction(()=>document.querySelector('#cpu').textContent!=='—',null,{timeout:5000})
  assert(!requests.includes('resources.sample'))
  await click('#disk')
  await waitText('#diskData','APFS private')
  assert(await find('#diskData').isVisible())
  await overview()
  await waitText('#cacheValue','No links')
  assert(await find('#cacheBar').isHidden())
  assert.deepEqual(scans,['disk','cache'])
  assert(!requests.includes('resources.docker'))
  await click('#byCpu')
  await click('#ports')
  await waitText('#portData','TCP')
  await click('#options');await click('#export')
  assert(await page.evaluate(()=>saved.schemaVersion===4 && saved.workspace.disk.visited===1 && !('rows' in saved) && !('tasks' in saved.current)))
  await shot('workspace')
  await changeLanguage('ja')
  await waitText('#diskData','APFS 専有量')
  await waitText('#scope','ワークスペース共有')
  assert.equal(await find('html').getAttribute('lang'),'ja')
  assert.equal(await find('#pause').getAttribute('aria-label'),'計測を一時停止')
  await page.waitForFunction(()=>!document.getElementById('language').disabled)
  assert.equal(await worker.settings.get('language'),'ja')
  assert.deepEqual(scans,['disk','cache'])
  await page.reload()
  await waitText('#scope','ワークスペース共有')
  await waitText('#diskData','APFS 専有量')
  await worker.settings.set('language','en')
  await page.evaluate(()=>listeners.setting({key:'language'}))
  await waitText('#scope','Shared workspace')
  assert.equal(await find('#language').inputValue(),'en')
  assert.equal(count('disk'),1)
  await focus(context(1,2))
  await waitText('#workspace','Studio')
  assert.equal(await find('#scope').innerText(),'Shared workspace')
  assert.equal(await find('#portData').textContent(),'')
  assert(!(await find('#diskData').innerText()).includes('APFS private'))
  assert(!(await find('#current').textContent()).includes('Project Resources'))
  await overview();await click('#cache')
  await waitText('#cacheData','Hugging Face')
  await waitText('#cacheValue','10 GiB')
  await waitText('#diskValue','0 B')
  assert(await find('#diskBar').isHidden())
  assert.equal(count('disk'),2)
  assert.equal(count('cache'),2)
  await find('#cacheData .assetKinds button').filter({hasText:'Dependencies'}).click()
  await waitText('#cacheData','Shared across workspaces')
  await click('#cacheData .asset summary')
  await waitText('#cacheData','Python exact version')
  await overview();await click('#docker')
  await click('#readDocker')
  await waitText('#dockerData','web/base')
  await find('#dockerData .assetKinds button').filter({hasText:'Build cache'}).click()
  await click('#dockerData .asset summary')
  await waitText('#dockerData','Uses')
  await click('#options');await click('#export')
  const saved=await page.evaluate(()=>saved)
  assert.equal(saved.workspace.docker.assets.length,3)
  assert.equal(saved.workspace.cache.items.length,2)
  assert.equal(saved.workspace.cache.allocated,10*1024**3)
  assert.equal(saved.workspace.docker.buildBytes,null)
  assert(!JSON.stringify(saved).includes(beta) && !JSON.stringify(saved).includes('llm:7b'))
  assert(!(await find('#current').textContent()).includes('backend/api'))
  await overview();await click('#cache')
  hold=true
  await click('#readCache')
  await waitText('#progress','Checking cache')
  await click('#cancel')
  await find('#job').waitFor({state:'hidden',timeout:3000})
  assert(requests.includes('resources.cancel'))
  await waitText('#cacheData','Python exact version')
  await overview();await click('#docker')
  await click('#readDocker')
  await waitForTrigger(()=>releaseDocker)
  await focus(context(2))
  await waitText('#workspace','Science')
  releaseDocker()
  hold=false
  await page.waitForTimeout(80)
  assert(!(await find('body').textContent()).includes('source-556967'))
  await click('#options');await click('#export')
  assert(await page.evaluate(()=>saved.workspace.docker===null && saved.workspace.cache===null && !saved.workspace.disk))
  mode='defer'
  await click('#refresh')
  await waitForTrigger(()=>releaseCurrent)
  mode='real'
  await focus(null)
  await waitText('#empty','Select a local workspace')
  releaseCurrent()
  await page.waitForTimeout(100)
  assert(await find('#current').isHidden())
  assert.equal(await find('#workspace').textContent(),'')
  await shot('empty')
  await click('#pause')
  await focus(context(2))
  const before=requests.length
  await page.waitForTimeout(2100)
  assert.equal(requests.length,before)
  assert(await find('#current').isHidden())
  await click('#pause')
  await waitText('#workspace','Science')
  await overview();await click('#disk')
  const prior=count('disk')
  hold=true
  await waitText('#progress','Checking cache')
  await changeLanguage('ja')
  await waitText('#progress','キャッシュの参照')
  await click('#pause')
  await find('#job').waitFor({state:'hidden',timeout:3000})
  const stopped=scans.length
  await page.clock.fastForward(20000)
  assert.equal(scans.length,stopped)
  hold=false
  await click('#pause')
  await waitText('#cacheValue','関連なし')
  assert.equal(count('disk'),prior+1)
  await changeLanguage('en')
  mode='demo'
  await focus(context(1,1))
  await waitText('#scope','Terminal session')
  await page.setViewportSize({width:360,height:820})
  for (let i=0;i<30;i++) {
    await page.evaluate(()=>document.getElementById('refresh').click())
    await page.waitForTimeout(18)
  }
  await overview();await click('#cache')
  await waitText('#cacheData','Hugging Face')
  await waitText('#diskValue','13 GiB')
  await waitText('#diskLegend','640 MiB')
  await waitText('#cacheValue','10 GiB')
  await waitText('#cacheData','10 GiB')
  const watch=[count('disk'),count('cache')]
  await page.clock.fastForward(299000)
  assert.deepEqual([count('disk'),count('cache')],watch)
  await page.clock.fastForward(2000)
  await waitForTrigger(()=>count('disk')===watch[0]+1)
  assert.equal(count('cache'),watch[1])
  await page.waitForTimeout(100)
  await page.clock.fastForward(601000)
  await waitForTrigger(()=>count('cache')===watch[1]+1)
  await find('#job').waitFor({state:'hidden'})
  await page.mouse.move(0,0)
  await overview()
  await page.mouse.move(0,0)
  await shot('session')
  const checks=scans.length
  assert.equal(await find('#tasks .task').count(),4)
  await click('#viewMemory')
  await waitText('#detail','Average')
  await page.keyboard.press('Escape')
  assert(await find('#viewMemory').evaluate(e=>document.activeElement===e))
  await click('#why')
  await waitText('#explanation','/Projects/studio')
  await overview()
  await click('#disk')
  await waitText('#diskData','Local cache')
  await find('#diskData button.tile').first().click()
  assert.equal(await find('.allocation [aria-pressed=true]').count(),1)
  await shot('disk')
  await overview()
  await click('#types')
  await waitText('#tasks','MCP')
  await click('#byMemory')
  await find('#tasks .group').filter({hasText:'MCP'}).hover()
  await waitText('#ring','MCP')
  await find('#tasks .group').filter({hasText:'MCP'}).click()
  assert.equal(await find('#tasks .child').count(),3)
  await page.mouse.move(0,0)
  await shot('grouped')
  await find('#tasks .child').filter({hasText:'disk-witness-mcp'}).click()
  await waitText('#explanation','Ancestor process')
  await waitText('#explanation','Inferred')
  await waitText('#explanation','Launcher unknown')
  await shot('process')
  await page.keyboard.press('Escape')
  assert(await page.evaluate(()=>document.activeElement.dataset.pid==='5428'))
  await click('#byCpu')
  assert(await find('#ring').getAttribute('title').then(v=>v.startsWith('CPU')))
  await click('#ring')
  await waitText('#explanation','One full CPU core')
  await overview()
  await click('#byMemory')
  for (const lang of ['ja','en']) {
    await changeLanguage(lang)
    for (const layout of ['#types','#flat']) {
      await click(layout)
      for(const width of [260,320,380,600]){
        await page.setViewportSize({width,height:640})
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'panel overflow '+width)
        for(const id of ['#diskValue','#cacheValue'])assert(await find(id).evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight),'storage hidden '+width)
      }
    }
  }
  await page.setViewportSize({width:360,height:820})
  await click('#more')
  assert.equal(await find('#tasks .single').count(),10)
  await click('#more')
  assert.equal(scans.length,checks)
  await click('#cache')
  await waitText('#cacheData','Other workspaces')
  await find('#cacheData .assetKinds button').filter({hasText:'Dependencies'}).click()
  await click('#cacheData .asset summary')
  await waitText('#cacheData','Python exact version')
  await page.setViewportSize({width:360,height:970})
  await shot('cache')
  const beforeLanguage=scans.length
  await changeLanguage('ja')
  await waitText('#diskLegend','ローカルキャッシュ')
  await waitText('#cacheData','他のワークスペース')
  await find('#cacheData .assetKinds button').filter({hasText:'依存関係'}).click()
  await click('#cacheData .asset summary')
  await waitText('#cacheData','Python のバージョンが一致')
  assert.equal(scans.length,beforeLanguage)
  await shot('japanese')
  await changeLanguage('en')
  await find('#cacheData .assetKinds button').filter({hasText:'Dependencies'}).click()
  await click('#cacheData .asset summary')
  for (const width of [260,320,380,600]) {
    await page.setViewportSize({width,height:800})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'cache overflow '+width)
  }
  await page.emulateMedia({colorScheme:'light'})
  await page.setViewportSize({width:360,height:845})
  await overview();await click('#docker')
  await click('#readDocker')
  await waitText('#dockerData','web/base')
  await shot('docker')
  await find('#dockerData .assetKinds button').filter({hasText:'Build cache'}).click()
  await click('#dockerData .asset summary')
  await waitText('#dockerData','Uses')
  await page.setViewportSize({width:360,height:975})
  await shot('build-cache')
  await changeLanguage('ja')
  await find('#dockerData .assetKinds button').filter({hasText:'ビルドキャッシュ'}).click()
  await click('#dockerData .asset summary')
  await waitText('#dockerData','ビルドコンテキスト')
  for (const width of [260,320,380,600]) {
    await page.setViewportSize({width,height:810})
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Docker overflow '+width)
  }
  mode='real'
  await changeLanguage('en')
  await focus(context(2))
  await waitText('#workspace','Science')
  assert.equal(await find('#tasks .task').count(),0)
  assert.equal((await find('#mTrend').getAttribute('d'))?.includes('L'),false)
  await overview();await click('#disk')
  await waitText('#diskData','APFS private')
  // Simulate a hidden frame long enough for both automatic updates to be due.
  const hidden=flag=>page.evaluate(flag=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:flag})
    document.dispatchEvent(new Event('visibilitychange'))
  },flag)
  await hidden(true)
  const suspended=scans.length
  await page.clock.fastForward(1000000)
  assert.equal(scans.length,suspended)
  failDisk=true
  await hidden(false)
  await waitText('#notice','Disk scan failed')
  await waitText('#diskData','APFS private')
  await waitForTrigger(()=>scans.length>=suspended+2)
  assert.equal(scans.length,suspended+2)
  failDisk=false
  await page.waitForTimeout(250)
  await page.clock.fastForward(61000)
  await waitForTrigger(()=>scans.length===suspended+3)
  await find('#job').waitFor({state:'hidden',timeout:3000})
  assert.equal(await find('#notice').textContent(),'')
  assert(!requests.includes('resources.sample'))
  assert.deepEqual(errors,[])
  console.log('Panel PASS — automatic scans and cadence, reuse, English and Japanese, processes, TCP, Docker, export, cancellation, switches, pause, stale replies, 260–600px, light and dark')
} finally {deactivate();await browser.close();rmSync(temporary,{recursive:true,force:true})}
