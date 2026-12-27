import {assert,test} from 'orca/testing'
import {breakdown,cacheTotals,denominator,diskTiles,ratio,series,type Process,type Reading} from '../src/visuals.ts'
import type { CacheItem } from '../src/cache.ts'

const proc=(pid:number,kind:Process['kind'],memory:number,cpu:number|null):Process=>
  ({pid,name:kind,kind,memory,cpu,root:'/studio',inherited:false,read:null,write:null})
const tasks=[proc(52,'mcp',30,12),proc(17,'agent',80,5),proc(19,'mcp',30,40)]
const sample:Reading={state:'ready',key:'a',at:5,name:'Studio',root:'/studio',branch:'',mode:'session',tasks,partial:false,
  load:{count:3,memory:140,cpu:57,read:5,write:3,warming:0,inherited:0}}

test('Sorting is stable, descending and never changes the source or double counts grouped members',()=>{
  const a=breakdown(tasks,'memory'),b=breakdown(tasks,'cpu')
  assert.deepEqual(a.rows.map(t=>t.pid),[17,19,52])
  assert.deepEqual(tasks.map(t=>t.pid),[52,17,19])
  assert.deepEqual(a.groups.map(g=>g.memory),[80,60])
  assert.equal(b.groups[0].kind,'mcp')
  assert.equal(b.groups[0].cpu,52)
  assert.deepEqual(b.groups[0].rows.map(t=>t.pid),[19,52])
  assert.equal(denominator(sample,'cpu'),57)
})

test('Zero, first samples, partial scopes and missing rows have no misleading percentages',()=>{
  const warming={...sample,load:{...sample.load,warming:1}}
  assert.equal(denominator(warming,'cpu'),null)
  assert.equal(denominator(warming,'memory'),140)
  assert.equal(breakdown([...tasks,proc(106,'mcp',10,null)],'cpu').groups[1].cpu,null)
  assert.equal(denominator({...sample,partial:true},'memory'),null)
  assert.equal(denominator({...sample,tasks:tasks.slice(1)},'memory'),null)
  assert.equal(denominator({...sample,load:{...sample.load,cpu:0}},'cpu'),null)
  assert.equal(ratio(0,0),null)
  assert.equal(ratio(0,7),0)
  assert.equal(ratio(null,7),null)
  assert.equal(ratio(9,10),.9)
})

test('Disk tile areas match allocated byte shares without overlaps even at extreme ratios',()=>{
  assert.deepEqual(diskTiles([0,0]),[])
  for(const values of [[10],[1,0,12,3,2],[1,1,1,1,1,1],[3,1,1000000000,0,4]]){
    const tiles=diskTiles(values)
    const sum=values.reduce((x,y)=>x+y,0)
    assert.equal(tiles.length,values.filter(n=>n>0).length)
    for(const a of tiles){
      assert.equal(Math.abs(a.width*a.height/10000-values[a.id]/sum)<1e-10,true)
      assert.equal(a.x>=0&&a.y>=0&&a.x+a.width<100.000001&&a.y+a.height<100.000001,true)
      for(const b of tiles)if(a.id!==b.id){
        assert.equal(a.x+a.width<=b.x+1e-8||b.x+b.width<=a.x+1e-8||a.y+a.height<=b.y+1e-8||b.y+b.height<=a.y+1e-8,true)
      }
    }
  }
})

test('External cache categories and shared subset do not add local files or count owners twice',()=>{
  const entry=(kind:CacheItem['kind'],allocated:number,sharedWithOthers:boolean):CacheItem=>({
    kind,allocated,sharedWithOthers,location:'cache',store:'store',files:1,exclusive:0,latest:0,partial:false,
    unknown:0,linked:0,owners:['root'],evidence:'test',unit:'',label:''})
  const items=[entry('model',6,false),entry('package',4,true),entry('tool',1,true)]
  assert.deepEqual(cacheTotals({at:1,items,files:3,stores:3,allocated:11,exclusive:0,warnings:[],partial:false}),
    {shared:5,kinds:{model:6,package:4,tool:1}})
})

test('Trend windows fit observed timestamps, break across missing samples and omit missing values from averages',()=>{
  const points=[2,null,4,0].map((cpu,i)=>({cpu,at:1000+2000*i,memory:5,io:null}))
  const chart=series(points,'cpu')
  assert.equal(chart.peak,4)
  assert.equal(chart.average,2)
  assert.equal(chart.path.split('M').length,3)
  assert.equal(chart.area.split('Z').length,3)
  assert.equal(chart.path.includes('99.00'),true)
  assert.equal(chart.path.includes('1.00 '),true)
  assert.equal(series(points,'io').path,'')
  assert.equal(series(points,'io').average,null)
  assert.equal(series(points.slice(0,1),'memory').path.includes('NaN'),false)
})
