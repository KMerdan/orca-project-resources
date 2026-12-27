// Same freshness windows as the panel. Slow walks can intentionally leave old readings visible.
export const intervals = {disk:5*60000,cache:15*60000,docker:15*60000}
import type { Reason, ScopeState } from './current.ts'
import type {CacheFrame,CacheSnapshot} from './cache.ts'
import type { Scope } from './catalog.ts'
import type { Disk } from './disk.ts'
import type { Task, Load } from './metrics.ts'
import type { Docker } from './docker.ts'
import type { Ports } from './probe.ts'

export type Row = Load & { id:string; name:string; paths:number; orca:boolean;
  disk: { bytes:number; allocated:number; files:number; at:number; partial:boolean } | null }
export type Snapshot = {
  at:number; revision:number; roots:number; warnings:string[]; rows:Row[]; all:Load;
  free:number; swap:number; pressure:number; physical:number; cores:number; skipped:number; noCwd:number
  ignored:{ count:number; memory:number }
  detail: { id:string; roots:Scope[]; tasks:Task[]; disk: Disk | null } | null
}
export type Current = ScopeState | {
  state:'ready'; key:string; at:number; name:string; branch:string; root:string;
  mode:'session'|'workspace'; reason?:Reason; load:Load; tasks:Omit<Task,'start'|'ppid'|'parentStart'|'sid'>[]; partial:boolean
}
export type Saved = { disk?: Disk; cache?: CacheSnapshot }
declare module 'orca' {
  interface PluginRequests {
    'resources.current': {input:{refresh:boolean};output:Current}
    'resources.pause': {input:{paused:boolean};output:null}
    'resources.saved': {input:{key:string};output:Saved}
    'resources.sample': { input: { id:string; refresh:boolean }; output:Snapshot }
    'resources.disk': { input: { id:string; ticket?:string; key?:string }; output:Disk & {ticket?:string} }
    'resources.cancel': { input: {ticket:string}; output:null }
    'resources.ports': { input: { id:string; key?:string }; output: Ports }
    'resources.cache': { input:{ticket?:string;key?:string}; output:CacheFrame }
    'resources.docker': {input:{key?:string}|undefined; output: Docker }
  }
}
