import { assert, test } from 'orca/testing'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attributeDocker, readEngine, type DockerInput } from '../src/docker.ts'
import { readDockerLinks } from '../src/scope.ts'
import type { Catalog } from '../src/catalog.ts'

const a='/work/alpha',b='/work/beta',wt='/trees/alpha other'
const catalog:Catalog={projects:new Map(),roots:new Map([[a,a],[b,b],[wt,a]]),warnings:[]}
const image='sha256:'+'f'.repeat(64), one='1'.repeat(64), two='2'.repeat(64)
const labels=(cwd:string)=>({'com.docker.compose.project.working_dir':cwd})
const data=():DockerInput=>({
  containers:[
    {Id:one,ImageID:image,Names:['/worker'],Labels:labels(wt+'/ops'),State:'running',
      Mounts:[{Type:'volume',Name:'db'},{Type:'volume',Name:'db'}]},
    {Id:two,ImageID:image,Names:['/earlier'],State:'exited',Labels:labels(b)}],
  disk:{LayersSize:80,Images:[
    {Id:image,RepoTags:['app:latest','app:v1'],Size:100,SharedSize:20,Containers:2},
    {Id:image,RepoTags:['app:v1'],Size:100,SharedSize:20,Containers:2}],
    Volumes:[{Name:'db',UsageData:{Size:120,RefCount:1}}]},
  stats:new Map([[one,{memory:33,cpu:4}]])
})

test('Docker shares by image ID across worktrees, projects, tags and stopped containers',()=>{
  const d=attributeDocker(catalog,data())
  assert.equal(d.assets.length,4)
  const img=d.assets.find(row=>row.kind==='image')!
  assert.deepEqual(img.owners,[a,b])
  assert.equal(img.size,100)
  assert.equal(img.shared,20)
  assert.equal(img.refs,2)
  assert(!img.uncertain)
  const vol=d.assets.find(row=>row.kind==='volume')!
  assert.equal(vol.refs,1)
  assert.equal(vol.size,120)
  assert.deepEqual(vol.owners,[a])
  assert.equal(d.imageBytes,80)
  assert.equal(d.assets.find(r=>r.name==='worker')?.cpu,4)
  assert.equal(d.assets.find(r=>r.name==='earlier')?.state,'exited')
  assert(!JSON.stringify(d).includes(wt))
})

test('unknown owners remain uncertain, unrelated names are not evidence, missing images do not create phantom rows',()=>{
  const input=data()
  input.containers[1].Labels={'com.docker.compose.project':'alpha'}
  const snap=attributeDocker(catalog,input)
  const img=snap.assets.find(r=>r.kind==='image')!
  assert.deepEqual(img.owners,[a])
  assert(img.uncertain)
  assert.equal(snap.assets.find(r=>r.name==='earlier')!.owners.length,0)
  input.disk.Images=[]
  const absent=attributeDocker(catalog,input)
  assert(!absent.assets.some(r=>r.kind==='image'))
  assert.equal(absent.assets.filter(r=>r.missingImage).length,2)
  assert(absent.warnings.length)
})

test('manual links are additive, unknown sizes stay unknown and mount evidence stays qualified',()=>{
  const input=data()
  input.containers[0].Labels={}
  input.containers[1].Labels={}
  input.containers[1].Mounts=[{Type:'bind',Source:b+'/src'}]
  input.disk.Volumes=[{Name:'db',UsageData:{Size:-1,RefCount:1}}]
  input.disk.Images=[{Id:image,Size:99,SharedSize:-1}]
  const links=JSON.stringify({['container:'+one]:[wt],['image:'+image]:[a],'volume:db':[b]})
  const snap=attributeDocker(catalog,input,links)
  const vol=snap.assets.find(r=>r.kind==='volume')!
  assert.deepEqual(vol.manual,[b])
  assert.deepEqual(vol.owners,[b,a])
  assert.equal(vol.size,null)
  const img=snap.assets.find(r=>r.kind==='image')!
  assert.deepEqual(img.owners,[a,b])
  assert.equal(img.shared,null)
  assert(img.uncertain)
  assert.throws(()=>readDockerLinks('{"image:tag":["/work/beta"]}'))
  assert(attributeDocker(catalog,input,'oops').warnings.length)
})

test('isolated Unix socket checks GET-only Engine reads, legacy and current disk formats, privacy and partial data', async ()=>{
  const dir=await mkdtemp(join(tmpdir(),'pr-'))
  const socket=join(dir,'d')
  let minor=57
  const seen:string[]=[]
  const server=createServer((req,res)=>{
    seen.push(req.method+' '+req.url)
    const route=req.url!.replace(/^\/v1\.\d+/,'')
    let reply:unknown
    if (route==='/version') reply={ApiVersion:'1.'+minor}
    else if (route==='/containers/json?all=1') reply=data().containers.map(c=>({...c,Command:'never-output',Labels:{...c.Labels,x:'never-output'}}))
    else if (route==='/system/df?type=image&type=volume&verbose=1')
      reply={ImageUsage:{Items:data().disk.Images,TotalSize:80},VolumeUsage:{Items:data().disk.Volumes}}
    else if (route==='/system/df?type=image&type=volume') reply=data().disk
    else if (route==='/system/df?type=build-cache&verbose=1') reply={BuildCacheUsage:{TotalSize:44,Items:[{ID:'new1',Size:44}]}}
    else if (route==='/system/df?type=build-cache') reply={BuildCache:[{ID:'old1',Size:33}]}
    else if (route==='/images/json?all=1') reply=data().disk.Images
    else if (route==='/volumes') reply={Volumes:[{Name:'db'}]}
    else res.statusCode=404
    res.end(JSON.stringify(reply))
  })
  try {
    await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(socket,()=>resolve()))
    for (minor of [57,44,41]) {
      const report=attributeDocker(catalog,await readEngine(socket,AbortSignal.timeout(2000)))
      assert.equal(report.assets.length,minor>=42?5:4)
      assert.equal(report.buildBytes,minor===57?44:null)
      assert(!JSON.stringify(report).includes('never-output'))
      assert.equal(report.imageBytes,minor>=42?80:null)
      assert.equal(report.assets.find(a=>a.kind==='volume')?.size,minor>=42?120:null)
    }
    assert(seen.every(req=>req.startsWith('GET /')))
    assert.equal(seen.length,12)
    await assert.rejects(readEngine(socket,AbortSignal.abort()))
  } finally {
    await new Promise(resolve=>server.close(resolve))
    await rm(dir,{recursive:true,force:true})
  }
})

test('BuildKit records are deduplicated, commands stay private, only explicit context and links associate',()=>{
  const disk={BuildCacheUsage:{TotalSize:50,Items:[
    {ID:'abc123',Type:'regular',Size:25,Shared:true,InUse:true,Description:'RUN private-text /work/alpha'},
    {ID:'abc123',Type:'regular',Size:25,Shared:true,InUse:true},
    {ID:'def456',Type:'source.local',Description:'local source for /trees/alpha other/sub',Size:25,UsageCount:7},
    {ID:'unknown',Type:'regular',Description:'RUN private-text /work/beta'}]}}
  const report=attributeDocker(catalog,{disk,containers:[]},JSON.stringify({'build:abc123':[a,b]}))
  assert.equal(report.assets.length,3)
  assert(!JSON.stringify(report).includes('private-text'))
  assert.equal(report.buildBytes,50)
  const manual=report.assets.find(r=>r.key==='build:abc123')!
  assert(manual.inUse && manual.sharedStorage)
  assert.deepEqual(manual.owners,[a,b])
  const source=report.assets.find(r=>r.key==='build:def456')!
  assert.deepEqual(source.owners,[a])
  assert(source.uncertain)
  assert.equal(source.uses,7)
  assert.deepEqual(report.assets.find(r=>r.key==='build:unknown')?.owners,[])
})
