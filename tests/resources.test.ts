import { assert, test, mockHost, mountWorker } from 'orca/testing'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, link, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discover, rootFor } from '../src/catalog.ts'
import type { Frame } from '../src/metrics.ts'
import { measure } from '../src/disk.ts'
import { probe, verify } from '../src/transport.ts'
import type { Ports } from '../src/probe.ts'
import { parseDockerPs, parseDockerStats } from '../src/worktree-load.ts'
import * as worker from '../src/worker.ts'

function local(...paths:string[]) {
  return paths.map((path,i)=>({path,kind:'folder' as const,hostId:'local',id:'test'+i,name:'Test '+i}))
}

async function fixture(fn:(base:string, pool:string) => Promise<void>) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'project-resources-'))
  try {
    const pool = join(base,'pool')
    await mkdir(pool)
    await fn(base,pool)
  } finally { await rm(base,{ recursive:true,force:true }) }
}

test('real Git checkout, reciprocal worktree links, invalid records and remote hosts', () =>
  fixture(async (base,pool) => {
    const main = join(pool,'machine')
    const linked = join(pool,'misc','机器 A')
    const external = join(base,'external')
    await mkdir(main)
    const git = (...args:string[]) => execFileSync('/usr/bin/git',args,{ cwd:main, stdio:'pipe',
      env:{ PATH:'/usr/bin:/bin', HOME:base, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null' } })
    git('init','-b','main','--template=')
    git('-c','user.name=test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','initial')
    git('worktree','add','--detach',linked)
    git('worktree','add','--detach',external)
    await mkdir(join(pool,'machine-2'))
    await symlink(main,join(pool,'alias'))
    const untrusted = join(base,'unrelated')
    await mkdir(untrusted)
    const c = await discover([...local(main,join(pool,'misc'),join(pool,'machine-2')),{hostId:'ssh:x',path:untrusted,kind:'git'},
      {hostId:'local',path:linked,kind:'worktree'}])
    assert.equal(c.projects.size,3)
    assert.equal(c.projects.get(main)?.roots.length,3)
    assert.equal(c.roots.get(linked),main)
    assert.equal(c.roots.get(external),main)
    assert(c.projects.get(main)!.roots.find(r => r.path === linked)!.orca)
    assert.equal(rootFor(c.roots,linked+'/src'),linked)
    assert.equal(rootFor(c.roots,main+'-22'),undefined)
    assert.equal(rootFor(c.roots,main+'-2/sub'),main+'-2')
    assert.equal(c.roots.get(untrusted),undefined)
    await writeFile(join(external,'.git'),'gitdir: /stale\n')
    const stale = await discover(local(main))
    assert(!stale.roots.has(external))
    assert(stale.warnings.length)
  }))

test('manual binding accepts exact directories, rejects broad roots and missing targets', () =>
  fixture(async (base,pool) => {
    const p = join(pool,'p'), alias = join(base,'alias')
    await mkdir(p); await mkdir(alias)
    const c = await discover(local(p),JSON.stringify({[alias]:p,[pool]:p,'/':p}))
    assert.equal(c.roots.get(alias),p)
    assert.equal(c.roots.size,2)
    assert(c.warnings.length)
    assert((await discover(local(p),'invalid')).warnings.length)
    assert((await discover(local(p),JSON.stringify({[alias]:p+'2'}))).warnings.length)
  }))

test('macOS APFS metadata, hard links, cloned files, ignored symlinks, partitioned roots and cancellation', () =>
  fixture(async (base,pool) => {
    const p = join(pool,'p'), nested = join(p,'other'), b = join(pool,'b')
    const cache = join(p,'.cache'), file = join(cache,'data')
    await mkdir(cache,{recursive:true}); await mkdir(b); await mkdir(nested)
    await writeFile(file,randomBytes(65536))
    await link(file,join(cache,'hardlink'))
    await writeFile(join(p,'regular'),randomBytes(65536))
    await writeFile(join(nested,'only-once'),randomBytes(131072))
    await symlink(base,join(cache,'loop'))
    await writeFile(join(cache,'original'),randomBytes(524288))
    execFileSync('/bin/cp',['-c',join(cache,'original'),join(cache,'clone')])
    const c = await discover(local(p,b),JSON.stringify({[nested]:b}))
    const a = await measure(c,p)
    const sub = await measure(c,b)
    assert.equal(a.errors,0)
    assert.equal(a.symlinks,1)
    assert.equal(a.total[0],5)
    assert.equal(a.groups[4][0],4)
    assert.equal(a.total[3],2*(await stat(file)).blocks*512)
    assert(a.total[2] < a.total[1] - a.total[3])
    assert.equal(sub.total[0],1)
    assert.equal(sub.visited,2)
    await assert.rejects(measure(c,'/unknown'))
    await assert.rejects(measure(c,p,AbortSignal.abort()))
    await assert.rejects(probe(['disk',join(cache,'loop')]))
  }))

test('native sampler and TCP listener agree on the current PID and reject a different start time', async () => {
  const srv = createServer()
  try {
    await new Promise<void>((done,fail) => srv.once('error',fail).listen(0,'127.0.0.1',done))
    const addr = srv.address()
    assert(addr && typeof addr !== 'string')
    const curr = await probe<Frame>(['sample',process.cwd()])
    const own = curr.groups[process.cwd()]?.tasks.find(p => p.pid === process.pid)!
    assert(own && own.memory > 0 && own.root === process.cwd())
    assert(!("command" in own))
    const list = await probe<Ports>(['ports',String(process.pid),own.start])
    assert(list.items.some(([pid,port]) => pid === process.pid && port === addr.port))
    assert.equal((await probe<Ports>(['ports',String(process.pid),'0'])).items.length,0)
  } finally { srv.close() }
})

test('refuse a modified executable, link or writable probe', () =>
  fixture(async (base) => {
    const p = join(base,'probe')
    await writeFile(p,'',{mode:0o700})
    const hash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    await verify(p,hash)
    await symlink(p,p+'-link')
    await assert.rejects(verify(p+'-link',hash))
    await chmod(p,0o777)
    await assert.rejects(verify(p,hash))
    await chmod(p,0o700)
    await writeFile(p,'changed')
    await assert.rejects(verify(p,hash))
  }))

test('Docker tabular parsers preserve spaces and binary units', () => {
  assert.equal(parseDockerPs('a\t/tmp/A B\thello\tworld\n')[0].workingDir,'/tmp/A B')
  assert.deepEqual(parseDockerStats('a\t1.2%\t5.5MiB / 8GiB\n').get('a'),{cpu:1.2,memory:5767168})
})

test('Orca mounts the actual worker, coalesces samples, scopes disk requests and caches results', () =>
  fixture(async (base,pool) => {
    const p = join(pool,'demo')
    await mkdir(p)
    await writeFile(join(p,'fixture'),'content')
    const host = mockHost({settings:{},capabilities:['workspace:read','settings:own'],
      results:{'workspace.list':{workspaces:[],truncated:false},'project.list':{projects:local(p),truncated:false}}})
    const app = await mountWorker(worker,{host})
    try {
      const request = () => app.request('resources.sample',{id:p,refresh:false})
      const [a,b] = await Promise.all([request(),request()])
      assert.equal(a.at,b.at)
      assert.equal(a.rows.length,1)
      assert.equal(a.rows[0].disk,null)
      assert.equal(a.detail?.id,p)
      assert.deepEqual(a.warnings,[])
      assert.deepEqual(app.refusals,[])
      await assert.rejects(app.request('resources.disk',{id:base}))
      const started=await app.request('resources.cache',{})
      assert(started.ticket)
      await assert.rejects(app.request('resources.cache',{ticket:'stale'}))
      await assert.rejects(app.request('resources.disk',{id:p}))
      await app.request('resources.cancel',{ticket:started.ticket})
      await assert.rejects(app.request('resources.cache',{ticket:started.ticket}))
      const disk = await app.request('resources.disk',{id:p})
      assert.equal(disk.total[0],1)
      assert.equal((await request()).rows[0].disk?.bytes,disk.total[2])
    } finally { await app.deactivate() }
  }))

test('native prefilter matches path boundaries and returns no unrelated working directories', async () => {
  const cwd = process.cwd()
  const parent = join(cwd,'..')
  const view = await probe<Frame>(['sample',parent,parent,cwd])
  assert.equal(view.groups[cwd].tasks.find(p => p.pid === process.pid)?.root,cwd)
  assert(Object.keys(view.groups).every(p => p===cwd || p===parent))
  const unrelated = await probe<Frame>(['sample',parent,cwd.slice(0,-1)])
  assert(!Object.values(unrelated.groups).some(g => g.tasks.some(t => t.pid === process.pid)))
  assert(unrelated.ignored!.count > 0)
})

test('pipe collector emits exactly one requested sample and exits after 4.5 seconds of silence', async () => {
  const child = spawn('./bin/probe',['serve',process.cwd(),process.cwd()],{timeout:8000})
  const start = performance.now()
  let out = ''
  child.stdout.on('data',chunk => {out += chunk})
  const done = new Promise<number|null>((resolve,reject) => {
    child.on('error',reject).on('close',code => resolve(code))
  })
  child.stdin.write('s')
  assert.equal(await done,0)
  assert(performance.now()-start >= 4400)
  const view = JSON.parse(out) as Frame
  assert(view.groups[process.cwd()].tasks.some(p => p.pid === process.pid))
  assert.equal(out.trim().split('\n').length,1)
})

test('large projects use resumable frames, preserve the last snapshot and reject stale tickets', () =>
  fixture(async (base,pool)=>{
    const p=join(pool,'app')
    await mkdir(p)
    const bindings:Record<string,string>={}
    for (let i=0;i<4;i++) {
      const path=join(base,'external-'+i)
      await mkdir(path)
      await writeFile(join(path,'data'),'sample')
      bindings[path]=p
    }
    const host=mockHost({settings:{bindings:JSON.stringify(bindings)},capabilities:['settings:own','workspace:read'],
      results:{'project.list':{projects:local(p),truncated:false},'workspace.list':{workspaces:[],truncated:false}}})
    const app=await mountWorker(worker,{host})
    try {
      const view=()=>app.request('resources.sample',{id:p,refresh:false})
      assert.equal((await view()).detail!.roots.length,5)
      let result=await app.request('resources.disk',{id:p})
      assert(result.pending && result.ticket)
      assert.equal((await view()).detail!.disk,null)
      const ticket=result.ticket!
      await assert.rejects(app.request('resources.disk',{id:p,ticket:'wrong'}))
      let frames=1
      while(result.pending && frames<10) {
        result=await app.request('resources.disk',{id:p,ticket})
        frames++
      }
      assert.equal(frames,5)
      assert(!result.pending)
      assert.equal(result.visited,5)
      assert.equal(result.total[0],4)
      assert.equal((await view()).detail!.disk?.visited,5)
      const next=await app.request('resources.disk',{id:p})
      assert(next.ticket && next.ticket!==ticket)
      await app.request('resources.cancel',{ticket:next.ticket!})
      await assert.rejects(app.request('resources.disk',{id:p,ticket:next.ticket}))
      assert.equal((await view()).detail!.disk?.at,result.at)
    } finally { await app.deactivate() }
  }))

test('Orca is the only default: local Git, folder and workspace paths work without any pool', () =>
  fixture(async (base,pool) => {
    const git=join(base,'git'), folder=join(base,'folder'), wt=join(base,'wt')
    await mkdir(join(git,'.git'),{recursive:true})
    await mkdir(folder); await mkdir(wt); await mkdir(join(pool,'unselected'))
    const host=mockHost({settings:{},capabilities:['workspace:read','settings:own'],results:{
      'project.list':{projects:[
        {id:'git',hostId:'local',name:'My repository',kind:'git',path:git},
        {id:'folder',hostId:'local',name:'Display name',kind:'folder',path:folder},
        {id:'away',hostId:'ssh:abc',kind:'git',name:'Remote',path:pool}],truncated:false},
      'workspace.list':{workspaces:[{id:'w1',name:'Folder',branch:null,hostId:null,path:folder,kind:'folder'},
        {id:'w2',name:'Working tree',branch:'main',hostId:'local',kind:'worktree',path:wt}],truncated:false}
    }})
    const app=await mountWorker(worker,{host})
    try {
      const a=await app.request('resources.sample',{id:folder,refresh:false})
      assert(!('pools' in a) && !('folders' in a))
      assert.equal(a.rows.length,3)
      assert(a.rows.every(r=>r.orca))
      assert.equal(a.rows.find(r=>r.id===folder)?.name,'Display name')
      assert(!a.rows.some(r=>r.id===pool))
      assert.equal(a.detail?.roots.length,1)
      assert.deepEqual(a.warnings,[])
    } finally {await app.deactivate()}
  }))

test('retired project collection settings never add projects, aliases cannot steal a host project', () =>
  fixture(async (base,pool)=>{
    const standalone=join(base,'custom'), visible=join(base,'orca')
    for (const dir of [standalone,visible,join(pool,'ignored')]) await mkdir(dir)
    for (const setting of [pool,JSON.stringify([pool]),JSON.stringify({pools:[pool],folders:[standalone]})]) {
      const host=mockHost({settings:{pool:setting},capabilities:['workspace:read','settings:own'],
        results:{'project.list':{projects:local(visible),truncated:false},'workspace.list':{workspaces:[],truncated:false}}})
      const app=await mountWorker(worker,{host})
      try {
        const frame=await app.request('resources.sample',{id:'',refresh:true})
        assert.deepEqual(frame.rows.map(r=>r.id),[visible])
        assert(!('pools' in frame) && !('folders' in frame))
      } finally { await app.deactivate() }
    }
    const c=await discover(local(standalone,visible),JSON.stringify({[standalone]:visible}))
    assert.equal(c.roots.get(standalone),standalone)
    assert(c.warnings.length)
  }))

test('nested Orca folders keep disjoint APFS counts even for duplicate projects', () =>
  fixture(async (_,pool)=>{
    const top=join(pool,'app'), nested=join(top,'child-projects'), child=join(nested,'api')
    await mkdir(child,{recursive:true})
    await writeFile(join(top,'root'),'A'); await writeFile(join(child,'other'),'B')
    const c=await discover(local(top,child,child))
    assert.equal(c.projects.size,2)
    assert.equal((await measure(c,top)).total[0],1)
    assert.equal((await measure(c,child)).total[0],1)
  }))

test('empty Orca list skips process enumeration even with old settings',async ()=>{
  const host=mockHost({settings:{pool:'relative'},capabilities:['workspace:read','settings:own'],
    results:{'project.list':{projects:[],truncated:false},'workspace.list':{workspaces:[],truncated:false}}})
  const app=await mountWorker(worker,{host})
  try {
    const v=await app.request('resources.sample',{id:'',refresh:false})
    assert.equal(v.roots,0)
    assert.equal(v.rows.length,0)
    assert.equal(v.all.count,0)
    assert.equal(v.ignored.count,0)
    assert.deepEqual(v.warnings,[])
    await assert.rejects(app.request('resources.disk',{id:'/'}))
    await assert.rejects(app.request('resources.docker'))
    assert.equal((await app.request('resources.cache',{})).result?.stores,0)
  } finally {await app.deactivate()}
})

test('adding a nested project invalidates only the affected parent and preserves another in-flight scan', () =>
  fixture(async (base,pool)=>{
    const parent=join(pool,'parent'),nested=join(parent,'nested'),other=join(pool,'other'),alias=join(base,'extra')
    await mkdir(nested,{recursive:true});await mkdir(other);await mkdir(alias)
    await writeFile(join(nested,'one'),'A');await writeFile(join(alias,'two'),'B')
    const host=mockHost({settings:{bindings:JSON.stringify({[alias]:other})},capabilities:['workspace:read','settings:own'],
      results:{'project.list':{projects:local(parent,other),truncated:false},'workspace.list':{workspaces:[],truncated:false}}})
    const app=await mountWorker(worker,{host})
    const refresh=()=>app.request('resources.sample',{id:'',refresh:true})
    try {
      await refresh()
      const old=await app.request('resources.disk',{id:parent})
      assert.equal(old.total[0],1)
      const first=await app.request('resources.disk',{id:other})
      assert(first.ticket)
      host.respond('project.list',{projects:local(parent,other,nested),truncated:false})
      const changed=await refresh()
      assert.equal(changed.rows.length,3)
      assert.equal(changed.rows.find(r=>r.id===parent)?.disk,null)
      const next=await app.request('resources.disk',{id:other,ticket:first.ticket})
      assert.equal(next.total[0],1)
      assert.equal((await app.request('resources.disk',{id:parent})).total[0],0)
      assert.equal((await app.request('resources.disk',{id:nested})).total[0],1)
      host.respond('project.list',{projects:local(parent,other),truncated:false})
      const final=await refresh()
      assert.equal(final.rows.length,2)
      assert.equal(final.rows.find(r=>r.id===other)?.disk?.at,next.at)
      assert.equal(final.rows.find(r=>r.id===parent)?.disk,null)
    } finally {await app.deactivate()}
  }))


test('local model files, build output and cache files are partitioned without counting a model under dependencies twice',()=>
  fixture(async(_,pool)=>{
    const app=join(pool,'demo')
    await mkdir(join(app,'dist'),{recursive:true})
    await mkdir(join(app,'node_modules'))
    for(const path of ['dist/main.js','node_modules/weights.onnx','test.safetensors','extra.gguf','app.tsbuildinfo','config.json'])
      await writeFile(join(app,path),'payload')
    const c=await discover(local(app))
    const d=await measure(c,app)
    assert.deepEqual(d.groups.map(g=>g[0]),[1,0,1,1,1,2])
    assert.equal(d.total[0],6)
  }))
