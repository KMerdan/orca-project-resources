import { translate as tr } from './language.ts'
import { breakdown,denominator,ratio,type Group,type Process,type Reading,type Sort } from './visuals.ts'
import { button,bytes,el,format,io,item,metricName,percent,ringPaint,set,tag,text,time } from './draw.ts'

const kinds={agent:'Agent',mcp:'MCP',test:'Test',build:'Build',browser:'Browser',shell:'Shell',shared:'Shared service',
  other:'Process','dev-server':'Dev server','package-manager':'Package manager'} as const
const colors={agent:'accent',mcp:'violet',test:'cyan',build:'amber',browser:'pink',shell:'gray',shared:'lime',
  other:'slate','dev-server':'blue','package-manager':'rose'}
type Kind=Process['kind']
type Entry=Group|Process
export type Selection={task:Process;total:number|null;at:number}
const shareLabel=(fraction:number|null)=>fraction===null?'—':fraction>0&&fraction<.01?'<1%':Math.round(fraction*100)+'%'

export function processList(open:(selected:Selection,source:HTMLButtonElement)=>void) {
  let sort:Sort='memory',grouped=false,limit=4
  let reading:Reading|undefined,busy=false
  let groups:Group[]=[]
  let hovered:Kind|undefined
  const expanded=new Set<Kind>()
  const container=el('tasks'),ring=button('ring')
  // Keep row nodes stable between samples, including the keyboard focus.
  const nodes=new Map<string,HTMLButtonElement>()

  function updateRing(kind?:Kind){
    if(!reading||!grouped)return
    const total=denominator(reading,sort)
    const selected=groups.find(g=>g.kind===kind)
    hovered=selected?.kind
    const parts=groups.map(g=>({color:selected&&g!==selected?'track':colors[g.kind],share:ratio(g[sort],total)??0}))
    ringPaint(ring,parts)
    const value=selected?selected[sort]:reading.load[sort]
    const [amount,unit]=format(value,sort).split(' ')
    const label=selected?tr(kinds[selected.kind]):metricName(sort)
    const share=selected?ratio(selected[sort],total):null
    set(ring.children[0],label)
    set(ring.children[1],share===null?amount:shareLabel(share))
    set(ring.children[2],share===null?(unit??''):format(value,sort))
    ring.title=metricName(sort)+' · '+format(reading.load[sort],sort)
    ring.setAttribute('aria-label',ring.title)
  }

  function configure(){
    const overview=el('overview')
    overview.classList.toggle('grouped',grouped)
    if(grouped)overview.append(el('storage'))
    else overview.append(el('processes'))
    button('flat').setAttribute('aria-pressed',String(!grouped))
    button('types').setAttribute('aria-pressed',String(grouped))
    ring.hidden=!grouped
    button('viewCpu').hidden=grouped&&sort==='cpu'
    button('viewMemory').hidden=grouped&&sort==='memory'
    ring.dataset.page=sort
  }
  function selectMode(enabled:boolean,key:Sort){
    if(enabled===grouped&&key===sort)return
    grouped=enabled
    sort=key
    hovered=undefined
    configure()
    paint()
  }
  button('flat').onclick=()=>selectMode(false,sort)
  button('types').onclick=()=>selectMode(true,sort)
  button('byCpu').onclick=()=>selectMode(grouped,'cpu')
  button('byMemory').onclick=()=>selectMode(grouped,'memory')
  button('more').onclick=()=>{
    if(grouped){
      if(expanded.size)expanded.clear()
      else for(const group of groups)expanded.add(group.kind)
    }else if(reading)limit=limit>=reading.tasks.length?4:limit+20
    paint()
  }
  function rowNode(key:string,entry:Entry) {
    const group='rows' in entry
    const node=tag('button','','process task '+(group?'group':grouped?'child':'single'))
    const info=tag('span','','identity'),name=tag('span','','who')
    name.append(tag('strong'),tag('small'),tag('span','','fraction'))
    info.append(name,tag('span','','meter'))
    node.append(info,tag('span'),tag('span'),tag('i','','arrow'))
    if(group){
      const {kind}=entry
      node.onclick=()=>{
        if(expanded.has(kind))expanded.delete(kind)
        else expanded.add(kind)
        paint()
      }
    } else {
      const {pid}=entry
      node.dataset.pid=String(pid)
      node.onclick=()=>{
        const t=reading?.tasks.find(a=>a.pid===pid)
        if(t&&reading)open({task:t,total:denominator(reading,'memory'),at:reading.at},node)
      }
    }
    const highlight=()=>updateRing(node.dataset.kind as Kind)
    node.onpointerenter=node.onfocus=highlight
    node.onpointerleave=node.onblur=()=>{if(hovered)updateRing()}
    nodes.set(key,node)
    return node
  }

  function paint(){
    if(!reading)return
    const s=reading
    text('processTitle',tr('Processes')+' · '+s.load.count)
    button('ports').disabled=busy||!s.load.count||Date.now()-s.at>30000
    const model=breakdown(s.tasks,sort)
    groups=model.groups
    const total=denominator(s,sort)
    const rows=model.rows
    for(const [id,key] of [['byMemory','memory'],['byCpu','cpu']] as const){
      text(id,metricName(key)+(sort===key?' ↓':''))
      button(id).setAttribute('aria-pressed',String(sort===key))
    }
    el('columns').hidden=!rows.length
    text('nameLabel',grouped?(total?tr('Type · share'):tr('Type')):tr('Process'))
    if(grouped)updateRing(hovered)
    const entries:Entry[]=[]
    if(grouped){
      for(const g of groups){
        entries.push(g)
        if(expanded.has(g.kind))entries.push(...g.rows)
      }
    }else entries.push(...rows.slice(0,limit))
    const kept=new Set<string>()
    for(const [i,t] of entries.entries()){
      const isGroup='rows' in t
      const key=isGroup?t.kind:(grouped?'c':'p')+t.pid
      kept.add(key)
      const row=nodes.get(key)??rowNode(key,t)
      if(container.children[i]!==row)container.insertBefore(row,container.children[i]??null)
      row.dataset.kind=t.kind
      const [info,mem,cpu]=row.children as HTMLCollectionOf<HTMLElement>
      const [who,meter]=info.children as HTMLCollectionOf<HTMLElement>
      const share=ratio(t[sort],total)
      set(who.children[0],isGroup?tr(kinds[t.kind]):t.name)
      set(who.children[1],isGroup?String(t.rows.length):t.kind==='mcp'?'MCP':'#'+t.pid)
      set(who.children[2],isGroup&&share!==null?shareLabel(share):'')
      if(isGroup)row.setAttribute('aria-expanded',String(expanded.has(t.kind)))
      row.style.setProperty('--spot','var(--'+(grouped?colors[t.kind]:sort==='memory'?'accent':'blue')+')')
      meter.hidden=share===null||grouped&&!isGroup
      meter.style.setProperty('--portion',(share??0)*100+'%')
      set(mem,bytes(t.memory));set(cpu,percent(t.cpu))
      row.title=(isGroup?tr(kinds[t.kind]):t.name+' · PID '+t.pid+' · '+tr(kinds[t.kind])+(t.inherited?' · '+tr('Inferred'):''))+
        ' · '+bytes(t.memory)+' · '+percent(t.cpu)
    }
    for(const [key,node] of nodes)if(!kept.has(key)){node.remove();nodes.delete(key)}
    el('more').hidden=grouped?!groups.length:rows.length<=4
    text('more',grouped?(expanded.size?tr('Collapse all'):tr('Expand all')):
      limit>=rows.length?tr('Show fewer'):tr('Show more · {0} left',rows.length-limit))
    text('quality',[
      !rows.length?tr('No matching processes in this workspace.'):'',
      rows.length<s.load.count?tr('Showing {0} of {1} processes',rows.length,s.load.count):s.partial?tr('Some processes are missing.'):'',
      s.load.warming?tr('Waiting for a second sample · {0}',s.load.warming):''
    ].filter(Boolean).join(' · '))
  }
  return {
    update(s:Reading,portsBusy:boolean){reading=s;busy=portsBusy;paint()},
    clear(){
      reading=hovered=undefined
      groups=[];limit=4
      expanded.clear();nodes.clear();container.replaceChildren()
      for(const child of ring.children)set(child,'')
      ring.removeAttribute('style');ring.removeAttribute('title');ring.removeAttribute('aria-label')
    }
  }
}

// Freeze the tapped sample: a recycled PID must not silently change the subject.
export function taskInfo(area:HTMLElement,s:Reading,selection:Selection){
  const {task:t,at,total}=selection
  const top=tag('div','','line')
  top.append(tag('span',tr(kinds[t.kind]),'badge'),tag('span','PID '+t.pid+' · '+tr('Sample at {0}',time(at)),'muted'))
  const fraction=ratio(t.memory,total)
  const ratioBox=tag('div','','ring')
  if(fraction!==null){
    ratioBox.append(tag('strong',percent(fraction*100)),tag('small',tr('Memory')))
    ringPaint(ratioBox,[{color:'accent',share:fraction}])
  }
  const numbers=tag('div','','spacer')
  numbers.append(item(tr('Memory'),bytes(t.memory)),item('CPU',percent(t.cpu)),item(tr('Disk I/O / s'),bytes(io(t))))
  const stats=tag('div','','stats line')
  if(fraction!==null)stats.append(ratioBox)
  stats.append(numbers)
  const title=tag('h3','','line')
  title.append(tag('span',tr('Workspace link')),tag('span','','spacer'),tag('small',t.inherited?tr('Inferred'):tr('Direct'),t.inherited?'badge inferred':'badge'))
  const path=tag('div','','pathway'+(t.inherited?' indirect':''))
  const step=(name:string,note:string)=>{
    const node=tag('div','','step')
    node.append(tag('strong',name),tag('small',note,'muted'))
    path.append(node)
  }
  step(s.name,s.root)
  if(t.inherited)step(tr('Ancestor process'),tr('Matched to workspace'))
  step(t.name,t.inherited?tr('Inherited workspace link'):tr('Working directory in workspace'))
  area.replaceChildren(top,stats,tag('p',t.kind==='mcp'?tr('MCP servers provide tools or data to AI clients.'):tr('Classified by process name'),'muted'),
    title,path,tag('p',tr('Launcher unknown'),'muted'))
}
