import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as worker from '../src/worker.ts'
import { diagnosticPid, filterCaches, filterDocker, locate, sessionResolver, workspaceCatalog,
  type Workspace, type Context } from '../src/current.ts'
import { discover, type Catalog } from '../src/catalog.ts'
import { terminalGroup, type Group, empty } from '../src/metrics.ts'
import { attributeDocker } from '../src/docker.ts'
import type { CacheItem } from '../src/cache.ts'

const root='/local/checkout',other='/local/other'
const entry=(id:string,path:string,hostId:string|null='local'):Workspace=>
  ({id,path,hostId,name:'same name',branch:'main',kind:'worktree'})
const ctx=(workspaceId:string,...ids:string[]):Context=>
  ({workspaceId,branch:'main',displayName:'same name',terminals:ids.map(id=>({id}))})
const catalog:Catalog={roots:new Map([[root,root],[other,root]]),
  projects:new Map([[root,{id:root,name:'app',roots:[root,other].map(path=>({path,kind:'worktree',orca:true}))}]]),warnings:[]}
const task=(pid:number,ppid:number,at:number)=>({root,pid,ppid,name:'node',start:String(at),cpu:2,memory:100,read:10,write:20,inherited:false})
const group:Group={tasks:[task(15,12,15),task(13,12,13),task(12,1,12),task(14,13,14),task(18,13,8)],
  load:{...empty(),count:5,memory:500}}

test('workspace identity excludes names, branches, missing ids and remote hosts',()=>{
  const workspaces=[entry('a',root),entry('b',other,null),entry('c',root,'ssh:x')]
  assert.deepEqual(locate(ctx('b'),workspaces,catalog),{state:'local',workspace:workspaces[1],root:other})
  assert.equal(locate(ctx('c'),workspaces,catalog).state,'remote')
  assert.equal(locate(null,workspaces,catalog).state,'none')
  assert.equal(locate(ctx('irrelevant'),workspaces,catalog).state,'missing')
  assert.equal(locate(ctx('b'),[...workspaces,entry('b',root,'runtime:a')],catalog).state,'missing')
  assert.equal(locate(ctx('d'),[entry('d',root+'/child')],catalog).state,'missing')
})

test('accounting must have a fresh, unique, exact local workspace and a valid terminal PID',()=>{
  const worktreeId='host::'+root,session={pid:13,sessionId:'pty-1'}
  const report={ok:true,result:{collectedAt:10000,worktrees:[{worktreeId,sessions:[session]}]}}
  const id=()=>diagnosticPid(report,'identity:1',root,11000)
  assert.equal(id(),13)
  assert.equal(diagnosticPid(report,'identity:1',root+'2',11000),undefined)
  assert.equal(diagnosticPid(report,'identity:1',root,50000),undefined)
  session.pid=0
  assert.equal(id(),undefined)
  session.pid=13
  report.result.worktrees[0].sessions.push({pid:42,sessionId:'pty-2'})
  assert.equal(id(),undefined)
})

test('session skips neighbours, older children and reused PIDs. Missing tasks require shared fallback',()=>{
  const selected=terminalGroup(group,13,'13')!
  assert.deepEqual(selected.tasks.map(t=>t.pid),[13,14])
  assert.deepEqual(selected.load,{count:2,inherited:0,warming:0,memory:200,cpu:4,read:20,write:40})
  assert.equal(terminalGroup(group,13,'12'),undefined)
  assert.equal(terminalGroup({...group,tasks:group.tasks.slice(0,3)},13,'13'),undefined)
  assert.equal(terminalGroup(group,555,'13'),undefined)
})

test('resolve one terminal without polling diagnostics, fall back for chat, competing agents and lost evidence',async()=>{
  let calls=0,extra=false
  const resolver=sessionResolver(async()=>{calls++;return 13})
  const api={host:{call:async()=>({agents:[{terminalId:'a',sessionId:'s'},...(extra?[{terminalId:null}]:[])]})}} as unknown as OrcaWorkerApi
  const run=(context:Context,g=group)=>resolver.resolveGroup(api,context,root,g,new AbortController().signal,false,false)
  assert.equal((await run(ctx('w'))).reason,'no-terminal')
  assert.equal((await run(ctx('w','a','b'))).reason,'multiple')
  assert.equal(calls,0)
  assert.equal((await run(ctx('w','a'))).group.load.count,2)
  assert.equal((await run(ctx('w','a'))).group.load.memory,200)
  assert.equal(calls,1)
  const reused=group.tasks.map(t=>t.pid===13?{...t,start:'223'}:t)
  assert.equal((await run(ctx('w','a'),{...group,tasks:reused})).reason,'unverified')
  extra=true
  assert.equal((await run(ctx('w','a'))).reason,'multiple')
  assert.equal(calls,1)
})

test('cache and Docker projections remove sibling worktrees, unrelated records and machine totals',()=>{
  const roots=workspaceCatalog(catalog,root)
  assert.equal(roots.projects.size,2)
  const make=(owners:string[],size:number):CacheItem=>({kind:'model',store:'Ollama',location:'~/.ollama/models',label:'model',
    unit:'model',evidence:'Model ID',owners,files:size,allocated:size,exclusive:size,linked:0,unknown:0,latest:0,partial:false})
  const items=[make([other],10),make([root,other],20),make([],30),make([root],40)]
  const c=filterCaches({at:0,stores:4,files:100,allocated:100,exclusive:100,partial:false,items,warnings:[other]},root)
  assert.equal(c.files,60)
  assert.equal(c.allocated,60)
  assert.equal(c.items.length,2)
  assert(c.items[0].sharedWithOthers)
  assert(!JSON.stringify(c).includes(other))
  const d=attributeDocker(roots,{containers:[],disk:{LayersSize:99,BuildCacheUsage:{TotalSize:123,Items:[
    {ID:'in-scope',Type:'source.local',Description:'context: '+root},
    {ID:'not-ours',Type:'source.local',Description:'context: '+other},
    {ID:'unrelated',Type:'regular'}]}}})
  const limited=filterDocker(d,root)
  assert.deepEqual(limited.assets.map(a=>a.key),['build:in-scope'])
  assert.equal(limited.buildBytes,null)
  assert.equal(limited.imageBytes,null)
  assert(!JSON.stringify(limited).includes(other))
})

test('worker shares a native sample but keeps actual Git worktrees, disks, cursors and ports isolated',async()=>{
  const base=await mkdtemp(join(await realpath(tmpdir()),'orca-current-test-'))
  try {
    const main=join(base,'main'),linked=join(base,'linked')
    const git=(...args:string[])=>execFileSync('/usr/bin/git',args,{cwd:base,stdio:'pipe',
      env:{PATH:'/bin:/usr/bin',HOME:base,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}})
    git('init','-b','main','--template=',main)
    git('-C',main,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','initial')
    git('-C',main,'worktree','add','--detach',linked)
    await writeFile(join(linked,'local'),'here')
    await writeFile(join(main,'unrelated'),'there')
    const workspaces=[entry('w1',main),entry('w2',linked),entry('remote',linked,'ssh:elsewhere')]
    const project={id:'repo',hostId:'local',name:'demo',kind:'git' as const,path:main}
    assert.equal((await discover([project,...workspaces])).projects.size,1)
    const host=mockHost({capabilities:['workspace:read','settings:own','agent:read'],results:{
      'project.list':{projects:[project],truncated:false},'workspace.list':{workspaces,truncated:false},
      'workspace.readContext':ctx('w2')}})
    const a=spawn('/bin/sleep',['1.4'],{cwd:main}),b=spawn('/bin/sleep',['1.4'],{cwd:linked})
    const done=Promise.all([a,b].map(child=>new Promise(resolve=>child.once('exit',resolve))))
    const app=await mountWorker(worker,{host})
    try {
      const read=()=>app.request('resources.current',{refresh:false})
      const s=await read()
      assert(s.state==='ready')
      assert.equal(s.root,linked)
      assert.equal(s.mode,'workspace')
      assert.equal(s.reason,'no-terminal')
      assert(s.tasks.some(t=>t.pid===b.pid))
      assert(!s.tasks.some(t=>t.pid===a.pid))
      assert(!JSON.stringify(s).includes(main))
      const all=await app.request('resources.sample',{id:main,refresh:false})
      assert.equal(s.at,all.at)
      assert.equal(all.rows.length,1)
      assert(all.detail?.tasks.some(t=>t.pid===a.pid))
      assert(all.detail?.tasks.some(t=>t.pid===b.pid))
      const disk=await app.request('resources.disk',{id:linked,key:s.key})
      assert.equal(disk.total[0],2)
      assert.deepEqual(await app.request('resources.saved',{key:s.key}),{disk})
      await assert.rejects(app.request('resources.disk',{id:main,key:s.key}))
      const saved=await app.request('resources.cache',{key:s.key})
      assert(saved.ticket)
      host.respond('workspace.readContext',ctx('w1','t1','t2'))
      await assert.rejects(app.request('resources.saved',{key:s.key}))
      await assert.rejects(app.request('resources.ports',{id:linked,key:s.key}))
      const otherView=await read()
      assert(otherView.state==='ready')
      assert.equal(otherView.reason,'multiple')
      assert.notEqual(s.key,otherView.key)
      assert.equal(otherView.root,main)
      assert(!JSON.stringify(otherView).includes(linked))
      assert.deepEqual(await app.request('resources.saved',{key:otherView.key}),{})
      await assert.rejects(app.request('resources.cache',{ticket:saved.ticket,key:s.key}))
      host.respond('workspace.readContext',ctx('w2'))
      const restored=await read()
      assert(restored.state==='ready')
      assert.notEqual(restored.key,s.key)
      assert.deepEqual(await app.request('resources.saved',{key:restored.key}),{disk})
      host.respond('workspace.readContext',ctx('remote'))
      assert.deepEqual(await read(),{state:'remote'})
      host.respond('workspace.readContext',null)
      assert.deepEqual(await read(),{state:'none'})
      assert.deepEqual(app.refusals,[])
    } finally { await app.deactivate();await done }
  } finally {await rm(base,{recursive:true,force:true})}
})

test('a terminal launcher outside the root requires a verified parent start stamp for each child',()=>{
  const shell={...task(111,22,100),parentStart:'90'}
  const data:Group={tasks:[shell,task(112,111,114),task(220,15,130)],load:{...empty(),count:3}}
  assert.deepEqual(terminalGroup(data,22,'90')?.tasks.map(t=>t.pid),[111,112])
  assert.equal(terminalGroup(data,22,'91'),undefined)
  shell.parentStart='120'
  assert.equal(terminalGroup(data,22,'120'),undefined)
  shell.parentStart=''
  assert.equal(terminalGroup(data,22,'90'),undefined)
})

test('the current-user shell can prove a PTY parent with its own POSIX session ID',async()=>{
  const shell={...task(111,22,100),sid:22}
  const data:Group={tasks:[shell,task(112,111,114),task(220,15,130)],load:{...empty(),count:3}}
  const api={host:{call:async()=>({agents:[]})}} as unknown as OrcaWorkerApi
  const resolve=sessionResolver(async()=>22)
  const read=()=>resolve.resolveGroup(api,ctx('workspace','a'),root,data,new AbortController().signal,false,false)
  assert.deepEqual((await read()).group.tasks.map(t=>t.pid),[111,112])
  shell.sid=111
  assert.equal((await read()).reason,'unverified')
  shell.sid=22
  shell.start='200'
  assert.equal((await read()).reason,'unverified')
})
