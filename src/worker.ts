import { background } from './background.ts'
import { Inventory } from './inventory.ts'
import { cacheFrames } from './cache.ts'
import { availableParallelism, totalmem } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, type Catalog, type HostPath } from './catalog.ts'
import { openScan, sameScan, type Disk } from './disk.ts'
import { empty, projectGroups, type Group, type Frame } from './metrics.ts'
import { docker } from './docker.ts'
import { sampler, type Ports } from './probe.ts'
import { probe, type Channel } from './transport.ts'
import { collector, CollectorError } from './collector.ts'
import { classify } from './worktree-load.ts'
import { contextId, filterCaches, filterDocker, locate, sessionResolver, workspaceCatalog,
  type ScopeState, type Workspace } from './current.ts'
import type { Row, Snapshot, Current, Saved } from './protocol.ts'

async function index(api: OrcaWorkerApi) {
  const options = await api.settings.get()
  const host: HostPath[] = []
  let listed:Workspace[]=[]
  const warnings: string[] = []
  try {
    const { projects, truncated } = await api.host.call('project.list')
    host.push(...projects)
    if (truncated) warnings.push('Orca project list truncated')
  } catch { warnings.push('Orca project list unavailable') }
  try {
    const { workspaces, truncated } = await api.host.call('workspace.list')
    host.push(...workspaces)
    listed=workspaces
    if (truncated) warnings.push('Orca workspace list truncated')
  } catch { warnings.push('Orca workspace list unavailable') }
  const result = await discover(host,String(options.bindings || ''))
  result.warnings.push(...warnings)
  return {found:result,listed}
}
const signature = (c:Catalog) => JSON.stringify([...c.roots])

let dispose: (() => void) | undefined
export function deactivate() { dispose?.(); dispose = undefined }

type Job = { key?:string;owner:string; id:string; ticket:string; pipe:Channel<Disk>; timer?:ReturnType<typeof setTimeout> }

export default function activate(api: OrcaWorkerApi, live=false) {
  const inventory=new Inventory()
  let service:ReturnType<typeof background>|undefined
  let dockerRevision=0
  const channel = sampler()
  let catalog: Catalog | undefined
  let workspaces:Workspace[]=[]
  const sessions=sessionResolver()
  let selection=0,scopeNumber=0
  let current:{key:string;root:string;stamp:string;binding:string;group:Group;at:number;catalog?:Catalog}|undefined
  function clearCurrent() {
    if (job?.key) finish()
    if (cache?.key) stopCache()
    current=undefined
  }
  let scanned = -Infinity, generation = 0, sequence = 0, revision = 0
  const disks = new Map<string,Disk>()
  // Only projected, final workspace results live here. Repository-wide totals
  // (disks above) may include siblings even when their id equals a checkout.
  const recent = new Map<string,{data:Saved;bytes:number}>()
  function remember(root:string,value:Saved) {
    inventory.remember(root,value)
    if (value.disk) service?.status(value.disk)
    const data={...recent.get(root)?.data,...value}
    const bytes=Buffer.byteLength(JSON.stringify(data))
    recent.delete(root)
    if (bytes>980000) return
    recent.set(root,{data,bytes})
    let size=0
    for (const entry of recent.values()) size+=entry.bytes
    for (const [key,entry] of recent) {
      if (size<=2<<20 && recent.size<=8) break
      recent.delete(key)
      size-=entry.bytes
    }
  }
  let job:Job|undefined, busy = false, loadingDocker = false
  let cache: {key?:string;owner:string;ticket:string;stop:AbortController;stream:ReturnType<typeof cacheFrames>;
    timer?:ReturnType<typeof setTimeout>}|undefined
  function stopCache() {
    if (!cache) return
    const old=cache
    cache=undefined
    clearTimeout(old.timer)
    old.stop.abort()
    void old.stream.return().catch(()=>{})
  }
  let latest: { frame:Frame; at:number; time:number } | undefined
  let inFlight: Promise<void> | undefined

  function finish() {
    if (!job) return
    clearTimeout(job.timer)
    job.pipe.close()
    job = undefined
  }
  function invalidate() {
    generation++
    indexing=undefined
    inventory.reset()
    selection++
    clearCurrent()
    sessions.clear()
    stopCache()
    finish()
    channel.close()
    catalog = latest = undefined
    disks.clear()
    recent.clear()
  }
  dispose = ()=>{service?.stop();if(live)collector.cancel();invalidate()}
  api.settings.onDidChange(change => {
    if (change.key === 'bindings') invalidate()
    if (change.key === 'dockerBindings') {dockerRevision++;inventory.forget('docker')}
    if (change.key === 'modelBindings') {
      inventory.forget('cache')
      for (const entry of recent.values()) delete entry.data.cache
      clearCurrent()
    }
  })

  let indexing:ReturnType<typeof index>|undefined
  async function refreshIndex(refresh: boolean) {
    const epoch = generation
    if (!catalog || refresh || performance.now()-scanned >= 60000) {
      // A sidebar opening during idle indexing shares the same host lookup.
      if (!indexing) indexing=index(api).finally(()=>{if(epoch===generation) indexing=undefined})
      const {found,listed} = await indexing
      if (epoch !== generation) throw Error('Settings changed')
      workspaces=listed
      if (!catalog || signature(catalog) !== signature(found)) {
        if (catalog) {
          if (job && !sameScan(catalog,found,job.id)) finish()
          for (const id of disks.keys()) if (!sameScan(catalog,found,id)) disks.delete(id)
        }
        clearCurrent()
        recent.clear()
        stopCache()
        revision++
        inventory.reset(found)
        catalog = found
      } else {
        // Keep the same native sampler and CPU baselines across an unchanged refresh.
        catalog.projects = found.projects
        catalog.warnings = found.warnings
        inventory.setPartial(!!found.warnings.length)
      }
      scanned = performance.now()
    }
    return {catalog,workspaces}
  }

  async function update(refresh:boolean) {
    const epoch=generation
    const state=await refreshIndex(refresh)
    if (epoch!==generation || state.catalog!==catalog) throw Error('Settings changed')
    const frame = await channel.sample(state.catalog)
    if (epoch !== generation) {channel.close();throw Error('Settings changed')}
    latest = {frame,at:Date.now(),time:performance.now()}
  }

  async function sample(refresh:boolean) {
    if (!latest || performance.now()-latest.time>450 || refresh) {
      if (!inFlight) inFlight=update(refresh).finally(()=>{inFlight=undefined})
      await inFlight
    }
    if (!catalog || !latest) throw Error('Waiting for the first sample')
    return {catalog,latest}
  }

  // Resolve focus on the worker. Raw workspace ids can be absent in frame
  // events, and branch and display names are not unique.
  api.panels.handle('resources.current',async (input,{signal}):Promise<Current>=>{
    service?.panel()
    const request=++selection
    const unavailable=(state:ScopeState['state']):ScopeState=>{
      if (selection===request) {clearCurrent();sessions.clear()}
      service?.status()
      return {state}
    }
    try {
      const context=await api.host.call('workspace.readContext',undefined,{signal})
      if (!context) return unavailable('none')
      if (!context.workspaceId) return unavailable('missing')
      if (collector.installing()) return unavailable('installing')
      const stamp=contextId(context)!
      const {catalog:all,latest:reading}=await sample(!!input.refresh ||
        !workspaces.some(w=>w.id===context.workspaceId))
      signal.throwIfAborted()
      if (request!==selection) return {state:'unavailable'}
      const match=locate(context,workspaces,all)
      if (match.state!=='local') return unavailable(match.state)
      const {workspace,root}=match
      const part=reading.frame.groups[root]??{tasks:[],load:empty()}
      const {group,reason,identity}=await sessions.resolveGroup(api,context,root,part,signal,
        input.refresh,reading.frame.truncated)
      signal.throwIfAborted()
      // A workspace can change while the native scan or diagnostic is running.
      const check=await api.host.call('workspace.readContext',undefined,{signal})
      if (stamp!==contextId(check) || catalog!==all || selection!==request) return unavailable('unavailable')
      const binding=JSON.stringify([revision,root,stamp,identity])
      if (!current || current.binding!==binding) {
        clearCurrent()
        service?.status(recent.get(root)?.data.disk)
        current={key:String(++scopeNumber),stamp,root,binding,group,at:reading.time}
      } else {current.group=group;current.at=reading.time}
      return {state:'ready',at:reading.at,key:current.key,root,name:context.displayName || workspace.name,
        branch:context.branch || workspace.branch || '',mode:reason?'workspace':'session',reason,load:group.load,
        partial:reading.frame.truncated || group.tasks.length<group.load.count,
        tasks:group.tasks.map(({start,ppid,parentStart,sid,...t})=>({...t,kind:classify(t.name)}))}
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof CollectorError) return unavailable(error.problem)
      return unavailable('unavailable')
    }
  })

  // No panel-provided path is used to select a workspace. An action must still
  // belong to the current focus when started and when presenting its result.
  async function scope(key:string|undefined,signal:AbortSignal,id?:string,continuation=false) {
    if (key===undefined) return
    const view=current
    if (!view || !catalog || key!==view.key || (id!==undefined && id!==view.root)) throw Error('Session changed')
    if (!continuation) {
      const ctx=await api.host.call('workspace.readContext',undefined,{signal})
      signal.throwIfAborted()
      if (current!==view || contextId(ctx)!==view.stamp) throw Error('Workspace changed')
    }
    view.catalog??=workspaceCatalog(catalog,view.root)
    return view
  }

  api.panels.handle('resources.sample', async (input): Promise<Snapshot> => {
    const {catalog,latest}=await sample(!!input?.refresh)
    const {frame} = latest
    const groups=projectGroups(frame,catalog.roots)
    const rows: Row[] = []
    const warnings = [...catalog.warnings]
    if (frame.truncated) warnings.push('Process list truncated')
    for (const p of catalog.projects.values()) {
      const disk = disks.get(p.id)
      rows.push({ id:p.id, name:p.name, paths:p.roots.length, orca:p.roots.some(r => r.orca),
        ...(groups[p.id]?.load ?? empty()), disk:disk && disk.visited ? {
          bytes:disk.total[2], allocated:disk.total[1], files:disk.total[0], at:disk.at,
          partial:!!(disk.errors || disk.stopped || disk.mounts || disk.total[4]) } : null })
    }
    const focus = catalog.projects.get(input?.id)
    const group = focus ? groups[focus.id] : undefined
    if (group && group.load.count>128) warnings.push('Showing the top 128 processes by memory')
    const detail = focus ? { id:focus.id, roots:focus.roots,
      tasks:(group?.tasks??[]).map(t => ({...t,kind:classify(t.name)})), disk:disks.get(focus.id) ?? null } : null
    const result = { at:latest.at, revision, roots:catalog.roots.size, warnings, rows, all:frame.all, detail,
      free:frame.free, swap:frame.swap, pressure:frame.pressure, physical:totalmem(), cores:availableParallelism(),
      skipped:frame.skipped, noCwd:frame.noCwd, ignored:frame.ignored }
    // Orca limits each response to 1 MiB.
    if (rows.length > 500 || (detail && detail.roots.length > 100)) {
      if (Buffer.byteLength(JSON.stringify(result)) > 980000) {
        warnings.push('List truncated. Totals still cover all projects.')
        if (detail) detail.roots = detail.roots.slice(0,80)
        while (result.rows.length && Buffer.byteLength(JSON.stringify(result)) > 980000)
          result.rows.length = Math.floor(result.rows.length*0.8)
      }
    }
    return result
  })

  // Only return finished results for the verified checkout.
  api.panels.handle('resources.saved',async (input,{signal}):Promise<Saved>=>{
    const view=await scope(input.key,signal)
    if (!view) throw Error('No current workspace')
    const saved=recent.get(view.root)
    if (!saved) return {}
    recent.delete(view.root)
    recent.set(view.root,saved)
    return saved.data
  })

  // A cursor belongs to a single panel and disk plan. The previous snapshot remains visible
  // until the last frame. Closing the panel or walking away releases the cursor.
  api.panels.handle('resources.disk', async (input, { signal, panel }) => {
    service?.panel()
    const view=await scope(input.key,signal,input.id,!!input.ticket)
    const selected = view?.catalog??catalog
    const epoch = generation
    const owner = panel?.id ?? 'standalone'
    if (busy || cache || !selected?.projects.has(input?.id)) throw Error('Disk busy or workspace changed')
    if (input.ticket) {
      if (!job || job.id!==input.id || job.ticket!==input.ticket || job.owner!==owner || job.key!==input.key)
        throw Error('Disk scan expired')
    } else if (job && !job.pipe.expired()) throw Error('Disk scan already running')
    busy = true
    try {
      if (!input.ticket) {
        finish()
        job = {key:input.key,owner,id:input.id,ticket:String(++sequence),pipe:await openScan(selected,input.id)}
      }
      if (!job || epoch!==generation || (view ? view!==current : !sameScan(selected,catalog,input.id))) throw Error('Directory ownership changed')
      clearTimeout(job.timer)
      const result = await job.pipe.read(signal)
      signal.throwIfAborted()
      if (!job || epoch!==generation || (view ? view!==current : !sameScan(selected,catalog,input.id))) throw Error('Directory ownership changed')
      if (result.pending) {
        job.timer = setTimeout(finish,4500)
        return {...result,ticket:job.ticket}
      }
      if (view) {
        await scope(input.key,signal,input.id)
        remember(view.root,{disk:result})
      }
      else disks.set(input.id,result)
      finish()
      return result
    } catch (error) {finish();throw error}
    finally {busy=false}
  })
  api.panels.handle('resources.cancel', (input,{panel})=>{
    if (cache && cache.ticket===input?.ticket && cache.owner===(panel?.id ?? 'standalone')) stopCache()
    if (job && job.ticket===input?.ticket && job.owner===(panel?.id ?? 'standalone')) finish()
    return null
  })
  api.panels.handle('resources.cache',async (input,{signal,panel})=>{
    service?.panel()
    const view=await scope(input.key,signal,undefined,!!input.ticket)
    const focus=view && !input.ticket ?
      {root:view.root,modelBindings:String((await api.settings.get()).modelBindings??'')} : undefined
    signal.throwIfAborted()
    if (!catalog || job || busy || (view && view!==current)) throw Error('Another scan is in progress')
    const owner=panel?.id ?? 'standalone'
    if (input.ticket) {
      if (!cache || cache.owner!==owner || cache.ticket!==input.ticket || cache.key!==input.key) throw Error('Cache scan expired')
    } else {
      if (cache) throw Error('Cache scan already running')
      const stop=new AbortController()
      cache={key:input.key,owner,ticket:String(++sequence),stop,stream:cacheFrames(view?.catalog??catalog,stop.signal,undefined,focus)}
    }
    const active=cache
    busy=true
    clearTimeout(active.timer)
    const abort=()=>{if(cache===active) stopCache()}
    signal.addEventListener('abort',abort,{once:true})
    try {
      signal.throwIfAborted()
      const frame=await active.stream.next()
      signal.throwIfAborted()
      if (active!==cache || frame.done) throw Error('Invalid cache scan')
      if (frame.value.result) {
        const data=frame.value.result
        stopCache()
        if (!view) return frame.value
        await scope(input.key,signal)
        const result=filterCaches(data,view.root)
        remember(view.root,{cache:result})
        return {message:'',result}
      }
      active.timer=setTimeout(abort,4500)
      return {message:view?'Checking cache references…':frame.value.message,ticket:active.ticket}
    } catch(error){abort();throw error}
    finally {busy=false;signal.removeEventListener('abort',abort)}
  })
  api.panels.handle('resources.ports', async (input, { signal }) => {
    const view=await scope(input.key,signal,input.id)
    if (!catalog || (!view && !catalog.projects.has(input?.id)) || !latest || performance.now()-(view?.at??latest.time)>30000)
      throw Error('Refresh the workspace')
    const group = view?.group??projectGroups(latest.frame,catalog.roots)[input.id]
    const args = (group?.tasks ?? []).flatMap(t => [String(t.pid),t.start])
    const result = await probe<Ports>(['ports', ...args],signal)
    if (view) await scope(input.key,signal,input.id)
    result.partial += Math.max(0,(group?.load.count??0)-128)
    return result
  })
  api.panels.handle('resources.docker', async (input, { signal }) => {
    const view=await scope(input?.key,signal)
    if (!catalog?.projects.size || loadingDocker) throw Error('Containers unavailable')
    loadingDocker = true
    const selected=catalog,version=dockerRevision
    try {
      const setting=String((await api.settings.get()).dockerBindings ?? '')
      const result=await docker(view?.catalog??selected,setting,signal)
      if (catalog!==selected) throw Error('Workspace scope changed. Try again.')
      if (view) {
        await scope(input?.key,signal)
        if (version!==dockerRevision) throw Error('Docker settings changed')
        const data=filterDocker(result,view.root)
        inventory.remember(view.root,{docker:data})
        return data
      }
      return result
    } finally {loadingDocker=false}
  })
  api.panels.handle('resources.pause',input=>{
    if (typeof input.paused==='boolean') service?.pause(input.paused)
    return null
  })
  if (live) {
    service=background(api,inventory,{
      refresh:()=>refreshIndex(false),current:c=>catalog===c,busy:()=>!!(busy||job||cache),
      save:remember,saved:root=>recent.get(root)?.data.disk,invalidate
    })
    return service.ready
  }
}
