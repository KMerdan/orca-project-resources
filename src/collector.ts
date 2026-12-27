// The approved plugin commit pins one exact GitHub build per host. Never
// resolve "latest" or accept a URL, checksum or executable path from a panel.
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises'
import { homedir, release as osRelease } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { bundled, release } from './native-id.ts'

const limit=1024*1024
const local=fileURLToPath(new URL('../bin/probe',import.meta.url))
const run=promisify(execFile)
const hosts=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'])
const cpus={'darwin-arm64':0x0100000c,'darwin-x64':0x01000007}
export type Target=keyof typeof cpus
type Asset={size:number;sha256:string}
type Index={version:string;source:string;targets:Record<Target,Asset>}
export type Release=Asset & {target:Target;source:string;version:string}
export type Problem='preview'|'unsupported'|'integrity'|'installing'|'offline'
export class CollectorError extends Error {
  readonly problem:Problem
  constructor(problem:Problem) {
    super('Project Resources collector: '+problem)
    this.problem=problem
  }
}

export function targetFor(platform:string,arch:string,kernel:string,translated=false):Target {
  if (platform!=='darwin' || !(Number(kernel.split('.')[0])>=22)) throw new CollectorError('unsupported')
  if (arch==='arm64' || (arch==='x64' && translated)) return 'darwin-arm64'
  if (arch==='x64') return 'darwin-x64'
  throw new CollectorError('unsupported')
}

let detected:Target|undefined
export function hostTarget():Target {
  if (detected) return detected
  let translated=false
  if (process.platform==='darwin' && process.arch==='x64') {
    // Orca itself may be running under Rosetta on an Apple silicon Mac.
    try {
      translated=execFileSync('/usr/sbin/sysctl',['-in','sysctl.proc_translated'],
        {encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore']}).trim()==='1'
    } catch { /* An Intel host may have no translation flag. */ }
  }
  return detected=targetFor(process.platform,process.arch,osRelease(),translated)
}

function valid(r:Release) {
  return Object.hasOwn(cpus,r.target) &&
    typeof r.version==='string' && /^\d+\.\d+\.\d+$/.test(r.version) &&
    typeof r.source==='string' && /^[a-f0-9]{40}$/.test(r.source) &&
    typeof r.sha256==='string' && /^[a-f0-9]{64}$/.test(r.sha256) &&
    Number.isSafeInteger(r.size) && r.size>=32 && r.size<=limit
}

export function selectRelease(value:unknown,target:Target):Release {
  if (value===null) throw new CollectorError('preview')
  const index=value as Index
  const asset=index?.targets?.[target]
  if (!asset) throw new CollectorError('integrity')
  const r={target,source:index.source,version:index.version,size:asset.size,sha256:asset.sha256}
  if (!valid(r)) throw new CollectorError('integrity')
  return r
}

function checkBytes(data:Buffer,digest:string,asset?:Release) {
  if (createHash('sha256').update(data).digest('hex')!==digest) throw new CollectorError('integrity')
  if (asset && (data.length!==asset.size || data.readUInt32LE(0)!==0xfeedfacf ||
      data.readUInt32LE(4)!==cpus[asset.target] || data.readUInt32LE(12)!==2))
    throw new CollectorError('integrity')
}

export async function verify(path:string,digest:string,asset?:Release) {
  const file=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st=await file.stat()
    if (!st.isFile() || st.size>limit || (st.mode&0o022) || !(st.mode&0o100) ||
        (asset && (st.size!==asset.size || st.uid!==process.getuid!() || st.mode&0o077)))
      throw new CollectorError('integrity')
    checkBytes(await file.readFile(),digest,asset)
  } finally { await file.close() }
}

async function checkSignature(path:string) {
  // CI uses an ad hoc Mach-O signature. The trusted digest is in the plugin,
  // independent of the download. Never change system execution policy.
  await run('/usr/bin/codesign',['--verify','--strict',path],
    {cwd:'/',env:{PATH:'/usr/bin:/bin'},timeout:5000,maxBuffer:16384})
}

export async function download(r:Release,signal:AbortSignal,request:typeof fetch=fetch) {
  if (!valid(r)) throw new CollectorError('integrity')
  let url=new URL('https://github.com/KMerdan/orca-project-resources/releases/download/v'+r.version+
    '/project-resources-probe-'+r.target)
  for (let hop=0;hop<4;hop++) {
    if (url.protocol!=='https:' || url.port || url.username || url.password || !hosts.has(url.hostname))
      throw new CollectorError('integrity')
    const response=await request(url,{signal,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer'})
    try {
      const location=response.headers.get('location')
      if (location && [301,302,303,307,308].includes(response.status)) {
        url=new URL(location,url)
        continue
      }
      if (response.status!==200 || !response.body) throw new CollectorError('offline')
      const length=response.headers.get('content-length')
      if (length!==null && Number(length)!==r.size)
        throw new CollectorError('integrity')
      const body=Buffer.alloc(r.size)
      const reader=response.body.getReader()
      let offset=0
      try {
        for (;;) {
          const {value,done}=await reader.read()
          if (done) break
          if (offset+value.byteLength>r.size) throw new CollectorError('integrity')
          body.set(value,offset)
          offset+=value.byteLength
        }
      } finally {reader.releaseLock()}
      if (offset!==r.size) throw new CollectorError('integrity')
      return body
    } finally {await response.body?.cancel().catch(()=>{})}
  }
  throw new CollectorError('integrity')
}

async function privateDirectory(path:string) {
  const st=await lstat(path)
  if (!st.isDirectory() || st.uid!==process.getuid!() || st.mode&0o077) throw new CollectorError('integrity')
}

// Concurrent sidebar and background requests share one installation. An
// already verified cache hit never contacts GitHub, even after a restart.
export function hostedCollector(pin:unknown,home:string,target:()=>Target=hostTarget,fetchAsset=download) {
  const directory=join(home,'Library/Caches/project-resources')
  let pending:Promise<string>|undefined,stop:AbortController|undefined
  let authenticated=false,retryAfter=0,failure:Problem='offline'

  async function cached(path:string,r:Release) {
    await privateDirectory(directory)
    await verify(path,r.sha256,r)
    if (!authenticated) {
      await checkSignature(path)
      authenticated=true
    }
    return path
  }

  async function provision(path:string,r:Release,signal:AbortSignal) {
    let data:Buffer
    try {data=await fetchAsset(r,AbortSignal.any([signal,AbortSignal.timeout(20000)]))}
    catch (e) {throw e instanceof CollectorError?e:new CollectorError('offline')}
    checkBytes(data,r.sha256,r)
    signal.throwIfAborted()
    await mkdir(directory,{recursive:true,mode:0o700})
    await privateDirectory(directory)
    const stage=await mkdtemp(join(directory,'.install-'))
    const temp=join(stage,'probe')
    try {
      await writeFile(temp,data,{mode:0o500,flag:'wx'})
      await verify(temp,r.sha256,r)
      await checkSignature(temp)
      signal.throwIfAborted()
      // Do not replace files. If another worker won the race, check its install.
      await link(temp,path).catch(e=>{if(e.code!=='EEXIST') throw e})
    } finally {
      await unlink(temp).catch(e=>{if(e.code!=='ENOENT') throw e})
      await rmdir(stage)
    }
    return cached(path,r)
  }

  async function binary():Promise<string> {
    if (pending) return pending
    const r=selectRelease(pin,target())
    const path=join(directory,'probe-'+r.sha256)
    try {return await cached(path,r)}
    catch (e) {
      authenticated=false
      if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw new CollectorError('integrity')
    }
    if (pending) return pending
    if (Date.now()<retryAfter) throw new CollectorError(failure)
    stop=new AbortController()
    pending=provision(path,r,stop.signal).catch(e=>{
      failure=e instanceof CollectorError?e.problem:'integrity'
      retryAfter=Date.now()+60000
      throw new CollectorError(failure)
    }).finally(()=>{pending=undefined;stop=undefined})
    return pending
  }
  return {binary,installing:()=>!!pending,cancel:()=>stop?.abort()}
}

const hosted=hostedCollector(release,homedir())
export const collector={
  async binary() {
    if (bundled===undefined) return hosted.binary()
    hostTarget()
    try {await verify(local,bundled);return local}
    catch {throw new CollectorError('integrity')}
  },
  installing:hosted.installing,
  cancel:hosted.cancel
}
