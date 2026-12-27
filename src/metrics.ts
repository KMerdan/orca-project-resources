import type { Kind } from './worktree-load.ts'

type Owner = { root: string; inherited: boolean }
export type Task = Owner & { pid: number; ppid: number; parentStart?:string; sid?:number; start: string; name: string; kind: Kind; memory: number;
  cpu: number | null; read: number | null; write: number | null }
export type Load = { memory: number; cpu: number | null; read: number | null; write: number | null;
  count: number; inherited: number; warming: number }
export const empty = (): Load => ({ memory: 0, cpu: 0, read: 0, write: 0, count: 0, inherited: 0, warming: 0 })

export type Frame = {
  free:number; swap:number; pressure:number; noCwd:number; skipped:number; truncated:boolean
  ignored:{count:number;memory:number}; all:Load
  groups:Record<string,{load:Load;tasks:Omit<Task,'kind'>[]}>
}

export type Group = Frame['groups'][string]
function combined(items:Load[]):Load {
  const load=empty()
  for (const part of items) {
    load.memory+=part.memory
    load.count+=part.count
    load.inherited+=part.inherited
    load.warming+=part.warming
    for (const k of ['cpu','read','write'] as const) load[k]=(load[k]??0)+(part[k]??0)
  }
  if (load.count && load.warming===load.count) load.cpu=load.read=load.write=null
  return load
}

// The native sampler partitions the process list by the most specific root.
// Fold the complete counters, never the truncated task lists, for global reports.
export function projectGroups(frame:Frame,roots:Map<string,string>):Frame['groups'] {
  const grouped=new Map<string,Group[]>()
  for (const [root,part] of Object.entries(frame.groups)) {
    const owner=roots.get(root)
    if (!owner) continue
    const parts=grouped.get(owner)??[]
    parts.push(part)
    grouped.set(owner,parts)
  }
  const result:Frame['groups']=Object.create(null)
  for (const [id,parts] of grouped) {
    result[id]=parts.length===1?parts[0]:{
      load:combined(parts.map(p=>p.load)),
      tasks:parts.flatMap(p=>p.tasks).sort((a,b)=>b.memory-a.memory||a.pid-b.pid).slice(0,128)
    }
  }
  return result
}

export function terminalStart(workspace:Group,pid:number|undefined) {
  if (!pid || pid<=1) return
  const self=workspace.tasks.find(t=>t.pid===pid)
  if (self) return self.start
  const children=workspace.tasks.filter(t=>t.ppid===pid)
  const start=children[0]?.parentStart
  if (start && children.every(t=>t.parentStart===start && BigInt(start)<=BigInt(t.start))) return start
}

// Only count a verified terminal and descendants within this workspace. Refuse
// an incomplete tree, PID reuse, reversed start times and cyclic parent links.
export function terminalGroup(workspace:Group,pid:number,start:string):Group|undefined {
  if (workspace.tasks.length!==workspace.load.count || pid<=1) return
  const tree=new Map(workspace.tasks.map(t=>[t.pid,t]))
  if (terminalStart(workspace,pid)!==start || tree.size!==workspace.tasks.length) return
  const tasks=workspace.tasks.filter(t=>{
    for (let depth=0;depth<48;depth++) {
      if (t.pid===pid || (t.ppid===pid && t.parentStart===start && BigInt(start)<=BigInt(t.start))) return true
      const parent=tree.get(t.ppid)
      if (!parent || parent.pid===t.pid || BigInt(parent.start)>BigInt(t.start)) return false
      t=parent
    }
    return false
  })
  return {tasks,load:combined(tasks.map(t=>({
    memory:t.memory,cpu:t.cpu,read:t.read,write:t.write,count:1,
    inherited:Number(t.inherited),warming:Number(t.cpu===null)
  })))}
}
