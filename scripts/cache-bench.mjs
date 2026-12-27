// Opt-in read-only local regression. Emit aggregate measurements only.
import { bridge } from './dev-host.mjs'
import { deactivate } from '../dist/project-resources/src/worker.mjs'
import { strict as assert } from 'node:assert'
const focused=process.argv.includes('--current')
const worker=bridge(undefined,{context:{workspaceId:'test',branch:'main',displayName:'sample',terminals:[]},
  workspaces:[{id:'test',name:'sample',kind:'folder',hostId:'local',path:process.cwd(),branch:null}]})
try {
  const view=await worker('resources.sample',{id:'',refresh:true})
  const current=await worker('resources.current',{refresh:false})
  assert.equal(current.state,'ready')
  assert.equal(current.root,process.cwd())
  const scope=focused?{key:current.key}:{}
  const docker=await worker('resources.docker',scope)
  if (focused) {
    assert.equal(docker.imageBytes,null)
    assert.equal(docker.buildBytes,null)
    for(const asset of docker.assets) assert.deepEqual(asset.owners,[current.root])
  }
  const builds=docker.assets.filter(a=>a.kind==='build')
  const summary={projects:view.rows.length,roots:view.roots,builds:builds.length,buildBytes:docker.buildBytes,
    inUse:builds.filter(c=>c.inUse).length,shared:builds.filter(c=>c.sharedStorage).length,
    buildsWithProject:builds.filter(c=>c.owners.length).length,dockerWarnings:docker.warnings.length}
  const start=performance.now()
  let n=0,max=0,last=start,resp
  do {
    resp=await worker('resources.cache',{...scope,ticket:resp?.ticket})
    n++
    max=Math.max(max,performance.now()-last)
    if(!resp.result) console.error(resp.message)
    last=performance.now()
  }while(!resp.result)
  const {items,...data}=resp.result
  if (focused) {
    for(const item of items) assert.deepEqual(item.owners,[current.root])
    for(const p of view.rows) if (p.id!==current.root && !current.root.startsWith(p.id+'/'))
      assert(!JSON.stringify(resp.result).includes(p.id))
  }
  const groups={}
  const sum=(items,key)=>items.reduce((n,a)=>n+a[key],0)
  for (const a of items) {
    const entry=(groups[a.store]??={units:0,linkedToProjects:0,allocated:0,exclusive:0,linkedAllocation:0})
    entry.units++
    if(a.owners.length) {entry.linkedToProjects++;entry.linkedAllocation+=a.allocated}
    entry.allocated+=a.allocated
    entry.exclusive+=a.exclusive
  }
  for (const key of ['allocated','exclusive','files']) assert.equal(sum(items,key),data[key])
  const linked=items.filter(a=>a.owners.length)
  const matched={projects:new Set(linked.flatMap(a=>a.owners)).size,units:linked.length,
    allocated:sum(linked,'allocated'),exclusive:sum(linked,'exclusive'),
    sharedAllocation:sum(linked.filter(a=>a.sharedWithOthers||a.owners.length>1),'allocated')}
  console.log(JSON.stringify({scope:focused?'current':'catalog',...summary,...data,matched,requests:n,ms:Math.round(performance.now()-start),maxMs:Math.round(max),groups},null,2))
} finally {deactivate()}
