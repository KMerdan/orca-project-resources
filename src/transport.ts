// Typed pipe to our own signed, hash-pinned Rust executable. No shell or PATH lookup.
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { collector } from './collector.ts'
export { verify } from './collector.ts'

const run = promisify(execFile)
const options = { cwd:'/', env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'} }
const maxFrame = 4 << 20
export async function probe<T>(args:string[], signal?:AbortSignal, timeout=2000):Promise<T> {
  const binary = await collector.binary()
  const result = await run(binary,args,{...options,signal,timeout,maxBuffer:maxFrame})
  return JSON.parse(result.stdout) as T
}

export type Channel<T> = {
  close():void
  expired():boolean
  read(signal?:AbortSignal):Promise<T>
}
export async function connect<T>(mode:'live'|'scan'|'catalog', config:unknown):Promise<Channel<T>> {
  const binary = await collector.binary()
  const first = JSON.stringify(config)+'\n'
  if (Buffer.byteLength(first)>maxFrame) throw Error('Directory index too large')
  const child = spawn(binary,[mode],{...options,stdio:['pipe','pipe','ignore']})
  let pending: {done(data:T):void; fail(error:Error):void} | undefined
  let closed = false, sent = false, buffer = '', last = performance.now()
  function close() {
    if (closed) return
    closed = true
    child.stdin.end()
    pending?.fail(Error('Local probe exited'))
    pending = undefined
  }
  child.on('error',close).on('close',close)
  child.stdin.on('error',close)
  child.stdout.setEncoding('utf8').on('error',close).on('data',(chunk:string)=>{
    if (!pending || buffer.length + chunk.length > maxFrame) { close(); return }
    buffer += chunk
    if (!buffer.endsWith('\n')) return
    last = performance.now()
    try { pending.done(JSON.parse(buffer) as T) }
    catch { close() }
    buffer = ''
    pending = undefined
  })
  return {
    close,
    expired: () => closed || performance.now() - last > 3800,
    read: signal => new Promise<T>((resolve,reject)=>{
      if (signal?.aborted) { close(); reject(signal.reason); return }
      if (pending || closed) { reject(Error('Local probe unavailable')); return }
      const timer = setTimeout(close,mode === 'live' ? 2500 : 15000)
      function release() {
        clearTimeout(timer)
        signal?.removeEventListener('abort',close)
      }
      pending = {
        done(data) { release(); resolve(data) },
        fail(error) { release(); reject(signal?.aborted ? signal.reason : error) }
      }
      signal?.addEventListener('abort',close,{once:true})
      child.stdin.write(sent ? 's' : first)
      sent = true
    })
  }
}
