import { connect } from './transport.ts'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export type Scope = { path: string; kind: 'git' | 'folder' | 'worktree' | 'binding'; orca: boolean }
export type Project = { id: string; name: string; roots: Scope[] }
export type Catalog = {
  projects: Map<string, Project>
  roots: Map<string, string>
  warnings: string[]
}
export type HostPath = { path: string; name?:string; hostId: string | null; kind: 'worktree' | 'folder' | 'git' }

export function expand(input: string) {
  const path = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input
  if (!isAbsolute(path) || path.includes('\0')) throw Error('Use an absolute path or start with ~/')
  return resolve(path)
}

export function inside(path: string, root: string) {
  return path === root || path.startsWith(root + '/')
}

function key(path: string) {
  // APFS usually treats Unicode canonical equivalents as equal. Keep case significant.
  return path.normalize('NFC')
}

export function rootFor(roots: Map<string,string>, dir: string) {
  if (!dir.startsWith('/') || dir.includes('\uFFFD')) return
  let path = key(resolve(dir))
  while (path !== '/') {
    if (roots.has(path)) return path
    path = dirname(path)
  }
}

// The bridge selects local Orca paths, expands the user's settings, and normalizes
// macOS-equivalent spellings. Rust performs all filesystem and Git discovery.
type NativeCatalog = {entries:Array<Scope & {owner:string}>;warnings:string[]}
export async function discover(host:HostPath[]=[], bindings=''):Promise<Catalog> {
  const aliases:Array<[string,string]> = []
  const warnings:string[] = []
  if (bindings.trim()) {
    try {
      const pairs:unknown = JSON.parse(bindings)
      if (!pairs || typeof pairs!=='object' || Array.isArray(pairs) || Object.keys(pairs).length>64)
        throw Error()
      for (const [alias,target] of Object.entries(pairs)) {
        if (typeof target !== 'string') throw Error()
        aliases.push([expand(alias),expand(target)])
      }
    } catch { aliases.length=0; warnings.push('Check the JSON and paths for extra directories') }
  }
  const local = host.filter(item => (!item.hostId || item.hostId==='local') && isAbsolute(item.path))
    .filter(item => !item.path.includes('\0'))
  const names = new Map<string,string>()
  for (const item of local) {
    const path = key(resolve(item.path))
    if (item.name?.trim() && !names.has(path) && item.kind !== 'worktree') names.set(path,item.name.trim().slice(0,160))
  }
  const pathsFromHost = [...new Set(local.map(item => resolve(item.path)))]
  const pipe = await connect<NativeCatalog>('catalog',{home:homedir(),host:pathsFromHost,bindings:aliases})
  try {
    const data = await pipe.read()
    const projects = new Map<string,Project>(), roots = new Map<string,string>()
    for (const {owner,...root} of data.entries) {
      const id = key(owner), path = key(root.path)
      if (roots.has(path)) throw Error('Conflicting normalized paths')
      roots.set(path,id)
      const p = projects.get(id) ?? {id,name:names.get(id) ?? basename(id),roots:[] as Scope[]}
      if (id===path) p.roots.unshift(root)
      else p.roots.push(root)
      projects.set(id,p)
    }
    return {projects,roots,warnings:[...warnings,...data.warnings]}
  } finally { pipe.close() }
}
