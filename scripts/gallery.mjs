// Render the actual panel with deterministic data. No live host, terminal, network,
// file inventory or directories from the user's account enter the screenshots.
import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { readFileSync, mkdirSync, statSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'

const output='images'
mkdirSync(output,{recursive:true})
const mark=`<svg viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg">
  <rect x="1" y="1" width="126" height="126" rx="29" fill="#121c26" stroke="#304251" stroke-width="2"/>
  <g fill="none" stroke-width="12" transform="rotate(-90 64 64)">
    <circle cx="64" cy="64" r="45" pathLength="100" stroke="#63e4c1" stroke-dasharray="41 59"/>
    <circle cx="64" cy="64" r="45" pathLength="100" stroke="#8db4ff" stroke-dasharray="30 70" stroke-dashoffset="-43"/>
    <circle cx="64" cy="64" r="45" pathLength="100" stroke="#c3a2ff" stroke-dasharray="16 84" stroke-dashoffset="-75"/>
    <circle cx="64" cy="64" r="45" pathLength="100" stroke="#f8bd77" stroke-dasharray="5 95" stroke-dashoffset="-93"/>
  </g>
  <path d="M42 52 64 40 86 52V76L64 88 42 76Z M42 52 64 64 86 52 M64 64V88"
    fill="none" stroke="#f2f8fc" stroke-width="5" stroke-linejoin="round"/>
</svg>`

// Sample a minute of build activity with a peak followed by a quiet period.
function fixture(lang) {
  if(location.pathname!=='/panel.html')return
  const GiB=2**30,MiB=2**20,root='/Projects/studio'
  const at=Date.parse('2026-10-08T14:32:00Z')
  const groups=[[112,1,.75],[22,.375,.25],[2500,7.5,5.25],[2790,3.5,2.75],[200,.625,.5],[0,0,0]]
    .map(([n,allocated,privateSize])=>[n,allocated*GiB,privateSize*GiB,0,0,0])
  const disk={at,visited:1,expected:1,errors:0,stopped:0,mounts:0,symlinks:0,
    total:[5624,13*GiB,9.5*GiB,0,0,0],top:[],groups,pending:false}
  const items=[
    {kind:'model',store:'Hugging Face',location:'~/.cache/huggingface/hub',unit:'studio/vision',label:'studio/vision',
      evidence:'Model ID',allocated:6*GiB,exclusive:5*GiB},
    {kind:'package',store:'uv',location:'~/.cache/uv',sharedWithOthers:true,evidence:'Python exact version',
      allocated:4*GiB,exclusive:GiB/2}
  ].map(row=>({latest:at/1000-1200,files:1234,unit:'',label:'',owners:[root],partial:false,unknown:0,linked:0,...row}))
  const cache={at,items,warnings:[],files:2468,stores:2,allocated:10*GiB,exclusive:5.5*GiB,partial:false}
  const cpu=[5,6,5,7,9,12,9,11,10,8,9,18,43,54,39,27,19,22,26,19,11,10,13,10,9,16,33,40,28,19,14]
  const io=[1,1,1,3,9,8,4,2,1,2,3,2,1,4,9,15,10,7,4,2,1,1,2,3,4,5,3,4,9,8,6]
  const memory=[0,7,5,10,40,53,66,60,59,80,77,83,99,130,122,134,112,109,100,75,68,61,66,70,71,79,120,126,104,100,92]
  let tick=-1
  function current(){
    const n=tick=Math.min(30,tick+1)
    const tasks=[['codex','agent',720+memory[n],3],['node','dev-server',352,2],['playwright-mcp','mcp',220,.4],
      ['esbuild','build',184,cpu[n]],['vite','dev-server',128,1.2],['docs-mcp','mcp',80,.3],
      ['git-mcp','mcp',44,.1],['zsh','shell',24,.1],['zsh','shell',22,0]]
      .map(([name,kind,mb,pc],i)=>({name,kind,pid:4120+17*i,inherited:i===2||i===3,root,
        memory:mb*MiB,cpu:pc,read:(i===3?6:1)*4096*io[n],write:1024*io[n]}))
    const sum=k=>tasks.reduce((v,t)=>v+t[k],0)
    return {state:'ready',mode:'session',key:'example',name:'Studio',branch:'feature/preview',root,
      at:at+2000*n,tasks,partial:false,load:{count:tasks.length,inherited:2,warming:0,
        memory:sum('memory'),cpu:sum('cpu'),read:sum('read'),write:sum('write')}}
  }
  window.orca={on(){},settings:{get:async()=>lang,onDidChange(){}},
    plugin:{request:async name=>{
      if(name==='resources.current')return current()
      if(name==='resources.saved')return {disk,cache}
      if(name==='resources.docker'){
        const asset=(kind,name,size,fields)=>({kind,key:kind+':'+name,name,size,owners:[root],manual:[],
          evidence:['Compose'],uncertain:false,shared:null,refs:null,...fields})
        return {at,warnings:[],assets:[
          asset('image','studio/api:latest',640*MiB,{refs:1,shared:220*MiB}),
          asset('container','studio-api',null,{state:'running'}),
          asset('build','source.local',GiB,{key:'build:studio-42',evidence:['Build context'],
            inUse:true,sharedStorage:false,uses:12,lastUsed:at-240000}),
          asset('build','regular',420*MiB,{key:'build:studio-17',evidence:['Manual link'],
            inUse:false,sharedStorage:true,uses:4,lastUsed:at-900000})
        ]}
      }
      if(name==='resources.pause')return null
      throw Error('Unexpected panel request '+name)
    }}}
}

const panels=['panel.html','panel.css','panel.ts','language.ts','protocol.ts','processes.ts','draw.ts','visuals.ts']
const files=new Map(panels.map(file=>{
  const body=readFileSync(join('src',file),'utf8')
  return ['/'+file,file.endsWith('.ts')?{body:stripTypeScriptTypes(body,{mode:'transform'}),contentType:'text/javascript'}:
    {body,contentType:file.endsWith('css')?'text/css':'text/html'}]
}))
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined})
const font='-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif'
const panel='<iframe src="/panel.html" title="Session Resources"></iframe>'
const screens=(dark,count=2)=>`
<style>
  body{margin:0;display:flex;align-items:center;justify-content:center;gap:${count===3?20:32}px;height:100vh;
    background:${dark?'#101921':'#e4edf1'};color-scheme:${dark?'dark':'light'}}
  iframe{width:${count===3?29:46}%;height:calc(100% - ${count===3?28:54}px);border:0;border-radius:12px;
    box-shadow:0 0 0 1px ${dark?'#38444d':'#cbd5db'},0 7px 15px #0c192513}
</style>${panel.repeat(count)}`
const cover=(lang='en')=>`
<style>
  *{box-sizing:border-box}
  body{margin:0;height:100vh;overflow:hidden;font-family:${font};color:#f2f7ff;
    background:radial-gradient(ellipse at 93% 25%,#173435 0%,transparent 44%),
    radial-gradient(ellipse at 12% 105%,#192b43,transparent 48%),#0d151f}
  body:before{content:"";position:absolute;inset:0;background:radial-gradient(#9ce4f630 0.8px,transparent 0.95px) 0 0/15px 15px;mask-image:linear-gradient(115deg,transparent 27%,black 100%)}
  main{position:absolute;top:51px;left:52px}
  header{display:flex;align-items:center;gap:13px;font:600 12px ${font};letter-spacing:2px;color:#ccdce5}
  header svg{width:49px;height:49px}
  h1{font-size:67px;letter-spacing:-.85px;line-height:.99;font-weight:680;margin:30px 0 19px}
  h1 span{color:#76e3c6}
  p{font-size:19px;letter-spacing:-.3px;line-height:1.4;color:#c7d5e0;margin:0}
  main:lang(ja) header{letter-spacing:1px;font-size:14px}
  main:lang(ja) p{font:500 19px/1.55 "Hiragino Sans",sans-serif;letter-spacing:.15px;color:#dae6ef}
  iframe{position:absolute;right:41px;top:26px;border:none;width:414px;height:565px;transform-origin:right top;transform:scale(.79);
    border-radius:16px;box-shadow:0 0 0 1.2px #61778088,0 20px 42px #05081060;color-scheme:dark}
  .lines{position:absolute;bottom:0;left:0;width:436px;height:139px}
</style>
<main lang="${lang}"><header>${mark} ${lang==='ja'?'Orca プラグイン  /  macOS':'ORCA PLUGIN'}</header>
<h1>Project<br><span>Resources</span></h1>
<p>${lang==='ja'?'CPU・メモリ・ディスクの使用量を<br>Orcaのサイドバーで確認':'See what’s using CPU, memory<br>and disk in your workspace.'}</p></main>
<svg class="lines" viewBox="0 0 436 139" fill="none"></svg>
${panel}`
async function capture(name,layout,width,height,views=[],lang='en',dark=true,directory=output) {
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:2,locale:lang==='ja'?'ja-JP':'en-US',
    timezoneId:'UTC',colorScheme:dark?'dark':'light',reducedMotion:'reduce'})
  try {
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.clock.setFixedTime(new Date('2026-10-08T14:33:00Z'))
    await page.addInitScript(fixture,lang)
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      const file=url.pathname==='/'?{body:'<!doctype html><meta charset=utf-8>'+layout,contentType:'text/html'}:files.get(url.pathname)
      if (url.hostname!=='gallery.invalid'||!file) return route.abort()
      return route.fulfill(file)
    })
    await page.goto('https://gallery.invalid/')
    const frames=page.frames().filter(f=>f!==page.mainFrame())
    assert.equal(views.length,frames.length)
    for(const [i,frame] of frames.entries()){
      await frame.locator('#storage').waitFor({timeout:4000})
      await frame.evaluate(async view=>{
        const click=selector=>document.querySelector(selector).click()
        for(let i=0;i<30;i++){click('#refresh');await Promise.resolve();await Promise.resolve()}
        if (view==='groups'||view==='expanded')click('#types')
        if (view==='expanded')click('#tasks [data-kind=mcp]')
        if (view==='process')click('#tasks [data-kind=build]')
        if (view==='cpu')click('#viewCpu')
        if (view==='disk'){click('#disk');click('.tile')}
        if (view==='docker'){
          click('#docker')
          click('#readDocker')
          await Promise.resolve()
          await Promise.resolve()
          click('#dockerData .assetKinds button:last-child')
          document.querySelectorAll('#dockerData .asset summary').forEach(el=>el.click())
        }
        if (view==='cache'){
          click('#cache')
          click('#cacheData .assetKinds button:nth-child(2)')
          click('#cacheData .asset summary')
        }
        document.activeElement.blur()
        await document.fonts.ready
      },views[i])
      const {h,w,vh,vw,text}=await frame.evaluate(()=>({h:document.documentElement.scrollHeight,w:document.documentElement.scrollWidth,
        vh:innerHeight,vw:innerWidth,text:document.body.innerText}))
      assert.equal(w,vw,name+' horizontal overflow')
      assert(h<=vh+1,name+' '+views[i]+' needs '+h+'px, got '+vh)
      assert(!text.includes('/Users/') && text.includes('Studio'))
      if(lang==='ja')assert(/[ぁ-んァ-ン一-龯]/.test(text),name+' missing Japanese labels')
      if(views[i]==='cache')assert(text.includes('~/.cache/uv'))
    }
    if(name==='cover'||name==='cover-ja'){
      // Use the actual preview's time series as the cover illustration.
      const trends=await frames[0].evaluate(()=>['mTrend','cTrend','iTrend'].map(id=>document.getElementById(id).getAttribute('d')))
      await page.evaluate(lines=>{
        const colors=['#60dbbd','#92b9ff','#efb97a']
        document.querySelector('.lines').innerHTML=
          '<defs><pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" stroke="#a6cbdf" opacity=".14"/></pattern></defs>'+
          '<rect width="100%" height="100%" fill="url(#grid)"/>'+
          lines.map((d,i)=>'<path stroke="'+colors[i]+'" stroke-width="'+(i===0?2:1.45)+'" opacity="'+(i===0?1:.69)+'" fill="none" stroke-linejoin="round" vector-effect="non-scaling-stroke" transform="translate(-6 '+(i*28+2)+') scale(4.6 2.2)" d="'+d+'"/>').join('')
      },trends)
    }
    await page.mouse.move(0,0)
    mkdirSync(directory,{recursive:true})
    const path=join(directory,name+'.png')
    if(process.argv.includes('--preview')){
      mkdirSync('.build/gallery',{recursive:true})
      await page.screenshot({path:join('.build/gallery',name+'.png'),scale:'css',animations:'disabled'})
    }
    await page.screenshot({path,animations:'disabled',omitBackground:name==='icon'})
    assert.deepEqual(errors,[])
    console.log(path,width*2+'×'+height*2,statSync(path).size+' bytes')
  } finally {await page.close()}
}
try {
  await capture('icon','<style>body{margin:0}svg{display:block}</style>'+mark,128,128)
  await capture('cover',cover(),800,500,['groups'])
  await capture('cover-ja',cover('ja'),800,500,['groups'],'ja')
  await capture('session',screens(true),1152,720,['overview','expanded'])
  await capture('storage',screens(false,3),1280,800,['disk','cache','docker'],'en',false)
  await capture('activity',screens(true),1040,650,['cpu','process'])
  await capture('japanese',screens(false),1200,750,['expanded','cache'],'ja',false)
  await capture('storage-ja',screens(false,3),1280,800,['disk','cache','docker'],'ja',false,'docs/images')
  await capture('activity-ja',screens(true),1040,650,['cpu','process'],'ja',true,'docs/images')
} finally {await browser.close()}
