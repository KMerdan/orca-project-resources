import type { OrcaWorkerApi } from 'orca/worker'
import { startAgent } from './agent.ts'
import { cacheFrames } from './cache.ts'
import type { Catalog } from './catalog.ts'
import { filterCaches, locate, workspaceCatalog, type Workspace } from './current.ts'
import { measure, type Disk } from './disk.ts'
import type { Inventory } from './inventory.ts'
import { intervals, type Saved } from './protocol.ts'

type Backend={
  refresh:()=>Promise<{catalog:Catalog;workspaces:Workspace[]}>
  current:(catalog:Catalog)=>boolean
  busy:()=>boolean
  save:(root:string,data:Saved)=>void
  saved:(root:string)=>Disk|undefined
  invalidate:()=>void
}

// One owner of the idle queue. The foreground cursor always takes precedence.
// The background queue never asks for a process sample, terminal or Docker access.
export function background(api:OrcaWorkerApi,inventory:Inventory,backend:Backend) {
  let enabled=false,paused=false,stopped=false,ja=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let active:AbortController|undefined,closeAgent:(()=>void)|undefined
  let lastPanel=-Infinity,focus:string|undefined,lastStatus=''
  let latest:Disk|undefined,failed=false
  let configuration=Promise.resolve()
  const slow=new Map<string,number>()

  function status(disk?:Disk) {
    latest=disk
    const size=disk?.visited?disk.total[1]:undefined
    const unit=size===undefined?'':size>=1e9?(size/1e9).toFixed(1)+' GB':Math.round(size/1e6)+' MB'
    const stale=disk && Date.now()-disk.at>=intervals.disk
    const incomplete=disk && (disk.errors||disk.mounts||disk.total[4]||disk.stopped||disk.visited<disk.expected)
    const label=paused?(ja?'一時停止':'Paused'):failed?(ja?'接続不可':'Offline'):unit?(stale||incomplete?'~':'')+unit:'—'
    const tooltip=ja?'現在のワークスペースのディスク使用量。~ は古い値または一部のみ。':'Current workspace disk usage. ~ marks stale or partial readings.'
    const text=(ja?'ディスク ':'Disk ')+label
    if (lastStatus===text || stopped) return
    lastStatus=text
    void api.host.call('statusBar.update',{id:'workspace-disk',text,tooltip}).catch(()=>{lastStatus=''})
  }
  function schedule(ms:number) {
    clearTimeout(timer)
    if (enabled && !paused && !stopped) timer=setTimeout(()=>void run(),ms)
  }
  function interrupt() {active?.abort()}
  function wake() {
    interrupt()
    status()
    schedule(3000)
  }
  async function run() {
    if (stopped || !enabled || paused) return
    if (active || backend.busy() || performance.now()-lastPanel<10000) {schedule(15000);return}
    const job=active=new AbortController()
    const {signal}=job
    let delay=60000
    try {
      const read=()=>api.host.call('workspace.readContext',undefined,{signal})
      const context=await read()
      signal.throwIfAborted()
      if (!context?.workspaceId) {status();delay=intervals.disk;return}
      const {catalog,workspaces}=await backend.refresh()
      const match=locate(context,workspaces,catalog)
      signal.throwIfAborted()
      if (match.state!=='local') {status();return}
      const {root,workspace}=match
      const valid=()=>!signal.aborted && backend.current(catalog) && !backend.busy()
      if (!valid()) return
      status(backend.saved(root))
      const due=(kind:'disk'|'cache')=>Math.max(inventory.last(root,kind)+intervals[kind],slow.get(kind+root)??0)
      const kind=due('disk')<=due('cache')?'disk':'cache'
      if (due(kind)>Date.now()) {delay=Math.min(due(kind)-Date.now(),intervals.disk);return}
      const scoped=workspaceCatalog(catalog,root)
      const start=performance.now()
      let data:Saved|undefined
      if (kind==='disk') {
        data={disk:await measure(scoped,root,signal)}
      } else {
        const modelBindings=String((await api.settings.get()).modelBindings??'')
        for await (const frame of cacheFrames(scoped,signal,undefined,{root,modelBindings})) {
          if (frame.result) {data={cache:filterCaches(frame.result,root)};break}
        }
      }
      if (!data || !valid()) return
      const check=locate(await read(),workspaces,catalog)
      if (!valid() || check.state!=='local' || check.workspace.id!==workspace.id || check.root!==root) return
      backend.save(root,data)
      if (slow.size>=512) slow.clear()
      slow.set(kind+root,Date.now()+Math.min(3600000,(performance.now()-start)*30))
      delay=1000
    } catch {
      if (!signal.aborted) status()
    } finally {
      active=undefined
      if (!signal.aborted) schedule(Math.max(delay,1000))
    }
  }

  function configure() {
    configuration=configuration.then(async()=>{
      const options=await api.settings.get()
      if (stopped) return
      ja=options.language==='ja'
      enabled=options.background!=='off'
      if (!enabled) interrupt()
      schedule(3000)
      if (options.agentAccess===false) {closeAgent?.();closeAgent=undefined;failed=false}
      else if (!closeAgent) {
        try {
          const close=await startAgent(inventory)
          if (stopped) close()
          else closeAgent=close
          failed=false
        } catch {failed=true;api.log('Project Resources local agent connection unavailable')}
      }
      status(latest)
    }).catch(()=>{if(!stopped) api.log('Could not load background settings')})
    return configuration
  }
  api.events.on('workspace.changed',({context})=>{
    if (context?.workspaceId===focus) return
    focus=context?.workspaceId
    wake()
  })
  const reset=()=>{backend.invalidate();slow.clear();wake()}
  api.events.on('workspace.created',reset)
  api.events.on('workspace.removed',reset)
  api.settings.onDidChange(({key})=>{
    if (key==='agentAccess') {closeAgent?.();closeAgent=undefined}
    if (key==='agentAccess'||key==='background'||key==='language') void configure()
    if (key==='bindings'||key==='modelBindings') {slow.clear();wake()}
  })
  return {
    ready:configure(),
    panel(){
      lastPanel=performance.now()
      if (active) {interrupt();schedule(15000)}
    },
    pause(value:boolean){
      paused=value
      interrupt()
      status(latest)
      schedule(15000)
    },
    status,
    stop(){
      stopped=true
      interrupt()
      clearTimeout(timer)
      closeAgent?.()
    }
  }
}
