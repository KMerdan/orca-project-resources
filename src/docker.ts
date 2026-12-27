// A manual snapshot of the local Engine. Never follow a Docker context or start a VM.
import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { get } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expand, rootFor, type Catalog } from './catalog.ts'
import { readDockerLinks, type DockerLinks } from './scope.ts'
import { parseDockerStats } from './worktree-load.ts'

type Usage = { cpu:number; memory:number }
type Container = { Id:string; ImageID:string; Names?:string[]; State?:string
  Labels?:Record<string,string>; Mounts?:Array<{Type:string;Name?:string;Source?:string}> }
type Image = { Labels?:Record<string,string>; Id:string; RepoTags?:string[]; Size?:number; SharedSize?:number; Containers?:number }
type Volume = { Labels?:Record<string,string>; Name:string; UsageData?:{Size?:number;RefCount?:number} }
type BuildRecord={ID:string; Type?:string; Size?:number; InUse?:boolean; Shared?:boolean
  Description?:string; LastUsedAt?:string; UsageCount?:number}
type EngineDisk = { BuildCache?:BuildRecord[]|null; BuildCacheUsage?:{Items?:BuildRecord[];TotalSize?:number}; LayersSize?:number; Images?:Image[]|null; Volumes?:Volume[]|null
  ImageUsage?:{ Items?:Image[]; TotalSize?:number }; VolumeUsage?:{Items?:Volume[]} }
export type Asset = {sharedWithOthers?:boolean;
  key:string; kind:'image'|'volume'|'container'|'build'; name:string; owners:string[]; manual:string[]
  evidence:string[]; uncertain:boolean; refs:number|null; size:number|null; shared:number|null
  inUse?:boolean; sharedStorage?:boolean; lastUsed?:number; uses?:number; state?:string; cpu?:number; memory?:number; imageId?:string; missingImage?:boolean
}
export type Docker = { at:number; assets:Asset[]; imageBytes:number|null; buildBytes:number|null; warnings:string[] }
export type DockerInput = { containers:Container[]; disk:EngineDisk; stats?:Map<string,Usage>
  warnings?:string[]; incomplete?:boolean }
const validID = (id:string) => /^[a-f0-9]{64}$/.test(id)
const validVolume = (name:string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(name)
const amount = (n?:number) => n!==undefined && Number.isSafeInteger(n) && n>=0 ? n : null
const add = (list:string[],item:string) => { if (!list.includes(item)) list.push(item) }
export function attributeDocker(catalog:Catalog, data:DockerInput, setting=''):Docker {
  const {disk} = data
  const warnings = [...(data.warnings ?? [])]
  let links:DockerLinks = {}
  try { links = readDockerLinks(setting) } catch { add(warnings,'Invalid manual Docker links were skipped') }
  const assets = new Map<string,Asset>()
  function asset(kind:Asset['kind'], id:string, name:string) {
    const key = kind+':'+id
    let a = assets.get(key)
    if (!a) {
      a={key,kind,name:name.slice(0,180),owners:[],manual:[],evidence:[],uncertain:false,
        size:null,shared:null,refs:null}
      for (const path of links[key] ?? []) {
        const owner=catalog.roots.get(expand(path).normalize('NFC'))
        if (owner) { add(a.owners,owner); add(a.manual,owner); add(a.evidence,'Manual link') }
        else { a.uncertain=true; add(warnings,'Some manual links refer to projects outside this scope') }
      }
      assets.set(key,a)
    }
    return a
  }
  function compose(a:Asset, labels?:Record<string,string>) {
    const cwd=labels?.['com.docker.compose.project.working_dir']
    const root=cwd && rootFor(catalog.roots,cwd)
    if (root) {
      add(a.owners,catalog.roots.get(root)!)
      add(a.evidence,'Compose')
    }
  }
  for (const img of disk.ImageUsage?.Items ?? disk.Images ?? []) {
    if (!/^sha256:[a-f0-9]{64}$/.test(img.Id)) continue
    const tag = img.RepoTags?.find(t=>t && t!=='<none>:<none>')
    const a = asset('image',img.Id,tag || img.Id.slice(0,19))
    compose(a,img.Labels)
    a.size=amount(img.Size)
    a.shared=amount(img.SharedSize)
    if (a.size===null || (a.shared!==null && a.shared>a.size)) a.shared=null
    a.refs=amount(img.Containers)
  }
  for (const vol of disk.VolumeUsage?.Items ?? disk.Volumes ?? []) {
    if (!validVolume(vol.Name)) continue
    const a=asset('volume',vol.Name,vol.Name)
    compose(a,vol.Labels)
    a.size=amount(vol.UsageData?.Size)
    a.refs=amount(vol.UsageData?.RefCount)
  }
  const seen = new Map<string,number>()
  for (const c of data.containers) {
    if (!validID(c.Id) || assets.has('container:'+c.Id)) continue
    const container=asset('container',c.Id,c.Names?.[0]?.replace(/^\//,'') || c.Id.slice(0,12))
    container.state=c.State || 'unknown'
    const usage=data.stats?.get(c.Id)
    if (usage && container.state==='running') Object.assign(container,usage)
    compose(container,c.Labels)
    const references=new Set<Asset>()
    if (/^sha256:[a-f0-9]{64}$/.test(c.ImageID)) {
      container.imageId=c.ImageID
      const image=assets.get('image:'+c.ImageID)
      if (image) references.add(image)
      else container.missingImage=true
    }
    for (const m of c.Mounts ?? []) {
      if (m.Type==='volume' && m.Name && validVolume(m.Name)) {
        const volume=assets.get('volume:'+m.Name)
        if (volume) references.add(volume)
        else add(warnings,'Some referenced volumes are missing')
      }
      if (m.Type==='bind' && m.Source) {
        const root=rootFor(catalog.roots,m.Source)
        if (root) {
          const owner=catalog.roots.get(root)!
          if (!container.owners.includes(owner)) {
            add(container.owners,owner)
            add(container.evidence,'Mount path')
            // Reading another project's files does not establish ownership.
            container.uncertain=true
          }
        }
      }
    }
    for (const target of references) {
      seen.set(target.key,(seen.get(target.key) ?? 0)+1)
      for (const owner of container.owners) add(target.owners,owner)
      if (!container.owners.length || container.uncertain) target.uncertain=true
      if (container.owners.length) {
        add(target.evidence,'Container reference')
        for (const reason of container.evidence) add(target.evidence,reason==='Manual link'?'Manual container link':reason)
      }
    }
  }
  const missing=data.containers.filter(c=>assets.get('container:'+c.Id)?.missingImage).length
  if (missing) warnings.push(missing+' containers reference missing images. These images are excluded.')
  for (const a of assets.values()) {
    if (a.kind==='container') continue
    const count=seen.get(a.key) ?? 0
    if (data.incomplete || (a.refs!==null && a.refs!==count)) a.uncertain=true
    a.refs=Math.max(count,a.refs ?? 0)
  }
  // BuildKit descriptions can contain RUN arguments. Never forward the description,
  // and only accept an unambiguous absolute local-source path as a weak hint.
  const builds=disk.BuildCacheUsage?.Items ?? disk.BuildCache ?? []
  for (const record of builds) {
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(record.ID)) continue
    const type=record.Type && /^[a-z.0-9_-]{1,40}$/.test(record.Type) ? record.Type : 'build'
    const a=asset('build',record.ID,type+' · '+record.ID.slice(0,12))
    a.size=amount(record.Size)
    a.inUse=record.InUse
    a.sharedStorage=record.Shared
    const last=Date.parse(record.LastUsedAt??'')
    if (last>0) a.lastUsed=last
    if (amount(record.UsageCount)!==null) a.uses=record.UsageCount
    if (type==='source.local') {
      const path=/^(?:local source for |context: )(\/[^\r\n]+)$/.exec(record.Description??'')?.[1]
      const root=path && rootFor(catalog.roots,path)
      if (root) {
        const owner=catalog.roots.get(root)!
        add(a.owners,owner)
        add(a.evidence,'Build context')
        a.uncertain=!a.manual.includes(owner)
      }
    }
  }
  // Count each immutable image ID once regardless of the number of tags or references.
  const list=[...assets.values()].sort((a,b)=>Number(b.owners.length>0)-Number(a.owners.length>0) ||
    Number(a.kind==='build')-Number(b.kind==='build') || (b.size??-1)-(a.size??-1) || a.name.localeCompare(b.name))
  const selected:Asset[]=[]
  let length=0
  for (const a of list) {
    const bytes=Buffer.byteLength(JSON.stringify(a))+1
    if (length+bytes>900_000 || selected.length>=1024) {
      add(warnings,'Docker results truncated')
      break
    }
    length+=bytes
    selected.push(a)
  }
  return { at:Date.now(),assets:selected,buildBytes:amount(disk.BuildCacheUsage?.TotalSize),imageBytes:amount(disk.ImageUsage?.TotalSize ?? disk.LayersSize),warnings }
}

async function first(list: string[], socket: boolean) {
  for (const candidate of list) {
    try {
      const path = await realpath(candidate)
      const st = await lstat(path)
      if (socket ? st.isSocket() : st.isFile() && !(st.mode & 0o022) && (st.uid === 0 || st.uid === process.getuid?.()))
        return socket ? path : candidate
    } catch { /* Not installed at this location. */ }
  }
}

// Fixed read-only endpoints on an already existing local Unix socket. No redirects.
function read<T>(socketPath:string,path:string,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const request=get({socketPath,path,agent:false,signal},res=>{
      if (res.statusCode!==200) { res.destroy(); reject(Error('Docker API')); return }
      const chunks:Buffer[]=[]
      let size=0
      res.on('error',reject).on('data',(part:Buffer)=>{
        size+=part.length
        if (size>4*1024*1024) res.destroy(Error('Docker response too large'))
        else chunks.push(part)
      }).on('end',()=>{
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (error) { reject(error) }
      })
    })
    request.on('error',reject)
  })
}
export async function readEngine(socket:string, signal:AbortSignal):Promise<DockerInput> {
  const version=await read<{ApiVersion:string;MinAPIVersion?:string}>(socket,'/version',signal)
  const minor=Math.min(57,Number(/^1\.(\d+)$/.exec(version.ApiVersion)?.[1]))
  if (!Number.isInteger(minor) || minor<40 || minor<Number(version.MinAPIVersion?.split('.')[1]??0))
    throw Error('Unsupported Docker API')
  const api=<T>(path:string,timeout=4500)=>read<T>(socket,'/v1.'+minor+path,
    AbortSignal.any([signal,AbortSignal.timeout(timeout)]))
  const warnings:string[]=[]
  let incomplete=false
  const containers=await api<Container[]>('/containers/json?all=1').catch(()=>{
    warnings.push('Some container references are unavailable')
    incomplete=true
    return []
  })
  let disk:EngineDisk|undefined
  if (minor>=42) {
    disk=await api<EngineDisk>('/system/df?type=image&type=volume'+(minor>=52?'&verbose=1':''),8500)
      .catch(()=>undefined)
  }
  if (!disk || (!('Images' in disk) && !('ImageUsage' in disk))) {
    warnings.push('Detailed Docker usage unavailable. Shared layers and volume sizes may be missing.')
    const Images=await api<Image[]>('/images/json?all=1').catch(()=>{warnings.push('Image list unavailable');return []})
    const volumes=await api<{Volumes?:Volume[]}>('/volumes').catch(()=>{warnings.push('Volume list unavailable');return {Volumes:[]}})
    disk={Images,Volumes:volumes.Volumes}
  }
  if (minor>=42) {
    // Query separately: expensive or unsupported build accounting must not hide images.
    const build=await api<EngineDisk>('/system/df?type=build-cache'+(minor>=52?'&verbose=1':''),5500)
      .catch(()=>undefined)
    if (build && ('BuildCacheUsage' in build || 'BuildCache' in build)) {
      disk.BuildCacheUsage=build.BuildCacheUsage
      disk.BuildCache=build.BuildCache
    } else warnings.push('Build cache unavailable or over the size limit')
  } else warnings.push('This engine cannot report build cache separately')
  signal.throwIfAborted()
  return {containers,disk,warnings,incomplete}
}
export async function docker(catalog:Catalog,setting:string,signal:AbortSignal):Promise<Docker> {
  const home=homedir()
  const unavailable=(warning:string):Docker=>({at:Date.now(),assets:[],imageBytes:null,buildBytes:null,warnings:[warning]})
  const socket=await first([join(home,'.orbstack/run/docker.sock'),join(home,'.docker/run/docker.sock'),
    '/var/run/docker.sock'], true)
  if (!socket) return unavailable('Local Docker socket not found')
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(26000)])
  try {
    const data=await readEngine(socket,deadline)
    if (data.containers.some(c=>c.State==='running')) {
      const cli=await first([join(home,'.orbstack/bin/docker'),'/opt/homebrew/bin/docker','/usr/local/bin/docker',
        '/Applications/Docker.app/Contents/Resources/bin/docker'],false)
      try {
        if (!cli) throw Error()
        const {stdout}=await promisify(execFile)(cli,['--host','unix://'+socket,'stats','--no-stream','--no-trunc','--format',
          '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}'],{cwd:'/',env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C',HOME:home},
          signal:deadline,maxBuffer:512<<10,timeout:5500})
        data.stats=parseDockerStats(stdout)
      } catch { data.warnings?.push('Container CPU and memory are unavailable') }
    }
    signal.throwIfAborted()
    return attributeDocker(catalog,data,setting)
  } catch {
    signal.throwIfAborted()
    return unavailable('Local Docker engine unavailable or unsupported')
  }
}
