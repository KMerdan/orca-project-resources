import { describe, language, setLanguage, translate as tr, type Message } from './language.ts'
import { intervals, type Current } from './protocol.ts'
import type { CacheItem, CacheSnapshot, CacheFrame } from './cache.ts'
import type { Disk } from './disk.ts'
import type { Asset, Docker } from './docker.ts'
import type {Metric,Point,Reading as View} from './visuals.ts'
import {el,button,text,set,tag,item,bytes,percent,io,time,stamp,metricName,drawTrend,trendInfo,
  diskMap,cacheDiagram,storageBars,incompleteDisk,incompleteCache} from './draw.ts'
import {processList,taskInfo,type Selection} from './processes.ts'

let issue:Message|undefined
const error = (msg?:Message) => { issue=msg; text('error',msg?tr(msg):''); el('error').hidden = !msg }
const trend:Point[]=[]
type Tab='disk'|'cache'|'docker'
type Page='overview'|'task'|'scope'|Metric|Tab
let view:View|undefined,page:Page='overview',tab:Tab='disk'
let selection:Selection|undefined
let origin:HTMLElement|undefined,scroll=0
const list=processList((s,node)=>{selection=s;openPage('task',node)})
let disk:Disk|null=null, cache:CacheSnapshot|undefined, docker:Docker|undefined
let paused=false,timer:ReturnType<typeof setTimeout>|undefined
let sampling:AbortController|undefined,job:AbortController|undefined,ports:AbortController|undefined

function diskInfo(d: Disk | null) {
  const area = el('diskData')
  area.replaceChildren()
  if (!d || !d.visited) {
    area.append(tag('p',d ? tr('No directory was readable. Check access and retry.') : tr('Reads file metadata only. Skips symlinks and other volumes.'),'muted'))
    return
  }
  const [count,allocated,exclusive,linked,unknown] = d.total
  area.append(tag('p',tr('{0} files',count.toLocaleString(language)),'muted'))
  if (incompleteDisk(d))
    area.append(tag('p',tr('Partial · {0}/{1} roots · {2} errors · {3} timeouts · {4} mounts skipped',
      d.visited,d.expected,d.errors,d.stopped,d.mounts),'warn'))
  area.append(tag('strong',bytes(allocated),'big'))
  diskMap(area,d)
  area.append(item(tr('APFS private'),bytes(exclusive)),item(tr('Hard links / unknown'),bytes(linked)+' / '+bytes(unknown)))
  if (d.top.length) {
    const details = tag('details')
    details.append(tag('summary',tr('Largest dependency, build and cache folders')+' · ' + d.top.length))
    for (const [size,mt,path] of d.top) {
      details.append(tag('div',path,'path'),item(tr('Modified')+' ' + new Date(mt*1000).toLocaleDateString(language),bytes(size)))
    }
    area.append(details)
  }
  area.append(tag('p',tr('Private space does not predict cleanup savings. Git tracking and rebuild costs have not been checked.'),'muted'))
}

const reasons={
  'no-terminal':'No dedicated session process was found. Showing workspace totals.',
  multiple:'Several sessions are open. Showing workspace totals.',
  incomplete:'Process details are incomplete. Showing workspace totals.',
  unverified:'Session identity is uncertain. Showing workspace totals.'
} as const
const messages={
  preview:'This preview needs the local build. Run make package in the repository and install dist/project-resources.',
  unsupported:'Project Resources requires macOS 13 or later on Apple silicon or Intel.',
  installing:'Downloading and verifying the matching collector from GitHub…',
  offline:'Could not reach the GitHub release. Retrying automatically in a minute.',
  integrity:'The collector could not be verified. No collector was started.',
  none:'Select a local workspace in Orca.',
  missing:'No local directory matched. Refresh to try again.',
  remote:'Remote workspaces cannot be measured locally.',
  unavailable:'Waiting for the active workspace…'
} as const

function tasks(){if(view)list.update(view,!!ports)}
function resourceOpen(){return page==='disk'||page==='cache'||page==='docker'}
function showPage(){
  if(!view)return
  const area=el('explanation')
  const storage=resourceOpen()
  el('overview').hidden=page!=='overview'
  el('detail').hidden=page==='overview'
  el('resource').hidden=!storage
  if(page==='overview')return
  const scope=view.mode==='session'?tr('Terminal session'):tr('Shared workspace')
  text('detailScope',storage?tr('Shared workspace'):page==='scope'?view.name:scope)
  if(storage)text('detailTitle',tab==='disk'?tr('On disk'):tab==='cache'?tr('External cache'):'Docker')
  else if(page==='scope'){
    text('detailTitle',scope)
    area.replaceChildren(tag('p',view.reason?tr(reasons[view.reason]):tr('Only processes in this terminal and workspace are counted.')),
      item(tr('Workspace'),view.name),item(tr('Branch'),view.branch||'—'),
      tag('p',tr('Folder'),'muted'),tag('div',view.root,'path'),tag('p',tr('Disk and cache belong to the workspace.'),'muted'))
  }else if(page==='task'&&selection){
    text('detailTitle',selection.task.name)
    taskInfo(area,view,selection)
  }else if(page==='cpu'||page==='memory'||page==='io'){
    text('detailTitle',metricName(page))
    trendInfo(area,trend,page)
  }
}
function openPage(next:Page,node:HTMLElement){
  if(!view)return
  origin=node;scroll=window.scrollY
  page=next
  if(next==='disk'||next==='cache'||next==='docker')tab=next
  showPage()
  controls()
  window.scrollTo(0,0)
  button('back').focus({preventScroll:true})
}
function back(){
  if(page==='overview')return
  page='overview'
  selection=undefined
  el('explanation').replaceChildren()
  text('detailTitle','')
  if(view)display(view)
  showPage()
  controls()
  window.scrollTo(0,scroll)
  const target=origin?.isConnected&&!origin.hidden?origin:button('why')
  target.focus({preventScroll:true})
  origin=undefined
}
el('overview').addEventListener('click',event=>{
  const b=(event.target as Element).closest<HTMLElement>('[data-page]')
  if(b)openPage(b.dataset.page as Page,b)
})
button('back').onclick=back
function prefs(show:boolean){
  el('prefs').hidden=!show
  button('options').setAttribute('aria-expanded',String(show))
}
button('options').onclick=()=>prefs(!!el('prefs').hidden)
document.addEventListener('click',e=>{
  if(!el('prefs').hidden&&!(e.target as Element).closest('#options,#prefs'))prefs(false)
})
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return
  if(!el('prefs').hidden){prefs(false);button('options').focus()}
  else back()
})

function cacheNode(a:CacheItem) {
  const node=tag('details','','asset') as HTMLDetailsElement
  const summary=tag('summary')
  summary.append(item([describe(a.store),a.units?describe(a.label):a.label].filter(Boolean).join(' · '),bytes(a.allocated),
    (a.sharedWithOthers?tr('Shared across workspaces'):tr('Linked to workspace'))+' · '+tr('Private')+' '+bytes(a.exclusive)))
  node.append(summary)
  node.ontoggle=()=>{
    if (!node.open || node.children.length>1) return
    const info=tag('div','','assetInfo')
    info.append(tag('div',a.location,'path'),item(tr('Files'),a.files.toLocaleString(language)),
      item(tr('Modified'),a.latest?stamp(a.latest*1000):'—'),tag('p',tr('Matched by')+' · '+describe(a.evidence),'muted'))
    if (a.linked || a.unknown) info.append(item(tr('Hard links / unknown'),bytes(a.linked)+' / '+bytes(a.unknown)))
    if (a.partial) info.append(tag('p',tr('Some files or private sizes were unavailable.'),'warn'))
    node.append(info)
  }
  return node
}
function dockerNode(a:Asset) {
  const node=tag('details','','asset') as HTMLDetailsElement
  const summary=tag('summary')
  const label=a.sharedWithOthers?tr('Shared across workspaces'):a.uncertain?tr('Unverified'):tr('Linked to workspace')
  const state=a.state?describe(a.state):''
  const status=[label,state,a.inUse?tr('In use'):'',a.sharedStorage?tr('Shared storage'):''].filter(Boolean).join(' · ')
  const value=a.kind==='container'?a.memory==null?'—':bytes(a.memory)+' · '+percent(a.cpu??null):bytes(a.size)
  summary.append(item(a.name,value,status))
  node.append(summary)
  node.ontoggle=()=>{
    if (!node.open || node.children.length>1) return
    const info=tag('div','','assetInfo')
    info.append(tag('div',a.key,'path'),tag('p',tr('Matched by')+' · '+a.evidence.map(describe).join(' · '),'muted'))
    if (a.kind==='build') {
      const yes=(x:boolean|undefined)=>x===undefined?'—':x?tr('Yes'):tr('No')
      info.append(item(tr('In use'),yes(a.inUse)),item(tr('Shared storage'),yes(a.sharedStorage)),item(tr('Uses'),String(a.uses??'—')),
        item(tr('Last used'),a.lastUsed?stamp(a.lastUsed):'—'))
    }
    if (a.kind==='image') info.append(item(tr('Shared layers'),bytes(a.shared)),item(tr('Unique layers'),
      bytes(a.size!==null && a.shared!==null?a.size-a.shared:null)))
    if (a.imageId) info.append(tag('p',tr('Image')+' · '+a.imageId,'path'))
    if (a.refs!==null) info.append(item(tr('Container references, including stopped'),String(a.refs)))
    if (a.uncertain) info.append(tag('p',tr('Some mounts or references are unverified.'),'warn'))
    node.append(info)
  }
  return node
}
function categories<T extends {kind:string}>(area:HTMLElement,items:T[],names:Record<string,string>,make:(a:T)=>HTMLElement) {
  if (!items.length) return
  const nav=tag('div','','assetKinds'),list=tag('div')
  const more=tag('button',tr('Show more'),'action')
  let chosen:T[]=[],end=0
  const add=()=>{
    list.append(...chosen.slice(end,end+30).map(make))
    end+=30
    more.hidden=end>=chosen.length
  }
  more.onclick=add
  for (const [key,name] of Object.entries(names)) {
    const matching=items.filter(a=>a.kind===key)
    if (!matching.length) continue
    const b=tag('button',name+' '+matching.length)
    b.onclick=()=>{
      for (const n of nav.children) n.setAttribute('aria-pressed',String(n===b))
      chosen=matching
      end=0
      list.replaceChildren()
      add()
    }
    nav.append(b)
  }
  area.append(nav,list,more)
  const first=nav.firstElementChild as HTMLElement|null
  first?.click()
}
function showCache() {
  const area=el('cacheData')
  area.replaceChildren()
  if (!cache) {
    area.append(tag('p',tr('Checks a limited set of lockfiles, configuration and source files for cache links.'),'muted'))
    return
  }
  for (const message of cache.warnings) area.append(tag('p',describe(message),'warn'))
  if(incompleteCache(cache))area.append(tag('p',tr('Cache data incomplete'),'warn'))
  if (!cache.items.length) {area.append(tag('p',tr('No external cache links could be verified for this workspace.'),'muted'));return}
  area.append(tag('strong',bytes(cache.allocated),'big'),item(tr('APFS private'),bytes(cache.exclusive)))
  cacheDiagram(area,cache,view?.name??'')
  categories(area,cache.items,{model:tr('Models'),package:tr('Dependencies'),tool:tr('Tools')},cacheNode)
  area.append(tag('p',tr('A reference indicates possible use. Check before deleting.'),'muted'))
}
function showDocker() {
  const area=el('dockerData')
  area.replaceChildren()
  if (!docker) {
    area.append(tag('p',tr('Check local images, volumes, containers and build cache for this workspace.'),'muted'))
    return
  }
  for (const message of docker.warnings) area.append(tag('p',describe(message),'warn'))
  if (!docker.assets.length) {area.append(tag('p',tr('No Docker links could be verified for this workspace.'),'muted'));return}
  categories(area,docker.assets,{image:tr('Images'),volume:tr('Volumes'),container:tr('Containers'),build:tr('Build cache')},dockerNode)
  area.append(tag('p',tr('Images and build caches may share layers. Docker is measured separately from disk usage.'),'muted'))
}

type AutoTab=Exclude<Tab,'docker'>
let due={disk:0,cache:0}
let failed:Partial<Record<Tab,Message>>={}
let scheduled:ReturnType<typeof setTimeout>|undefined
let restoring:AbortController|undefined, dockerRequest:AbortController|undefined
let measuring:AutoTab|undefined
let scannedFiles:number|undefined
function scanProgress() {
  if (dockerRequest && (page==='docker'||!job)) return tr('Reading Docker…')
  if (measuring==='cache') return tr('Checking cache references…')
  if (measuring==='disk') return scannedFiles===undefined?tr('Measuring disk usage…'):
    tr('Disk · {0} files scanned',scannedFiles.toLocaleString(language))
  return ''
}
const actions={disk:'measure',cache:'readCache',docker:'readDocker'}
// Only the visible panel drives this foreground queue. Do not tie scans to process ticks,
// tab changes or terminal titles. Keep one native walk in progress at most.
function schedule(settle=180) {
  clearTimeout(scheduled)
  if (!view || restoring || job || paused || document.hidden) return
  const key=due.disk<=due.cache?'disk':'cache'
  scheduled=setTimeout(()=>void read(key,true),Math.max(settle,due[key]-Date.now()))
}
function nextScan(key:AutoTab,at:number,elapsed=0) {
  // Slow volumes and large checkouts get a longer rest between walks.
  due[key]=Math.min(at,Date.now())+Math.max(intervals[key],Math.min(3600000,elapsed*30))
}
async function restore(active:View) {
  const request=restoring=new AbortController()
  controls()
  try {
    const saved=await orca.plugin.request('resources.saved',{key:active.key},{signal:request.signal,timeoutMs:2500})
    if (restoring!==request || view?.key!==active.key) return
    if (saved.disk) {disk=saved.disk;diskInfo(disk);nextScan('disk',disk.at)}
    if (saved.cache) {cache=saved.cache;showCache();nextScan('cache',cache.at)}
  } catch {
    // A missed in-memory snapshot can always be measured normally.
  } finally {
    if (restoring===request) {
      restoring=undefined
      controls()
      schedule(750)
    }
  }
}
function controls() {
  const data={disk,cache,docker}
  storageBars(disk,cache)
  const warnings: string[]=[]
  if (disk && incompleteDisk(disk))warnings.push(tr('Disk data incomplete'))
  if (cache && incompleteCache(cache))warnings.push(tr('Cache data incomplete'))
  for(const key of ['disk','cache','docker'] as const){
    const problem=failed[key]
    if(problem)warnings.push(tr(problem))
  }
  text('scanWarning',warnings.join(' · '))
  const pending=(key:AutoTab)=>measuring===key?tr('Scanning…'):failed[key]?tr('Retrying soon'):
    paused?tr('Paused'):due[key]>Date.now()?tr('Canceled'):tr('Waiting')
  text('diskValue',disk?.visited?bytes(disk.total[1]):disk?tr('Partial'):pending('disk'))
  text('cacheValue',cache?(cache.items.length)?bytes(cache.allocated):incompleteCache(cache)?tr('Partial'):tr('No links'):pending('cache'))
  text('dockerValue',docker?tr('{0} items',docker.assets.length):dockerRequest?tr('Reading…'):tr('On demand'))
  for (const key of ['disk','cache','docker'] as const) {
    button(key).setAttribute('aria-expanded',String(key===page))
    el(key+'Data').hidden=key!==tab
    const b=button(actions[key])
    b.hidden=key!==tab
    b.disabled=key==='docker'?!!dockerRequest:!!(job || restoring)
    set(b,key==='docker' && !docker?tr('Read Docker'):tr('Refresh'))
  }
  text('updated',data[tab]?stamp(data[tab]!.at):tab==='docker'?tr('Not loaded'):pending(tab))
  const notice=failed[tab]
  text('notice',notice?tr(notice):'')
  el('job').hidden=!dockerRequest&&!job
  text('progress',scanProgress())
}
async function readDocker() {
  if (!view || dockerRequest) return
  const active=view,controller=dockerRequest=new AbortController()
  const {signal}=controller
  delete failed.docker
  controls()
  try {
    const result=await orca.plugin.request('resources.docker',{key:active.key},{signal,timeoutMs:30000})
    if (view?.key!==active.key || signal.aborted) return
    docker=result
    showDocker()
  } catch {
    if (!signal.aborted && view?.key===active.key) failed.docker='Could not read Docker. Try again.'
  } finally {
    if (dockerRequest===controller) {dockerRequest=undefined;controls()}
  }
}
async function read(key:AutoTab,automatic=false) {
  if (!view || job || restoring || (automatic && (paused || document.hidden))) return
  clearTimeout(scheduled)
  const active=view
  const controller=job=new AbortController()
  const {signal}=controller
  const started=performance.now()
  delete failed[key]
  measuring=key
  scannedFiles=undefined
  controls()
  let ticket:string|undefined
  try {
    const options={signal,timeoutMs:30000}
    for (;;) {
      signal.throwIfAborted()
      const args={key:active.key,...(ticket?{ticket}:{})}
      if (key==='disk') {
        const frame:Disk & {ticket?:string}=await orca.plugin.request('resources.disk',{...args,id:active.root},options)
        ticket=frame.ticket
        if (view?.key!==active.key || signal.aborted) return
        if (!frame.pending) {disk=frame;diskInfo(frame);break}
        scannedFiles=frame.total[0]
      } else {
        const frame:CacheFrame=await orca.plugin.request('resources.cache',args,options)
        ticket=frame.ticket
        if (view?.key!==active.key || signal.aborted) return
        if (frame.result) {cache=frame.result;showCache();break}
      }
      text('progress',scanProgress())
      if (!ticket) throw Error()
    }
    nextScan(key,Date.now(),performance.now()-started)
  } catch {
    if (!signal.aborted && view?.key===active.key) {
      failed[key]=key==='disk'?'Disk scan failed. Retrying shortly.':'Cache scan failed. Retrying shortly.'
      due[key]=Date.now()+60000
    }
  } finally {
    if (ticket) await orca.plugin.request('resources.cancel',{ticket}).catch(()=>{})
    if (job===controller) {
      job=measuring=undefined
      scannedFiles=undefined
      controls()
      schedule()
    }
  }
}
for (const k of ['disk','cache','docker'] as const) {
  button(actions[k]).onclick=()=>k==='docker'?void readDocker():void read(k)
}
button('cancel').onclick=()=>{
  if (dockerRequest && (page==='docker'||!job)) {dockerRequest.abort();return}
  if (measuring) nextScan(measuring,Date.now())
  job?.abort()
}
let portInfo:{at:number;entries:string;partial:boolean}|null|undefined
function showPorts() {
  const data=portInfo
  text('portData',ports?tr('Reading…'):data===null?tr('Could not read ports. Refresh and try again.'):
    data?time(data.at)+' · TCP '+(data.entries||tr('No listeners'))+(data.partial?' · '+tr('Partial'):''):'')
}
button('ports').onclick=async()=>{
  if (!view || ports) return
  const active=view,controller=ports=new AbortController()
  portInfo=undefined
  showPorts()
  tasks()
  try {
    const data=await orca.plugin.request('resources.ports',{key:active.key,id:active.root},{signal:controller.signal})
    if (view?.key!==active.key || controller.signal.aborted) return
    const entries=[...new Set(data.items.map(([pid,port])=>port+' (PID '+pid+')'))]
    portInfo={at:Date.now(),entries:entries.join(', '),partial:!!data.partial}
  } catch { if (!controller.signal.aborted) portInfo=null }
  finally { if (ports===controller) {ports=undefined;showPorts();tasks()} }
}
button('export').onclick=async()=>{
  if (!view || !orca.files) return
  prefs(false)
  const {tasks,key,...current}=view
  const report={schemaVersion:4,current,workspace:{disk,cache:cache??null,docker:docker??null},
    units:{at:'epoch-ms',memory:'bytes',cpu:'percent of one core',read:'bytes/s',write:'bytes/s',
      disk:'file allocation / APFS private bytes',cache:'shared references, latest in epoch-s',docker:'bytes, separate from APFS'}}
  try {
    await orca.files.saveAs({suggestedName:'orca-resources-'+current.at+'.json',mimeType:'application/json',data:JSON.stringify(report,null,2)})
  } catch { if (view?.key===key) error('Could not open the save dialog.') }
}

// Clear both visible and collapsed data before awaiting another workspace.
// Late samples, port lookups and scans must never paint into the new view.
let empty:Message|''='Reading workspace…'
let interval=2000
function reset(message:Message|'') {
  interval=2000
  empty=message
  view=undefined
  clearTimeout(scheduled)
  restoring?.abort()
  dockerRequest?.abort()
  ports?.abort()
  job?.abort()
  restoring=dockerRequest=measuring=undefined
  portInfo=undefined
  ports=job=undefined
  scannedFiles=undefined
  due={disk:0,cache:0}
  failed={}
  disk=null
  cache=docker=undefined
  list.clear()
  page='overview';tab='disk';selection=origin=undefined;scroll=0
  el('overview').hidden=false
  el('detail').hidden=true
  storageBars(null,undefined)
  prefs(false)
  trend.length=0
  error()
  el('current').hidden=button('export').hidden=true
  el('empty').hidden=false
  text('empty',message?tr(message):'')
  for (const id of ['updated','processTitle','scope','tasks','portData','path','workspace','branch','quality','progress','notice',
    'time','diskData','detailTitle','detailScope','explanation','scanWarning','cacheData','dockerData','diskValue','cacheValue','dockerValue']) text(id,'')
  for (const id of ['memory','cpu','io']) text(id,'—')
  for(const path of document.querySelectorAll('#summary .trend path'))path.removeAttribute('d')
  for (const id of ['branch','workspace','why','time']) el(id).title=''
  el('job').hidden=true
}
function display(s:Current) {
  if (s.state!=='ready') {
    reset(messages[s.state])
    if (['integrity','preview','unsupported'].includes(s.state)) interval=0
    if (s.state==='offline') interval=60000
    text('state',paused?tr('Paused'):tr('Waiting'))
    return
  }
  const changed=view?.key!==s.key
  if (changed) {
    if (view) lastEvent=undefined
    reset('')
    diskInfo(null)
    showCache()
    showDocker()
    window.scrollTo(0,0)
  }
  if (view && (s.at-view.at>10000||s.at<view.at)) trend.length=0
  if (view?.at!==s.at) {
    trend.push({at:s.at,memory:s.load.memory,cpu:s.load.cpu,io:io(s.load)})
    while(trend.length>31||s.at-trend[0].at>60000)trend.shift()
  }
  view=s
  el('empty').hidden=true
  el('current').hidden=false
  button('export').hidden=!orca.files
  text('state',paused?tr('Paused'):tr('Live · 2s'))
  const span=Math.round((s.at-trend[0].at)/1000)
  text('time',!paused&&span>0?tr('Last {0}s',span):time(s.at))
  el('time').title=stamp(s.at)
  text('workspace',s.name)
  el('workspace').title=s.name+' · '+s.root
  text('branch',s.branch)
  el('branch').hidden=s.name.length+s.branch.length>(language==='ja'?16:21)
  el('branch').title=s.branch
  const shared=s.mode==='workspace'
  text('scope',shared?tr('Shared workspace'):tr('Terminal session'))
  button('why').classList.toggle('shared',shared)
  button('why').title=s.reason?tr(reasons[s.reason]):tr('Only processes in this terminal and workspace are counted.')
  el('scopeIcon').setAttribute('d',shared?
    'M11 6.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M2 16q0-4 6-4t6 4m0-12a3 3 0 0 1 0 5.5m1 3q3 .5 3 3.5':
    'M2 3.5h16v13H2zM5 7l3 3-3 3m5 0h4')
  text('path',s.root)
  if(page==='overview'){
    text('memory',bytes(s.load.memory))
    text('cpu',percent(s.load.cpu))
    text('io',bytes(io(s.load)))
    for(const k of ['memory','cpu','io'] as const)drawTrend(trend,k)
    tasks()
  }else if(page==='memory'||page==='cpu'||page==='io')trendInfo(el('explanation'),trend,page)
  if(changed)void restore(s)
}
async function tick(refresh=false) {
  clearTimeout(timer)
  sampling?.abort()
  const request=sampling=new AbortController()
  try {
    const data=await orca.plugin.request('resources.current',{refresh},{signal:request.signal,timeoutMs:8000})
    if (!request.signal.aborted) display(data)
  } catch {
    if (!request.signal.aborted) display({state:'unavailable'})
  } finally {
    if (request===sampling) {
      sampling=undefined
      if (!paused && !document.hidden && interval) timer=setTimeout(()=>void tick(),interval)
    }
  }
}
function suspend() {
  clearTimeout(timer)
  clearTimeout(scheduled)
  sampling?.abort()
  job?.abort()
}
async function resume() {
  if (document.hidden || paused) return
  await tick(true)
  schedule(750)
}
button('refresh').onclick=()=>void tick(true)
function hint(id:string,label:string) {
  button(id).title=label
  button(id).setAttribute('aria-label',label)
}
button('pause').onclick=()=>{
  paused=!paused
  void orca.plugin.request('resources.pause',{paused}).catch(()=>{})
  document.body.classList.toggle('paused',paused)
  text('state',paused?tr('Paused'):tr('Connecting'))
  hint('pause',paused?tr('Resume sampling'):tr('Pause sampling'))
  button('pause').querySelector('path')!.setAttribute('d',paused?'M7 4v12l9-6z':'M7 5v10M13 5v10')
  if (paused) suspend()
  else void resume()
  if (view) {
    if(paused)text('time',time(view.at))
    controls()
  }
}
const picker=el('language') as HTMLSelectElement
const labels=Array.from(document.querySelectorAll<HTMLElement>('[data-i18n]'),
  node=>({node,key:node.textContent as Message}))
function localize(value:unknown) {
  const previous=language
  setLanguage(value)
  picker.value=language
  if (language===previous) return
  document.documentElement.lang=language
  for (const {node,key} of labels) set(node,tr(key))
  hint('pause',paused?tr('Resume sampling'):tr('Pause sampling'))
  hint('refresh',tr('Check current session'))
  hint('options',tr('Panel options'))
  document.querySelector('nav')!.setAttribute('aria-label',tr('Shared workspace resources'))
  text('empty',empty?tr(empty):'')
  if (!view) {text('state',paused?tr('Paused'):tr('Waiting'));return}
  // Repaint from the existing frame. Language changes must never trigger scans.
  display(view)
  showPage()
  diskInfo(disk)
  showCache()
  showDocker()
  controls()
  showPorts()
  error(issue)
}
let languageRequest=0
async function loadLanguage() {
  const request=++languageRequest
  try {
    const value=await orca.settings.get('language')
    if (request===languageRequest) localize(value)
  } catch { /* English remains available if the settings store is offline. */ }
}
picker.onchange=async()=>{
  const chosen=picker.value
  languageRequest++
  localize(chosen)
  picker.disabled=true
  try {await orca.settings.set('language',chosen); error()}
  catch {error('Could not save the language setting.')}
  finally {picker.disabled=false}
}
orca.settings.onDidChange(change=>{if (change.key==='language') void loadLanguage()})
void loadLanguage()
void orca.plugin.request('resources.pause',{paused:false}).catch(()=>{})
document.addEventListener('visibilitychange',()=>{if (document.hidden) suspend();else void resume()})
window.addEventListener('pagehide',()=>{suspend();reset('')})
orca.on('theme',({colorScheme})=>{document.documentElement.style.colorScheme=colorScheme})
let lastEvent:string|undefined
orca.on('workspace.changed',({context})=>{
  // Terminal titles can change for every command. A title change alone
  // neither changes the measured scope nor warrants a new diagnostic.
  const id=context?.workspaceId ? JSON.stringify([context.workspaceId,context.branch,context.terminals.map(t=>t.id).sort()]) : undefined
  if (id && id===lastEvent && view) return
  lastEvent=id
  clearTimeout(timer)
  sampling?.abort()
  reset(!context?messages.none:paused?'Workspace changed. Resume to see its usage.':'Waiting for the active workspace…')
  text('state',paused?tr('Paused'):tr('Connecting'))
  if (!paused && !document.hidden) void tick(true)
})
if (!sampling && !document.hidden) void tick()
