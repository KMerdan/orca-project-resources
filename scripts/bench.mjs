import { bridge, mockProjects } from './dev-host.mjs'
import { discover } from '../dist/project-resources/src/catalog.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
const round = n => +n.toFixed(3)
const stats = timings => {
  const values = timings.toSorted((a,b)=>a-b)
  const at = fraction => round(values[Math.max(0,Math.ceil(values.length*fraction)-1)])
  return { n:values.length, medianMs:at(0.5),p95Ms:at(0.95),maxMs:at(1) }
}
const binary = 'dist/project-resources/bin/probe'
const projects = mockProjects()
const start = performance.now()
const catalog = await discover(projects)
const volume = process.cwd()
const indexMs = round(performance.now()-start)
const worker=bridge(projects,{
  context:{workspaceId:'test',branch:'main',displayName:'Project Resources',terminals:[]},
  workspaces:[{id:'test',hostId:'local',path:volume,kind:'folder',name:'Project Resources',branch:null}]
})
const before = performance.now()
const first = await worker('resources.sample',{id:'',refresh:false})
const firstMs = round(performance.now()-before)
const timings = [], native = [], sizes = []
const rounds = Math.max(3,Math.min(100,Number(process.env.ROUNDS||12)))
const interval = Math.max(500,Number(process.env.INTERVAL||600))
for (let i=0;i<rounds;i++) {
  const t = performance.now()
  const value = JSON.parse(execFileSync(binary,['sample',volume],{maxBuffer:4<<20}))
  native.push(performance.now()-t)
  assert(value.all.count + value.ignored.count > 0)
}
const frames = 32
const batch = spawnSync('/usr/bin/time',['-l',binary,'serve',volume,...(catalog.roots.size ? catalog.roots.keys() : [process.cwd()])],
  {input:'s'.repeat(frames),encoding:'utf8',maxBuffer:8<<20,env:{LC_ALL:'C',PATH:'/bin:/usr/bin'}})
assert.equal(batch.status,0)
const wire = batch.stdout.trim().split('\n')
assert.equal(wire.length,frames)
const capture = pattern => Number(batch.stderr.match(pattern)?.[1])
const probeProfile = {
  frames, groupedFrameBytes:Buffer.byteLength(wire[0]),
  peakRSS:capture(/(\d+)\s+maximum resident set size/),
  peakFootprint:capture(/(\d+)\s+peak memory footprint/),
  burstCpuMsPerFrame:round(1000*(capture(/([\d.]+) user/)+capture(/([\d.]+) sys/))/frames)
}
const cpu = process.cpuUsage()
const wall = performance.now()
let prev = first.at
for (let i=0;i<rounds;i++) {
  await wait(interval)
  const t = performance.now()
  const result = await worker('resources.current',{refresh:false})
  assert(result.state==='ready' && result.mode==='workspace' && result.root===volume)
  assert(!('rows' in result) && !('all' in result))
  const json = JSON.stringify(result)
  JSON.parse(json)
  timings.push(performance.now()-t)
  sizes.push(Buffer.byteLength(json))
  assert(result.at !== prev)
  prev = result.at
}
const used = process.cpuUsage(cpu)
const ms = (used.user+used.system)/1000
const elapsed = performance.now()-wall
const memory = process.memoryUsage()
const started = performance.now()
const own = await worker('resources.disk',{id:process.cwd()})
const diskMs = round(performance.now()-started)
const hashFiles = readFileSync('dist/SHA256SUMS','utf8').trim().split('\n').map(l => l.slice(66))
console.log(JSON.stringify({
  date:new Date().toISOString(),arch:process.arch, node:process.version, platform:process.platform,
  projects:first.rows.length,roots:first.roots, processes:first.all.count+first.ignored.count,
  matched:first.all.count,skipped:first.skipped, indexMs,firstMs,
  request:'resources.current', probeProfile, nativeWithSpawnAndParse:stats(native),workerWithJSON:stats(timings),interval,
  nodeParentCPUmsPerSample:round(ms/rounds),nodeParentCPUPercentOfOneCore:round(100*ms/elapsed),
  processRSS:memory.rss,processHeapUsed:memory.heapUsed, maxFrame:Math.max(...sizes),
  ownDisk:{diskMs,files:own.total[0],errors:own.errors},
  probeBytes:statSync(binary).size, archiveBytes:statSync('dist/'+hashFiles[0]).size,
  files:hashFiles.length-1, unpackedBytes:hashFiles.slice(1).reduce((s,f)=>s+statSync('dist/'+f).size,0)
},null,2))
