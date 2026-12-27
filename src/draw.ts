import {language,translate as tr} from './language.ts'
import type { Load } from './metrics.ts'
import type { Disk } from './disk.ts'
import type { CacheSnapshot } from './cache.ts'
import {cacheTotals,diskTiles,ratio,series,type Metric,type Point} from './visuals.ts'

export const el=(id:string)=>document.getElementById(id)!
export const button=(id:string)=>el(id) as HTMLButtonElement
export function set(node:Element,value:string) {
  if(node.textContent!==value)node.textContent=value
}
export function text(id:string,value:string){set(el(id),value)}
export function tag<K extends keyof HTMLElementTagNameMap>(name:K,content='',className=''){
  const node=document.createElement(name)
  node.className=className
  if(content)node.textContent=content
  return node
}
export function item(left:string,right:string,extra=''){
  const div=tag('div','','item')
  const key=tag('span',left)
  if(extra)key.append(tag('small',extra))
  div.append(key,tag('span',right))
  return div
}

export function bytes(n:number|null) {
  if(n===null||n<0)return '—'
  if(n===0)return '0 B'
  const units=[' B',' KiB',' MiB',' GiB',' TiB']
  const i=Math.max(0,Math.min(units.length-1,Math.floor(Math.log2(n)/10)))
  const value=n/1024**i
  return (i&&value<10?value.toFixed(1):Math.round(value))+units[i]
}
export const percent=(v:number|null)=>v===null?'—':(v<10?v.toFixed(1):Math.round(v))+'%'
export const io=(t:Pick<Load,'read'|'write'>)=>t.write==null||t.read==null?null:t.write+t.read
export const time=(ms:number)=>new Date(ms).toLocaleTimeString(language,{hourCycle:'h23'})
export const stamp=(ms:number)=>new Date(ms).toLocaleString(language,{hourCycle:'h23'})
export const metricName=(k:Metric)=>k==='memory'?tr('Memory'):k==='cpu'?'CPU':tr('Disk I/O / s')
export const format=(n:number|null,k:Metric)=>k==='cpu'?percent(n):bytes(n)
export function drawTrend(points:Point[],key:Metric) {
  const svg=el(key[0]+'Trend')
  const {path,area}=series(points,key)
  svg.setAttribute('d',path)
  svg.previousElementSibling!.setAttribute('d',area)
}

export function trendInfo(area:HTMLElement,points:Point[],key:Metric) {
  const last=points.at(-1)
  if(!last)return
  const {peak,average,path,area:fill}=series(points,key)
  const graph=el(key[0]+'Trend').parentElement!.cloneNode(true) as SVGSVGElement
  const line=graph.querySelector('path[id]')!
  line.removeAttribute('id')
  line.setAttribute('d',path)
  graph.querySelector('.under')!.setAttribute('d',fill)
  graph.classList.add(key)
  const labels=tag('div','','axis')
  labels.append(tag('span',tr('{0}s ago',Math.round((last.at-points[0].at)/1000))),tag('span',time(last.at)))
  const help=key==='memory'?tr('Process footprints in this scope.'):key==='cpu'?tr('One full CPU core is 100%.'):tr('Read and write rates combined.')
  area.replaceChildren(tag('strong',format(last[key],key),'big'),graph,labels,
    item(tr('Peak'),format(peak,key)),item(tr('Average'),format(average,key)),
    tag('p',tr('{0} samples',points.filter(p=>p[key]!==null).length)+' · '+help,'muted'))
}

// Stops are derived from numeric values and a fixed palette, never resource names.
export function ringPaint(node:HTMLElement,parts:{color:string;share:number}[]) {
  let pos=0
  const stops:string[]=[]
  for(const p of parts){
    const length=p.share*100
    if(length<=0)continue
    const end=pos+length, gap=Math.min(length*.15,.65)
    stops.push('var(--'+p.color+') '+pos+'% '+(end-gap)+'%','var(--base) '+(end-gap)+'% '+end+'%')
    pos=end
  }
  if(pos<100)stops.push('var(--track) '+pos+'% 100%')
  node.style.setProperty('--segments',stops.length>1?'conic-gradient('+stops.join(',')+')':'var(--track)')
}

function strip(id:'disk'|'cache',at:number|undefined,total:number,part:number,partial:boolean) {
  const track=el(id+'Bar'),legend=el(id+'Legend'),age=el(id+'Age')
  age.title=at?stamp(at):''
  set(age,partial?tr('Partial'):at?time(at):'')
  age.classList.toggle('warn',partial)
  const share=ratio(part,total)
  track.hidden=legend.hidden=share===null || !at
  track.style.setProperty('--portion',(share??0)*100+'%')
  set(legend.children[0],legend.hidden?'':id==='disk'?tr('Other files'):tr('Other links'))
  set(legend.children[1],legend.hidden?'':(id==='disk'?tr('Local cache'):tr('Shared'))+' · '+bytes(part))
}
export const incompleteDisk=(d:Disk)=>!!(d.errors||d.stopped||d.mounts||d.total[4]||d.visited<d.expected)
export const incompleteCache=(c:CacheSnapshot)=>c.partial||!!c.warnings.length||c.items.some(a=>a.partial)
export function storageBars(d:Disk|null,c:CacheSnapshot|undefined) {
  strip('disk',d?.at,d?.visited?d.total[1]:0,d?.groups[4]?.[1]??0,!!d&&incompleteDisk(d))
  strip('cache',c?.at,c?.allocated??0,c?cacheTotals(c).shared:0,!!c&&incompleteCache(c))
}

const palette=['gray','amber','blue','violet','accent','rose']
export function diskMap(area:HTMLElement,d:Disk) {
  const names=[tr('Other'),tr('Git data'),tr('Dependencies'),tr('Build outputs'),tr('Local cache'),tr('Models by extension')]
  const small=[tr('Other'),'Git',tr('Dependencies'),tr('Build'),tr('Cache'),tr('Models')]
  const graph=tag('div','','treemap')
  graph.setAttribute('role','group')
  graph.setAttribute('aria-label',tr('Disk usage by category'))
  const table=tag('div','','allocation')
  const head=tag('div','','mapRow muted')
  head.append(tag('span',tr('Category')),tag('span',tr('Allocated')),tag('span',tr('Private')))
  table.append(head)
  const tiles=diskTiles(d.groups.map(g=>g[1]||0))
  const targets=new Map<number,HTMLButtonElement[]>()
  let chosen:number|undefined
  function control(id:number,className:string){
    const b=tag('button','',className)
    b.style.setProperty('--spot','var(--'+palette[id]+')')
    b.setAttribute('aria-pressed','false')
    b.title=names[id]+' · '+bytes(d.groups[id][1])+' · '+tr('APFS private')+' '+bytes(d.groups[id][2])
    b.setAttribute('aria-label',b.title)
    b.onclick=()=>{
      chosen=chosen===id?undefined:id
      for(const [k,buttons] of targets)for(const btn of buttons)btn.setAttribute('aria-pressed',String(k===chosen))
    }
    if(!targets.has(id))targets.set(id,[])
    targets.get(id)!.push(b)
    return b
  }
  for(const {id,x,y,width,height} of tiles){
    const tile=control(id,'tile')
    Object.assign(tile.style,{left:x+'%',top:y+'%',width:width+'%',height:height+'%'})
    // Small slices keep their true size, with a second full-width target below.
    if(width<15||height<15)tile.tabIndex=-1
    if(width>=25&&height>=33)tile.append(tag('strong',bytes(d.groups[id][1])))
    if(width>=16&&height>=16)tile.append(tag('span',small[id]))
    graph.append(tile)
  }
  if(tiles.length)area.append(graph)
  d.groups.map((g,i)=>({g,i})).filter(({g})=>g[0]).sort((a,b)=>b.g[1]-a.g[1]).forEach(({g,i})=>{
    const row=control(i,'mapRow')
    row.append(tag('span',names[i]),tag('span',bytes(g[1])),tag('span',bytes(g[2])))
    table.append(row)
  })
  if(targets.size)area.append(table)
}

export function cacheDiagram(area:HTMLElement,c:CacheSnapshot,workspace:string){
  const {kinds,shared}=cacheTotals(c)
  const bar=tag('div','','cacheChart')
  const legend=tag('div','','cacheLegend')
  for(const [key,name,color] of [['model',tr('Models'),'blue'],['package',tr('Dependencies'),'violet'],['tool',tr('Tools'),'accent']] as const){
    if(!kinds[key])continue
    const s=tag('i')
    s.style.flex=String(kinds[key])
    s.style.background='var(--'+color+')'
    s.title=name+' · '+bytes(kinds[key])
    bar.append(s)
    const info=tag('span',s.title)
    info.style.setProperty('--spot',s.style.background)
    legend.append(info)
  }
  if(bar.children.length)area.append(bar,legend)
  area.append(item(tr('Shared with other workspaces'),bytes(shared)))
  if(!shared)return
  const links=tag('div','','links')
  links.append(tag('span',workspace),tag('span',tr('Other workspaces')),tag('strong',tr('Shared')+' · '+bytes(shared)))
  area.append(links)
}
