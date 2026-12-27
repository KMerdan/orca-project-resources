import { dirname } from 'node:path'
import type { Catalog } from './catalog.ts'
import { connect } from './transport.ts'

type Group = [files:number, allocated:number, exclusive:number, linked:number, unknown:number, latest:number]
type Hotspot = [exclusive:number, latest:number, path:string]
export type Disk = { errors:number; symlinks:number; mounts:number; stopped:number; groups:Group[]; top:Hotspot[]
  at:number; total:Group; visited:number; expected:number; pending:boolean }

type Plan={ roots:string[]; exclude:string[] }
const plans=new WeakMap<Catalog,Map<string,Plan>>()

// A disk snapshot depends both on its own roots and the nested roots it skips.
// Build all plans in one pass over root ancestors. Worktrees in unrelated projects
// can come and go without cancelling the active scan or discarding every snapshot.
function plan(catalog:Catalog,id:string) {
  let all=plans.get(catalog)
  if (!all) {
    all=new Map()
    for (const p of catalog.projects.values())
      all.set(p.id,{roots:p.roots.map(r=>r.path),exclude:[]})
    for (const p of all.values()) for (const path of p.roots) {
      const excludedBy=new Set<string>()
      let parent=dirname(path.normalize('NFC'))
      while (parent!=='/') {
        const owner=catalog.roots.get(parent)
        if (owner && !excludedBy.has(owner)) {
          all.get(owner)!.exclude.push(path)
          excludedBy.add(owner)
        }
        parent=dirname(parent)
      }
    }
    plans.set(catalog,all)
  }
  return all.get(id)
}

export function sameScan(before:Catalog,after:Catalog|undefined,id:string) {
  return before===after || (!!after && after.projects.has(id) &&
    JSON.stringify(plan(before,id))===JSON.stringify(plan(after,id)))
}

export function openScan(catalog: Catalog, id: string) {
  const config=plan(catalog,id)
  if (!config) throw Error('Project index changed')
  return connect<Disk>('scan',config)
}

// Independent tests and local reports use the exact same backpressured scan as the panel.
export async function measure(catalog: Catalog, id: string, signal?: AbortSignal): Promise<Disk> {
  signal?.throwIfAborted()
  const pipe = await openScan(catalog,id)
  try {
    for (;;) {
      const d = await pipe.read(signal)
      if (!d.pending) return d
    }
  } finally {pipe.close()}
}
