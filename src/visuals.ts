// Pure calculations shared by presentation and tests. All sizes use the worker's
// units. Never recompute the scope total from a potentially truncated task list.
import type { Current } from './protocol.ts'
import type { CacheSnapshot } from './cache.ts'

export type Reading = Extract<Current,{state:'ready'}>
export type Process = Reading['tasks'][number]
export type Sort = 'memory'|'cpu'
export type Group = {kind:Process['kind'];rows:Process[];memory:number;cpu:number|null}

export function breakdown(source:Process[],sort:Sort) {
  const rows=source.slice().sort((a,b)=>(b[sort]??-1)-(a[sort]??-1)||a.pid-b.pid)
  const byKind=new Map<Process['kind'],Group>()
  for (const t of rows) {
    let g=byKind.get(t.kind)
    if (!g) {
      g={kind:t.kind,rows:[],memory:0,cpu:0}
      byKind.set(t.kind,g)
    }
    g.rows.push(t)
    g.memory+=t.memory
    // A single warming process makes this group's CPU total incomplete.
    g.cpu=t.cpu===null||g.cpu===null?null:g.cpu+t.cpu
  }
  const groups=Array.from(byKind.values()).sort((a,b)=>(b[sort]??-1)-(a[sort]??-1)||a.kind.localeCompare(b.kind))
  return {rows,groups}
}

export function denominator(s:Reading,sort:Sort) {
  if (s.partial || s.load.count!==s.tasks.length || (sort==='cpu' && s.load.warming)) return null
  const n=s.load[sort]
  return n!==null && n>0?n:null
}

export function ratio(n:number|null,total:number|null) {
  return n===null || !total || total<0 || n<0 ? null : Math.min(1,n/total)
}

export function cacheTotals(snapshot:CacheSnapshot) {
  let shared=0
  const kinds={model:0,package:0,tool:0}
  for(const a of snapshot.items){
    if(a.sharedWithOthers)shared+=a.allocated
    kinds[a.kind]+=a.allocated
  }
  return {kinds,shared}
}

export type Tile={id:number;x:number;y:number;width:number;height:number}
export function diskTiles(values:number[]) {
  const parts=values.map((n,id)=>({n,id})).filter(t=>t.n>0).sort((a,b)=>b.n-a.n)
  const tiles:Tile[]=[]
  // Recursively split the longer side near half of the allocated bytes.
  // Keep exact area even for a tiny category. Its table row remains accessible.
  function split(items:typeof parts,x:number,y:number,w:number,h:number) {
    if (items.length===1) {
      tiles.push({id:items[0].id,x,y,width:w,height:h})
      return
    }
    const total=items.reduce((sum,p)=>sum+p.n,0)
    let index=1,amount=items[0].n
    while(index<items.length-1 && amount+items[index].n/2<total/2)amount+=items[index++].n
    const r=amount/total
    if (w*1.8>=h) {
      split(items.slice(0,index),x,y,w*r,h)
      split(items.slice(index),x+w*r,y,w*(1-r),h)
    } else {
      split(items.slice(0,index),x,y,w,h*r)
      split(items.slice(index),x,y+h*r,w,h*(1-r))
    }
  }
  if(parts.length)split(parts,0,0,100,100)
  return tiles
}

export type Point = {at:number;memory:number;cpu:number|null;io:number|null}
export type Metric = Exclude<keyof Point,'at'>
export function series(points:Point[],key:Metric) {
  const values=points.map(p=>p[key]).filter((v):v is number=>v!==null)
  const max=values.length?Math.max(...values):0
  const min=values.length?Math.min(...values):0
  // Give memory a local scale without amplifying tiny fluctuations.
  const floor=key==='memory'?Math.max(0,Math.min(min,max*.95)):0
  const span=Math.max(1,max-floor)
  const last=points.at(-1)?.at??0
  const duration=Math.max(1,last-(points[0]?.at??last))
  let path='',area='',segment='',start='',end=''
  const finish=()=>{
    if(segment)area+=segment+'L'+end+' 30L'+start+' 30Z'
    segment=''
  }
  for (const p of points) {
    const value=p[key]
    if(value===null) {finish();continue}
    const x=1+Math.max(0,1-(last-p.at)/duration)*98
    const y=27-24*(value-floor)/span
    end=x.toFixed(2)
    if(!segment)start=end
    const point=(segment?'L':'M')+end+' '+y.toFixed(2)
    path+=point+(segment?'':'l0 0')
    segment+=point
  }
  finish()
  return {path,area,peak:values.length?max:null,average:values.length?values.reduce((a,b)=>a+b,0)/values.length:null}
}
