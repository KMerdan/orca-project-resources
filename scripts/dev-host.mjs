// Isolated, in-memory settings. No connection to Orca and no implicit user directory.
import activate from '../dist/project-resources/src/worker.mjs'
export function mockProjects() {
  return [process.cwd(),...JSON.parse(process.env.ORCA_TEST_PROJECTS || '[]')].map(path=>({hostId:'local',kind:'folder',path}))
}
export function bridge(projects=mockProjects(),host={}) {
  const handlers = new Map(), values={}
  let changed
  const settings={
    get:async key => key ? values[key] : {...values},
    set:async (key,value)=>{values[key]=value; changed?.({key})},
    onDidChange(listener){changed=listener}
  }
  activate({
    panels:{handle(name,handler) { handlers.set(name,handler) }},
    settings,
    host:{call:async method=>{
      if (method==='workspace.readContext') return host.context??null
      if (method==='agents.list') return {agents:host.agents??[]}
      return {projects,workspaces:host.workspaces??[],truncated:false}
    }}
  })
  return Object.assign((name,input,signal=new AbortController().signal) => handlers.get(name)(input,{signal}),{settings})
}
