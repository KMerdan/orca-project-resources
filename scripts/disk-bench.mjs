// Explicit read-only regression. Simulate the local Orca project list.
import { bridge } from './dev-host.mjs'
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
const worker=bridge()
const view=()=>worker('resources.sample',{id:'',refresh:true})
let index=await view()
const start=performance.now(), samples=new Map(), initialRoots=index.roots
const stats={requests:0,maxRequestMs:0,rechecked:0}
for (let round=0;round<3;round++) {
  const pending=index.rows.filter(row=>!row.disk).sort((a,b)=>b.paths-a.paths)
  if (!pending.length) break
  if (round) stats.rechecked+=pending.length
  for (const row of pending) {
    let d, progress=0
    const begin=performance.now()
    do {
      const t=performance.now()
      d=await worker('resources.disk',{id:row.id,ticket:d?.ticket})
      stats.requests++
      stats.maxRequestMs=Math.max(stats.maxRequestMs,Math.round(performance.now()-t))
      assert(d.total[0]>=progress)
      progress=d.total[0]
      if (d.pending) assert(d.ticket)
    } while (d.pending)
    assert.equal(d.expected,row.paths)
    assert.equal(d.visited,d.expected)
    assert.equal(d.groups.reduce((n,g)=>n+g[2],0),d.total[2])
    assert.equal(d.groups.reduce((n,g)=>n+g[1],0),d.total[1])
    assert.equal(d.errors,0)
    samples.set(row.id,d)
    const ms=Math.round(performance.now()-begin)
    if (ms>2000 || samples.size%25===0)
      console.error(samples.size+'/'+index.rows.length,ms+'ms',d.visited+'/'+d.expected)
  }
  const next=await view()
  if (index.revision===next.revision) assert(next.rows.every(r=>r.disk),'stable catalog lost a snapshot')
  index=next
}
const summary={projects:index.rows.length,roots:index.roots,completed:0,visited:0,
  files:0,allocated:0,exclusive:0,errors:0,unknown:0,mounts:0}
for(const row of index.rows) {
  const d=samples.get(row.id)
  assert(row.disk && d && row.disk.at===d.at,'catalog still changing after three passes')
  summary.completed++
  summary.visited+=d.visited
  summary.errors+=d.errors
  summary.files+=d.total[0]
  summary.allocated+=d.total[1]
  summary.exclusive+=d.total[2]
  summary.unknown+=d.total[4]
  summary.mounts+=d.mounts
}
const durationMs=Math.round(performance.now()-start)
const cached=index.rows.filter(r=>r.disk).length
console.log(JSON.stringify({...summary,...stats,initialRoots,durationMs,cached},null,2))
assert.equal(summary.visited,summary.roots)
assert.equal(summary.errors,0)
assert.equal(cached,summary.projects)
