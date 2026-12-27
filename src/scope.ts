import type { CacheItem } from './cache.ts'
export type DockerLinks = Record<string,string[]>
// Shared by editor and collector. Reject invalid settings before writing an edit.
export function readLinks(raw:string,models:boolean): DockerLinks {
  const value = JSON.parse(raw.trim() || '{}')
  const links:DockerLinks = Object.create(null)
  if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length>256)
    throw Error('Invalid link format or more than 256 entries')
  for (const [key,items] of Object.entries(value)) {
    const valid=models ? /^~\/[^\0\r\n]+#[^\0\r\n]+$/.test(key) && key.length<=1600 :
      /^(image:sha256:[a-f0-9]{64}|container:[a-f0-9]{64}|build:[a-zA-Z0-9_.-]{1,128}|volume:[A-Za-z0-9][A-Za-z0-9_.-]{0,254})$/.test(key)
    if (!valid || !Array.isArray(items) || items.length>32 ||
        !items.every(p=>typeof p==='string' && (p.startsWith('/')||(!models&&p.startsWith('~/'))) && !/[\0\r\n]/.test(p)))
      throw Error('Check resource IDs and workspace paths')
    links[key]=[...new Set<string>(items)]
  }
  return links
}
export const readDockerLinks=(raw:string)=>readLinks(raw,false)
export const modelKey=(a:Pick<CacheItem,'location'|'unit'>,unit=a.unit)=>a.location+'#'+encodeURIComponent(unit)
export function linkModel<T extends Pick<CacheItem,'unit'|'units'|'owners'|'evidence'>>(
  a:T,location:string,links:DockerLinks,projects:ReadonlyMap<string,unknown>):T {
  if (!a.unit) return a
  const manual=[...new Set((a.units??[a.unit]).flatMap(unit=>links[modelKey({location,unit})]??[]))].filter(p=>projects.has(p))
  return manual.length ? {...a,manual,owners:[...new Set([...a.owners,...manual])],
    evidence:[a.evidence,'Manual link'].filter(Boolean).join(' · ')} : a
}
