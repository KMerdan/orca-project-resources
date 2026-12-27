import { assert, test } from 'orca/testing'
import { rpc, startAgent } from '../src/agent.ts'
import { Inventory } from '../src/inventory.ts'
import type { Disk } from '../src/disk.ts'
import type { CacheItem } from '../src/cache.ts'
import { mkdtemp, mkdir, rm, writeFile, readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'

const now=1800000000000,root='/Code/Å',nested=root+'/nested',other='/Code/Other'
const catalog={roots:new Map([root,nested,other].map(s=>[s,s])),projects:new Map(),warnings:[]}
const d:Disk={at:now,pending:false,errors:0,mounts:0,stopped:0,symlinks:2,expected:1,visited:1,
  top:[[500,60,root+'/build'],[50,90,other+'/build']],
  total:[8,800,500,300,0,60],groups:Array.from({length:6},(_,i)=>i===3?[8,800,500,300,0,60]:[0,0,0,0,0,0])}
function cache(sharedWithOthers:boolean):CacheItem {
  return {kind:'model',store:'Ollama',location:'/sensitive-store',label:'secret model',unit:'hidden',
    owners:[root],evidence:'private',sharedWithOthers,files:1,allocated:100,exclusive:80,linked:0,unknown:0,latest:0,partial:false}
}

test('inventory never turns an unobserved nested checkout, an expired reading or an unknown path into a measured zero',()=>{
  const i=new Inventory()
  assert.equal(i.query('all').status,'warming')
  i.reset(catalog)
  i.remember(root,{disk:{...d,pending:true}})
  assert.equal(i.query(root,now).status,'missing')
  i.remember(root,{disk:d})
  assert.equal(i.query(nested+'/build',now).status,'missing')
  assert.equal(i.query(root+'x',now).status,'unregistered')
  assert.throws(()=>i.query(root+'/../something'))
  const a=i.query(root.normalize('NFD')+'/src',now)
  assert('disk' in a && a.disk.state==='fresh')
  assert.equal(a.disk.allocatedBytes,800)
  assert.equal(a.disk.hardLinkedBytes,300)
  assert.equal(a.disk.generatedPrivateBytes,500)
  assert.equal(a.disk.categories.build.privateBytes,500)
  assert.deepEqual(a.disk.directories,[{relativePath:'build',privateBytes:500,latestMtimeSeconds:60}])
  assert(!JSON.stringify(a).includes(other))
  assert.equal(i.query(root,now-1).status,'stale')
  assert.equal(i.query(root,now+300000).status,'stale')
  assert.equal(i.query(root,now+86400000).status,'missing')
  i.reset()
  assert.equal(i.query(root).status,'warming')
})

test('cached components have independent ages, partial flags and redacted projections',()=>{
  const i=new Inventory()
  i.reset(catalog)
  i.remember(root,{disk:{...d,errors:1},cache:{files:2,stores:1,at:now,items:[cache(false),cache(true)],
    warnings:['private'],partial:false,allocated:200,exclusive:160},
    docker:{at:now,assets:[{kind:'build',key:'build:private',name:'private',manual:[],owners:[root],
      evidence:[],uncertain:true,refs:2,size:90,shared:80,sharedStorage:true,inUse:true}],
      buildBytes:null,imageBytes:null,warnings:[]}})
  const a=i.query(root,now+400000)
  assert('disk' in a && a.disk.state==='stale' && a.disk.partial)
  assert(a.externalCache.state==='fresh' && a.externalCache.partial)
  assert.equal(a.externalCache.allocatedBytes,200)
  assert.equal(a.externalCache.sharedBytes,100)
  assert(a.docker.state==='fresh' && a.docker.partial && a.docker.largest[0].inUse)
  assert(!/sensitive-store|secret model|build:private|"private"/.test(JSON.stringify(a)))
  i.forget('cache')
  const b=i.query(root,now)
  assert('externalCache' in b && b.externalCache.state==='missing')
  const all=i.query('all',now)
  assert('coverage' in all)
  assert.deepEqual(all.coverage,{indexed:3,measured:1,missing:2,stale:0,partial:1})
  assert(!JSON.stringify(all).includes(other))
  assert(!JSON.stringify(all).includes('Ollama'))
})

test('MCP discovery, initialize, errors and notifications cannot trigger work or run arbitrary commands',()=>{
  let reads=0
  const call=(method:string,params:unknown={})=>JSON.parse(JSON.stringify(rpc(
    JSON.stringify({jsonrpc:'2.0',method,id:2,params}),workspace=>{reads++;return {workspace}})))
  assert.equal(call('initialize',{protocolVersion:'2025-11-25'}).result.protocolVersion,'2025-11-25')
  assert.equal(call('server/discover').result.resultType,'complete')
  const list=call('tools/list').result.tools
  assert.equal(list.length,1)
  assert(list[0].annotations.readOnlyHint)
  assert.equal(rpc('{"jsonrpc":"2.0","method":"notifications/initialized"}',()=>{}),undefined)
  assert.equal(call('cleanup').error.code,-32601)
  for (const args of [{workspace:root,refresh:true},{workspace:'../a'},{workspace:'all\nremove'},null])
    assert.equal(call('tools/call',{name:list[0].name,arguments:args}).error.code,-32602)
  assert.equal(reads,0)
  assert.equal(JSON.parse(call('tools/call',{name:list[0].name,arguments:{workspace:root}}).result.content[0].text).workspace,root)
  assert.equal(Number(reads),1)
})

test('private socket refuses conflicting listeners, unsafe directory modes and non-socket entries',async()=>{
  const home=await mkdtemp('/private/tmp/pr-test-')
  try {
    const dir=join(home,'Library/Caches/project-resources')
    await mkdir(dir,{recursive:true,mode:0o755})
    const i=new Inventory()
    await assert.rejects(startAgent(i,home),/Private directory/)
    await rm(dir,{recursive:true})
    const stop=await startAgent(i,home)
    try {
      assert.equal((await lstat(dir)).mode&0o777,0o700)
      await assert.rejects(startAgent(i,home),/in use/)
    } finally {stop()}
    const path=join(dir,'agent.sock')
    await writeFile(path,'keep')
    await assert.rejects(startAgent(i,home),/unavailable/)
    assert.equal(await readFile(path,'utf8'),'keep')
  } finally {await rm(home,{recursive:true,force:true})}
})
