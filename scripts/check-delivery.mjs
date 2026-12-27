// Exercise the actual source entry in two fresh Node processes. The temporary
// plugin has no bin/, toolchain, agent settings or previously installed helper.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const mode=process.argv[2]
const sum=bytes=>createHash('sha256').update(bytes).digest('hex')
if (mode!=='first' && mode!=='offline') {
  const root=mkdtempSync('/private/tmp/pr-delivery-')
  try {
    const artifact=mode==='--artifact'?process.argv[3]:undefined
    if (mode==='--artifact') assert(artifact,'Expected a CI artifact directory')
    const fixture=mode==='--fixture' || !!artifact
    const plugin=join(root,'plugin')
    mkdirSync(plugin)
    cpSync('src',join(plugin,'src'),{recursive:true})
    cpSync('orca-plugin.json',join(plugin,'orca-plugin.json'))
    mkdirSync(join(plugin,'native'))
    mkdirSync(join(root,'workspace'))
    writeFileSync(join(root,'workspace','README.md'),'test')
    const record=join(plugin,'native/collector.json')
    let tested
    if (artifact) {
      const index=JSON.parse(readFileSync(join(artifact,'collector.json')))
      assert.equal(index.source,execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim())
      const target='darwin-'+process.arch
      const binary=readFileSync(join(artifact,'project-resources-probe-'+target))
      tested=sum(binary)
      assert.equal(tested,index.targets[target].sha256)
      writeFileSync(join(root,'fixture'),binary)
      writeFileSync(record,JSON.stringify(index))
    } else if (fixture) {
      const binary=readFileSync('bin/probe')
      const target='darwin-'+process.arch
      writeFileSync(join(root,'fixture'),binary)
      writeFileSync(record,JSON.stringify({version:JSON.parse(readFileSync('orca-plugin.json')).version,source:'a'.repeat(40),
        targets:{[target]:{size:binary.length,sha256:sum(binary)}}}))
    } else cpSync(mode||'native/collector.json',record)
    for (const phase of ['first','offline']) {
      execFileSync(process.execPath,['--experimental-transform-types',import.meta.filename,phase,
        fixture?'fixture':'public'],{cwd:plugin,stdio:'inherit',timeout:55000,
        env:{HOME:root,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}})
    }
    if (tested) console.log('Tested SHA-256',tested)
  } finally { rmSync(root,{recursive:true,force:true}) }
} else {
  const home=process.env.HOME
  assert(home && /^\/private\/tmp\/pr-delivery-[a-zA-Z0-9]+$/.test(home) && process.cwd()===join(home,'plugin'))
  const workspace=join(home,'workspace')
  const index=JSON.parse(readFileSync('native/collector.json'))
  const {pathToFileURL}=await import('node:url')
  const modulePath=file=>pathToFileURL(join(process.cwd(),'src',file)).href
  const {hostTarget,selectRelease}=await import(modulePath('collector.ts'))
  const r=selectRelease(index,hostTarget())
  const {version,main:entry}=JSON.parse(readFileSync('orca-plugin.json'))
  assert.equal(r.version,version)
  const url='https://github.com/KMerdan/orca-project-resources/releases/download/v'+version+
    '/project-resources-probe-'+r.target
  const requests=[],fetchFromNetwork=globalThis.fetch
  globalThis.fetch=async(input,init)=>{
    requests.push(String(input))
    assert.equal(mode,'first','Unexpected network access on restart')
    if (requests.length===1) assert.equal(String(input),url)
    if (process.argv[3]==='fixture') return new Response(readFileSync(join(home,'fixture')))
    return fetchFromNetwork(input,init)
  }
  const plugin=await import(pathToFileURL(join(process.cwd(),entry)).href)
  const handlers=new Map(),statuses=[]
  const paths={projects:[],workspaces:[{id:'demo',hostId:'local',path:workspace,name:'Demo',kind:'folder'}]}
  await plugin.default({
    events:{on(){}},log:message=>{throw Error(message)},
    panels:{handle(name,fn){handlers.set(name,fn)}},
    settings:{get:async()=>({}),onDidChange(){}},
    host:{call:async(method,data)=>method==='statusBar.update'?statuses.push(data):
      method==='workspace.readContext'?{workspaceId:'demo',displayName:'Demo',terminals:[]}:paths}
  })
  try {
    // No panel or agent call initiates the first install in this test.
    for(let i=0;i<175 && !statuses.some(x=>x.text.includes('MB'));i++) await wait(200)
    assert(statuses.some(x=>x.text.includes('MB')),'Background measurement did not complete')
    const options={signal:new AbortController().signal}
    const current=await handlers.get('resources.current')({refresh:true},options)
    assert.equal(current.state,'ready')
    const saved=await handlers.get('resources.saved')({key:current.key},options)
    assert.equal(saved.disk.total[0],1)
    assert.equal(requests.filter(x=>x===url).length,mode==='first'?1:0)
    if (mode==='offline') assert.equal(requests.length,0)
    const cache=join(home,'Library/Caches/project-resources')
    assert.deepEqual(readdirSync(cache).filter(x=>x.startsWith('probe-')),['probe-'+r.sha256])
    assert.equal(sum(readFileSync(join(cache,'probe-'+r.sha256))),r.sha256)
    console.log(mode,process.argv[3],'v'+version,r.target,r.size,'bytes, background disk and live process readings OK')
  } finally {plugin.deactivate()}
}
