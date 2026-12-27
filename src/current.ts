import type { OrcaWorkerApi } from 'orca/worker'
import type { HostMethods } from 'orca/host'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { Catalog } from './catalog.ts'
import type { Problem } from './collector.ts'
import type { CacheSnapshot } from './cache.ts'
import type { Docker } from './docker.ts'
import { terminalStart, terminalGroup, type Group } from './metrics.ts'

export type Workspace=HostMethods['workspace.list']['result']['workspaces'][number]
export type Context=NonNullable<HostMethods['workspace.readContext']['result']>
export type Reason='multiple'|'no-terminal'|'unverified'|'incomplete'
export type ScopeState={state:'none'|'remote'|'missing'|'unavailable'|Problem}
export type LocalWorkspace={state:'local';workspace:Workspace;root:string}
export function locate(context:Context|null,workspaces:Workspace[],catalog:Catalog):LocalWorkspace|ScopeState {
  if (!context) return {state:'none'}
  if (!context.workspaceId) return {state:'missing'}
  const matches=workspaces.filter(w=>w.id===context.workspaceId)
  if (matches.length!==1) return {state:'missing'}
  const workspace=matches[0]
  if (workspace.hostId && workspace.hostId!=='local') return {state:'remote'}
  if (!workspace.path.startsWith('/')) return {state:'missing'}
  const root=resolve(workspace.path).normalize('NFC')
  if (!catalog.roots.has(root)) return {state:'missing'}
  return {state:'local',workspace,root}
}
export function contextId(c:Context|null) {
  return c && JSON.stringify([c.workspaceId,c.branch,c.terminals.map(t=>t.id).sort()])
}

// Reuse the same verified roots with one bucket per worktree. The focused
// checkout comes first when lockfile budgets are tight. Nothing else is opened.
export function workspaceCatalog(all:Catalog,current:string):Catalog {
  const result:Catalog={projects:new Map(),roots:new Map(),warnings:[]}
  const roots=[...all.projects.values()].flatMap(p=>p.roots)
  roots.sort((a,b)=>Number(b.path.normalize('NFC')===current)-Number(a.path.normalize('NFC')===current))
  for (const root of roots) {
    const id=root.path.normalize('NFC')
    result.projects.set(id,{id,name:id.split('/').pop()!,roots:[root]})
    result.roots.set(id,id)
  }
  return result
}

type MemoryReport={ok?:boolean;result?:{collectedAt:number;worktrees:Array<{
  worktreeId:string;sessions:Array<{pid?:number;sessionId?:string}>
}>}}
export function diagnosticPid(report:MemoryReport,id:string,root:string,now=Date.now()) {
  const data=report.result
  if (!report.ok || !data || !Number.isFinite(data.collectedAt) || Math.abs(now-data.collectedAt)>5000 ||
      !Array.isArray(data.worktrees)) return
  const matches=data.worktrees.filter(w=>{
    if (typeof w.worktreeId!=='string') return false
    const boundary=w.worktreeId.indexOf('::/')
    return w.worktreeId===id || (boundary>0 && w.worktreeId.slice(boundary+2).normalize('NFC')===root)
  })
  if (matches.length!==1 || matches[0].sessions?.length!==1) return
  const {pid,sessionId}=matches[0].sessions[0]
  if (sessionId && typeof pid==='number' && Number.isSafeInteger(pid) && pid>1) return pid
}

async function terminalPid(id:string,root:string,signal:AbortSignal) {
  // The plugin host exposes terminal handles, not PIDs. Read local process
  // accounting once when a single terminal can be identified. No terminal text,
  // CLI agent list, chat content, session history or remote Orca environment.
  const cli='/Applications/Orca.app/Contents/Resources/bin/orca'
  const {stdout}=await promisify(execFile)(cli,['diagnostics','memory','--environment','local','--json'],{
    signal,timeout:2200,maxBuffer:2<<20,cwd:'/',
    env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'}
  })
  return diagnosticPid(JSON.parse(stdout),id,root)
}
export function sessionResolver(diagnose=terminalPid) {
  let pin:{key:string;at:number;pid?:number;start?:string;leader?:number}|undefined
  const clear=()=>{pin=undefined}
  async function resolveGroup(api:OrcaWorkerApi,context:Context,root:string,group:Group,
    signal:AbortSignal,refresh:boolean,truncated:boolean):Promise<{group:Group;reason?:Reason;identity:string}> {
    const shared=(reason:Reason)=>({group,reason,identity:'shared'})
    if (context.terminals.length!==1) {
      clear()
      return shared(context.terminals.length?'multiple':'no-terminal')
    }
    if (truncated || group.tasks.length!==group.load.count) return shared('incomplete')
    if (!group.tasks.length || !context.workspaceId) return shared('unverified')
    const terminal=context.terminals[0].id
    try {
      const {agents}=await api.host.call('agents.list',{workspaceId:context.workspaceId},{signal})
      if (agents.length>1 || agents.some(a=>a.terminalId!==terminal)) {
        clear()
        return shared('multiple')
      }
      const key=JSON.stringify([context.workspaceId,root,terminal,agents[0]?.sessionId])
      if (refresh || pin?.key!==key || performance.now()-pin.at>=60000) {
        const current:NonNullable<typeof pin>={key,at:performance.now()}
        pin=current
        const pid=await diagnose(context.workspaceId,root,signal)
        signal.throwIfAborted()
        if (pin!==current) return shared('unverified')
        current.pid=pid
        current.start=terminalStart(group,pid)
        // macOS login may belong to a different uid. Verify a single
        // in-scope child using its kernel session ID and immediate parent.
        // Pin that child's PID and start, never count the external launcher.
        if (pid && !current.start) {
          const direct=group.tasks.filter(t=>t.ppid===pid && t.sid===pid)
          if (direct.length===1) {
            current.leader=pid
            current.pid=direct[0].pid
            current.start=direct[0].start
          }
        }
      }
      if (pin?.pid && pin.start) {
        if (pin.leader) {
          const leader=pin.leader,anchor=pin.pid
          if (!group.tasks.some(t=>t.pid===anchor && t.ppid===leader && t.sid===leader)) return shared('unverified')
        }
        const result=terminalGroup(group,pin.pid,pin.start)
        if (result) return {group:result,identity:JSON.stringify([key,pin.pid,pin.start])}
      }
    } catch {signal.throwIfAborted()}
    return shared('unverified')
  }
  return {resolveGroup,clear}
}

// The sidebar receives one workspace's assets, with a sharing flag instead
// of other workspaces' paths. Never copy engine totals or unmatched items.
export function filterCaches(data:CacheSnapshot,root:string):CacheSnapshot {
  const items=data.items.filter(a=>a.owners.includes(root)).map(a=>({...a,
    sharedWithOthers:a.owners.length>1,owners:[root],manual:a.manual?.filter(id=>id===root)}))
  return {items,at:data.at,files:items.reduce((n,x)=>n+x.files,0),stores:new Set(items.map(a=>a.location)).size,
    allocated:items.reduce((n,x)=>n+x.allocated,0),exclusive:items.reduce((n,x)=>n+x.exclusive,0),
    partial:data.partial,warnings:data.warnings.length?['Some cache links could not be verified. Results may be incomplete.']:[]}
}
export function filterDocker(data:Docker,root:string):Docker {
  const assets=data.assets.filter(a=>a.owners.includes(root)).map(a=>({...a,
    sharedWithOthers:a.owners.length>1,owners:[root],manual:a.manual.filter(id=>id===root)}))
  return {at:data.at,assets,buildBytes:null,imageBytes:null,warnings:data.warnings.length?
    [data.assets.length?'Some Docker references could not be verified.':'Local Docker data is unavailable.']:[]}
}
