// Smoke-test the actual tarball, including its executable bit and relative module paths.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { syncBuiltinESMExports } from 'node:module'
import cp, { execFile, execFileSync, spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
const dir = mkdtempSync(join(realpathSync('/tmp'),'orca-resources-package-'))
try {
  const [archive,...files] = readFileSync('dist/SHA256SUMS','utf8').trim().split('\n').map(s => s.split('  '))
  const digest = p => createHash('sha256').update(readFileSync(p)).digest('hex')
  const path = join('dist',archive[1])
  assert.equal(digest(path),archive[0])
  const list = execFileSync('/usr/bin/tar',['-tzf',path],{encoding:'utf8'}).trim().split('\n')
  assert.deepEqual(list,files.map(f => f[1]))
  assert(list.every(s => s.startsWith('project-resources/') && !s.includes('..')))
  execFileSync('/usr/bin/tar',['-xzf',path,'-C',dir])
  for (const [hash,name] of files) assert.equal(digest(join(dir,name)),hash)
  const root = join(dir,'project-resources')
  assert(statSync(join(root,'bin/probe')).mode & 0o100)
  const unmeasured=join(dir,'未計測 project')
  mkdirSync(unmeasured)
  const manifest = JSON.parse(readFileSync(join(root,'orca-plugin.json')))
  assert.equal(manifest.license,'Apache-2.0')
  for (const file of ['LICENSE','NOTICE','third_party/Worktree-Load.LICENSE','third_party/Rust.LICENSES']) {
    assert.equal(digest(join(root,file)),digest(file),file)
  }
  assert.deepEqual(list.filter(path=>path.startsWith('project-resources/images/')),['project-resources/images/icon.png'])
  assert.equal(manifest.icon,'images/icon.png')
  assert(!manifest.cover && !manifest.screenshots)
  const launches=[],spawnNative=cp.spawn
  cp.spawn=(command,args,options)=>{
    if (command.endsWith('/bin/probe')) launches.push(args[0])
    return spawnNative(command,args,options)
  }
  syncBuiltinESMExports()
  const plugin = await import(pathToFileURL(join(root,manifest.main)).href)
  const handlers=new Map(),events=new Map(),settings={},changes=[],statuses=[],logs=[]
  const cli=async (...args)=>JSON.parse((await promisify(execFile)(join(root,'bin/project-resources'),
    ['cleanup','--json',...args],{timeout:5000,cwd:root})).stdout)
  const mcp=async target=>{
    const {command,args}=manifest.contributes.mcpServers[0]
    const child=spawn(command,args,{timeout:4000,env:{HOME:dir,PATH:'/usr/bin:/bin'}})
    const messages=[['initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}],
      ['notifications/initialized',{}],['tools/list',{}],
      ['tools/call',{name:'get_disk_cleanup_context',arguments:{workspace:target}}]]
    child.stdin.end(messages.map(([method,params],n)=>JSON.stringify({jsonrpc:'2.0',id:n===1?undefined:n,method,params})).join('\n')+'\n')
    let wire=''
    for await (const chunk of child.stdout) wire+=chunk
    const replies=wire.trim().split('\n').map(line=>JSON.parse(line))
    assert.deepEqual(replies.map(r=>r.id),[0,2,3])
    assert.equal(replies[0].result.serverInfo.version,manifest.version)
    assert.equal(replies[1].result.tools[0].name,'get_disk_cleanup_context')
    return JSON.parse(replies[2].result.content[0].text)
  }
  // Keep the packaged worker's private socket inside this test fixture.
  process.env.HOME=dir
  await plugin.default({
    events:{on:(key,fn)=>events.set(key,fn)},log:msg=>logs.push(msg),
    panels:{handle(name,handler) { handlers.set(name,handler) }},
    settings:{get:async () => ({...settings}),onDidChange(fn){changes.push(fn)}},
    host:{call:async (method,p)=>method==='statusBar.update'?statuses.push(p):method==='workspace.readContext'?
      {workspaceId:'test',branch:'main',displayName:'Test',terminals:[]}:
      {projects:[{hostId:'local',kind:'folder',path:root}],
        workspaces:[{id:'test',hostId:'local',kind:'folder',path:root,name:'Test',branch:'main'},
          {id:'other',hostId:'local',kind:'folder',path:unmeasured,name:'Test',branch:'main'}],truncated:false}}
  })
  try {
    assert.deepEqual(logs,[])
    assert.equal((await cli('--all')).status,'warming')
    assert.equal((await mcp(root)).status,'warming')
    assert.deepEqual(launches,[])
    // No panel requests until both automatic measurements finish.
    let snapshot
    for(let i=0;i<40;i++) {
      await wait(175)
      snapshot=await cli()
      if(snapshot.externalCache?.state==='fresh') break
    }
    assert.equal(snapshot?.disk?.files,files.length)
    assert.equal(snapshot.externalCache.state,'fresh')
    assert.equal(snapshot.docker.state,'missing')
    assert.equal(launches.filter(mode=>mode==='scan').length,1)
    assert(!launches.includes('live'))
    const before=[...launches]
    const started=performance.now()
    const reports=await Promise.all([cli('--all'),cli('--workspace',join(root,'src')),mcp(root),mcp('all')])
    const elapsed=performance.now()-started
    assert.deepEqual(reports[0].workspaces,reports[3].workspaces)
    assert.equal(reports[0].coverage.measured,1)
    assert.equal(reports[0].coverage.missing,1)
    assert.equal((await cli('--workspace',unmeasured)).status,'missing')
    assert.equal((await mcp(unmeasured)).status,'missing')
    assert.equal((await cli('--workspace',dir)).status,'unregistered')
    assert.deepEqual(reports[1].disk,reports[2].disk)
    assert.equal(reports[2].disk.at,snapshot.disk.at)
    assert.deepEqual(launches,before)
    assert(statuses.some(s=>s.text?.includes('MB')))
    console.log('Agent PASS — first measurements without a sidebar, 4 concurrent CLI / MCP requests in',
      Math.round(elapsed),'ms, no extra scanner starts')
    const sample = await handlers.get('resources.sample')({id:root,refresh:false})
    assert.equal(sample.rows.length,2)
    assert.equal(sample.detail.id,root)
    const signal=new AbortController().signal
    const current=await handlers.get('resources.current')({refresh:false},{signal})
    assert.equal(current.state,'ready')
    assert.equal(current.mode,'workspace')
    assert.equal(current.root,root)
    assert(!('rows' in current))
    const restored=await handlers.get('resources.saved')({key:current.key},{signal})
    assert.equal(restored.disk.at,snapshot.disk.at)
    assert.equal(restored.cache.at,snapshot.externalCache.at)
    const disk = await handlers.get('resources.disk')({id:root,key:current.key},{signal})
    assert.equal(disk.errors,0)
    assert.equal(disk.total[0],files.length)
    assert.equal((await cli()).disk.at,disk.at)
    events.get('workspace.removed')({workspaceId:'test',path:root,kind:'folder'})
    assert.equal((await cli()).status,'warming')
    settings.agentAccess=false
    changes.forEach(change=>change({key:'agentAccess'}))
    await wait(20)
    await assert.rejects(cli(),e=>JSON.parse(e.stdout).status==='offline')
    settings.agentAccess=true
    changes.forEach(change=>change({key:'agentAccess'}))
    await wait(50)
    assert.equal((await cli()).status,'warming')
    console.log('Archive PASS —',files.length,'verified files, executable permissions, project sample, focused workspace and APFS')
  } finally { plugin.deactivate() }
  await assert.rejects(cli(),e=>JSON.parse(e.stdout).status==='offline')
} finally { rmSync(dir,{recursive:true,force:true}) }
