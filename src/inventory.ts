import { rootFor, type Catalog } from './catalog.ts'
import type { Disk } from './disk.ts'
import type { CacheSnapshot } from './cache.ts'
import type { Docker } from './docker.ts'
import { intervals, type Saved } from './protocol.ts'

const groups = ['other','git','dependencies','build','localCache','modelFiles']
const maxAge = 24*60*60000
const maxBytes = 2<<20

function diskSummary(root:string,d:Disk) {
  const categories=Object.fromEntries(d.groups.map(([files,allocated,exclusive],i)=>
    [groups[i],{files,allocatedBytes:allocated,privateBytes:exclusive}]))
  const [files,allocatedBytes,privateBytes,hardLinkedBytes,unknownBytes]=d.total
  const directories=d.top.flatMap(([size,mtime,path])=>{
    const name=path.normalize('NFC')
    if (!name.startsWith(root+'/') || name.includes('\uFFFD')) return []
    const relative=name.slice(root.length+1)
    if (relative.split('/').some(s=>!s || s==='.' || s==='..')) return []
    return [{relativePath:relative,privateBytes:size,latestMtimeSeconds:mtime}]
  })
  return {at:d.at,partial:!!(d.errors||d.stopped||d.mounts||unknownBytes||d.visited<d.expected),
    files,allocatedBytes,privateBytes,hardLinkedBytes,unknownBytes,categories,
    generatedPrivateBytes:d.groups[2][2]+d.groups[3][2]+d.groups[4][2],
    skippedSymlinks:d.symlinks,skippedMounts:d.mounts,errors:d.errors,directories}
}
function cacheSummary(c:CacheSnapshot) {
  // Exclude raw paths, lockfile evidence, model IDs, owner names and unmapped store totals.
  const stores=new Map<string,{store:string;kind:string;allocatedBytes:number;sharedBytes:number}>()
  let sharedBytes=0
  for (const item of c.items) {
    const key=item.kind+'/'+item.store
    const row=stores.get(key)??{store:item.store,kind:item.kind,allocatedBytes:0,sharedBytes:0}
    row.allocatedBytes+=item.allocated
    if (item.sharedWithOthers) {row.sharedBytes+=item.allocated;sharedBytes+=item.allocated}
    stores.set(key,row)
  }
  return {at:c.at,partial:c.partial||!!c.warnings.length||c.items.some(a=>a.partial||a.unknown>0),
    allocatedBytes:c.allocated,sharedBytes,storeCount:stores.size,
    largestStores:[...stores.values()].sort((a,b)=>b.allocatedBytes-a.allocatedBytes).slice(0,8)}
}
function dockerSummary(d:Docker) {
  return {at:d.at,partial:!!d.warnings.length||d.assets.some(a=>a.uncertain),
    assets:d.assets.length,largest:d.assets.filter(a=>a.size!==null)
      .sort((a,b)=>b.size!-a.size!).slice(0,8).map(a=>({kind:a.kind,bytes:a.size,sharedBytes:a.shared,
        references:a.refs,sharedStorage:a.sharedStorage,sharedWithOthers:a.sharedWithOthers,inUse:a.inUse}))}
}
type Snapshot={disk?:ReturnType<typeof diskSummary>;cache?:ReturnType<typeof cacheSummary>;docker?:ReturnType<typeof dockerSummary>}
type Kind=keyof Snapshot
function reading<T extends {at:number;partial:boolean}>(s:T|undefined,kind:Kind,now:number) {
  if (!s || now-s.at>=maxAge) return {state:'missing' as const}
  return {...s,state:now<s.at || now-s.at>=intervals[kind]?'stale' as const:'fresh' as const,
    ageSeconds:Math.max(0,Math.floor((now-s.at)/1000))}
}
const guidance='Review only. Verify activity, ownership and rebuildability before any deletion. Private bytes are not guaranteed savings. Local cache is included in disk. External links and Docker can overlap. Never sum them across workspaces.'
export function validTarget(target:unknown):target is string {
  return typeof target==='string' && (target==='all' ||
    (target.startsWith('/') && target.length<=4096 && !/[\0\r\n]/.test(target) &&
      !target.split('/').some(s=>s==='..' || s==='.')))
}

// Deliberately has no access to collectors, host calls or arbitrary file reads.
export class Inventory {
  private roots=new Map<string,string>()
  private outside=new Set<string>()
  private entries=new Map<string,{data:Snapshot;bytes:number}>()
  private bytes=0
  private partial=true
  private indexed=false
  reset(catalog?:Catalog) {
    this.entries.clear()
    this.bytes=0
    this.indexed=!!catalog
    this.roots=new Map(catalog?.roots)
    // Non-Orca aliases and discovered Git worktrees are exclusion boundaries,
    // never unmeasured children attributed to a parent checkout.
    this.outside.clear()
    if (catalog) for (const project of catalog.projects.values()) {
      for (const root of project.roots) if (!root.orca) this.outside.add(root.path.normalize('NFC'))
    }
    this.partial=!catalog || !!catalog.warnings.length
  }
  setPartial(partial:boolean) {this.partial=partial}
  forget(kind:Kind) {
    for (const {data} of this.entries.values()) delete data[kind]
  }
  remember(root:string,result:Saved & {docker?:Docker}) {
    if (!this.roots.has(root) || this.outside.has(root) || result.disk?.pending) return
    const old=this.entries.get(root)
    const data={...old?.data}
    if (result.disk) data.disk=diskSummary(root,result.disk)
    if (result.cache) data.cache=cacheSummary(result.cache)
    if (result.docker) data.docker=dockerSummary(result.docker)
    const bytes=Buffer.byteLength(JSON.stringify(data))
    this.bytes+=bytes-(old?.bytes??0)
    this.entries.delete(root)
    this.entries.set(root,{data,bytes})
    for (const [key,entry] of this.entries) {
      if (this.bytes<=maxBytes && this.entries.size<=256) break
      this.entries.delete(key)
      this.bytes-=entry.bytes
    }
  }
  last(root:string,kind:Kind) {return this.entries.get(root)?.data[kind]?.at??0}
  query(target:string,now=Date.now()) {
    if (!validTarget(target)) throw Error('Expected an absolute workspace path or all')
    const meta={source:'project-resources',schema:1,asOf:now,scanStarted:false,scope:'local Orca checkouts',
      index:this.indexed?this.partial?'partial':'ready':'warming',guidance}
    if (target!=='all') {
      const root=rootFor(this.roots,target)
      if (!root || this.outside.has(root)) return {...meta,status:this.indexed?'unregistered':'warming'}
      const data=this.entries.get(root)?.data
      const disk=reading(data?.disk,'disk',now)
      return {...meta,workspace:root,status:disk.state,disk,
        externalCache:reading(data?.cache,'cache',now),docker:reading(data?.docker,'docker',now)}
    }
    const observed=[...this.entries].flatMap(([workspace,{data}])=>{
      const d=reading(data.disk,'disk',now)
      if (d.state==='missing') return []
      return [{workspace,state:d.state,at:d.at,partial:d.partial,allocatedBytes:d.allocatedBytes,
        generatedPrivateBytes:d.generatedPrivateBytes}]
    }).sort((a,b)=>b.generatedPrivateBytes-a.generatedPrivateBytes||b.allocatedBytes-a.allocatedBytes)
    const indexed=this.roots.size-this.outside.size
    return {...meta,status:!this.indexed?'warming':observed.length?'observed':'missing',
      coverage:{indexed,measured:observed.length,missing:indexed-observed.length,
        stale:observed.filter(a=>a.state==='stale').length,partial:observed.filter(a=>a.partial).length},
      rankedBy:'generatedPrivateBytes',truncated:observed.length>20,workspaces:observed.slice(0,20)}
  }
}
