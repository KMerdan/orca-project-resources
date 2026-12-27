import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { download, hostedCollector, hostTarget, selectRelease, targetFor } from '../src/collector.ts'

const signal=new AbortController().signal
const source='a'.repeat(40)
const asset=(data:Buffer)=>({size:data.length,sha256:createHash('sha256').update(data).digest('hex')})
const record=(data:Buffer)=>({source,version:'0.8.0',targets:{[hostTarget()]:asset(data),'darwin-arm64':asset(data)}})
async function temporary(fn:(home:string,dir:string)=>Promise<void>) {
  const home=await mkdtemp('/private/tmp/pr-collector-')
  try {await fn(home,join(home,'Library/Caches/project-resources'))}
  finally {await rm(home,{recursive:true,force:true})}
}

test('target selection uses the host Mac, including Rosetta, and fails closed on unsupported hosts',()=>{
  assert.equal(targetFor('darwin','x64','22.0.0'),'darwin-x64')
  assert.equal(targetFor('darwin','arm64','24.1.0'),'darwin-arm64')
  assert.equal(targetFor('darwin','x64','24.1.0',true),'darwin-arm64')
  for(const [os,cpu,kernel] of [['darwin','x64','21.2'],['win32','x64','26'],['linux','arm64','22'],['darwin','ia32','22']])
    assert.throws(()=>targetFor(os,cpu,kernel),/unsupported/)
  const arm=asset(Buffer.alloc(128)),intel=asset(Buffer.alloc(144))
  const index={version:'0.8.0',source,targets:{'darwin-x64':intel,'darwin-arm64':arm}}
  assert.equal(selectRelease(index,'darwin-arm64').sha256,arm.sha256)
  assert.equal(selectRelease(index,'darwin-x64').sha256,intel.sha256)
})

test('a missing target or malformed pin never causes a download',async()=>{
  let calls=0
  const index=record(Buffer.alloc(64))
  for (const bad of [null,{}, {...index,source:'latest'}, {...index,version:'../../main'},
    {...index,targets:{}}, ...[{size:0},{size:0.5},{size:1048577},{sha256:'changed'}]
      .map(fields=>({...index,targets:{'darwin-arm64':{...index.targets['darwin-arm64'],...fields}}}))]) {
    const c=hostedCollector(bad,'/does-not-exist',()=> 'darwin-arm64',async()=>{calls++;throw Error()})
    await assert.rejects(c.binary(),bad===null?/preview/:/integrity/)
  }
  assert.equal(calls,0)
})

test('download pins the host and asset, bounds redirects and refuses partial or oversized responses',async()=>{
  const sample=Buffer.alloc(128)
  const release=selectRelease(record(sample),'darwin-arm64')
  const requests:string[]=[]
  const data=await download(release,signal,async(url,init)=>{
    assert.equal(init?.redirect,'manual')
    assert.equal(init?.credentials,'omit')
    requests.push(String(url))
    if(requests.length===1)return Response.redirect('https://release-assets.githubusercontent.com/example')
    return new Response(new Uint8Array(sample))
  })
  assert.deepEqual(data,sample)
  assert.deepEqual(requests,[
    'https://github.com/KMerdan/orca-project-resources/releases/download/v0.8.0/project-resources-probe-darwin-arm64',
    'https://release-assets.githubusercontent.com/example'])
  for(const url of ['http://github.com/path','https://evil.invalid','https://github.com:8080/',
    'https://github.com.evil.invalid','https://name@github.com/']) {
    let calls=0
    await assert.rejects(download(release,signal,async()=>{calls++;return Response.redirect(url)}))
    assert.equal(calls,1)
  }
  for(const make of [()=>Response.redirect('https://github.com/loop'),()=>new Response('',{status:404}),
    ()=>new Response(sample,{headers:{'content-length':'100'}}),()=>new Response('short'),()=>new Response('oversize')])
    await assert.rejects(download(release,signal,async()=>make()))
})

test('a plugin update uses the pinned version and never resolves latest or a commit tag',async()=>{
  const bytes=Buffer.alloc(128)
  const index={...record(bytes),version:'1.20.3',targets:{'darwin-x64':asset(bytes)}}
  const r=selectRelease(index,'darwin-x64')
  const urls:string[]=[]
  await download(r,signal,async url=>{
    urls.push(String(url))
    return new Response(bytes)
  })
  for (const version of ['latest','0.8.0-rc.1','0.8.0/other','../1.0.0']) {
    await assert.rejects(download({...r,version},signal,async url=>{
      urls.push(String(url))
      return new Response(bytes)
    }),/integrity/)
  }
  assert.deepEqual(urls,['https://github.com/KMerdan/orca-project-resources/releases/download/v1.20.3/project-resources-probe-darwin-x64'])
})

test('first use coalesces downloads, checks the actual executable and reuses it offline',()=>temporary(async(home,dir)=>{
  const data=await readFile('bin/probe')
  const index=record(data)
  let fetches=0
  const c=hostedCollector(index,home,hostTarget,async()=>{fetches++;return data})
  const [file,other]=await Promise.all([c.binary(),c.binary()])
  assert.equal(file,other)
  assert.equal(fetches,1)
  assert.equal((await stat(dir)).mode&0o777,0o700)
  assert.equal((await stat(file)).mode&0o777,0o500)
  assert.deepEqual(await readdir(dir),['probe-'+asset(data).sha256])
  assert.deepEqual(JSON.parse(execFileSync(file,['ports'],{encoding:'utf8'})),{items:[],partial:0})
  const restarted=hostedCollector(index,home,hostTarget,async()=>{throw Error('offline')})
  assert.equal(await restarted.binary(),file)
  await chmod(file,0o700)
  await writeFile(file,Buffer.alloc(data.length))
  await assert.rejects(c.binary(),/integrity/)
  assert.equal(fetches,1)
}))

test('corruption, wrong architecture and invalid signatures cannot publish a collector',()=>temporary(async(home,dir)=>{
  const data=await readFile('bin/probe')
  const invalid=Buffer.from(data)
  invalid.fill(0,32)
  const different=hostTarget()==='darwin-x64'?'darwin-arm64':'darwin-x64'
  const wrongCpu=hostedCollector({source,version:'0.8.0',targets:{[different]:asset(data)}},home,()=>different,async()=>data)
  await assert.rejects(wrongCpu.binary(),/integrity/)
  const altered=hostedCollector(record(data),home,hostTarget,async()=>invalid)
  await assert.rejects(altered.binary(),/integrity/)
  const badSig=hostedCollector(record(invalid),home,hostTarget,async()=>invalid)
  await assert.rejects(badSig.binary(),/integrity/)
  assert.deepEqual(await readdir(dir),[])
}))

test('a failed transfer backs off and cancellation never writes a file',()=>temporary(async(home,dir)=>{
  const data=await readFile('bin/probe')
  let calls=0
  const offline=hostedCollector(record(data),home,hostTarget,async()=>{calls++;throw Error('offline')})
  await assert.rejects(offline.binary(),/offline/)
  await assert.rejects(offline.binary(),/offline/)
  assert.equal(calls,1)
  const cancel=hostedCollector(record(data),home,hostTarget,async()=>{cancel.cancel();return data})
  await assert.rejects(cancel.binary())
  await assert.rejects(stat(dir),{code:'ENOENT'})
}))

test('unsafe cache permissions, symlinks and conflicting files prevent replacement',()=>temporary(async(home,dir)=>{
  const data=await readFile('bin/probe')
  let downloads=0
  const c=hostedCollector(record(data),home,hostTarget,async()=>{downloads++;return data})
  await mkdir(dir,{recursive:true})
  await chmod(dir,0o755)
  await assert.rejects(c.binary(),/integrity/)
  await chmod(dir,0o700)
  const file=join(dir,'probe-'+asset(data).sha256)
  await symlink(join(home,'missing'),file)
  await assert.rejects(c.binary(),/integrity/)
  assert.equal(downloads,0)
  await unlink(file)
  const race=hostedCollector(record(data),home,hostTarget,async()=>{await writeFile(file,'existing');return data})
  await assert.rejects(race.binary(),/integrity/)
  assert.equal(await readFile(file,'utf8'),'existing')
}))
