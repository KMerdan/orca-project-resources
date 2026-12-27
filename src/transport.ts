// Typed pipe to our own signed, hash-pinned Rust executable. No shell or PATH lookup.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expected } from './native-id.ts'

const run = promisify(execFile)
const binary = fileURLToPath(new URL('../bin/probe', import.meta.url))
const options = { cwd:'/', env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'} }
const maxFrame = 4 << 20
export async function verify(path:string, digest:string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size > 1024 * 1024 || (st.mode & 0o022) || !(st.mode & 0o100) ||
        createHash('sha256').update(await file.readFile()).digest('hex') !== digest)
      throw Error('Probe integrity or permission check failed. Rebuild the plugin.')
  } finally { await file.close() }
}
async function check() {
  if (process.platform !== 'darwin') throw Error('Requires macOS')
  await verify(binary,expected)
}
export async function probe<T>(args:string[], signal?:AbortSignal, timeout=2000):Promise<T> {
  await check()
  const result = await run(binary,args,{...options,signal,timeout,maxBuffer:maxFrame})
  return JSON.parse(result.stdout) as T
}

export type Channel<T> = {
  close():void
  expired():boolean
  read(signal?:AbortSignal):Promise<T>
}
export async function connect<T>(mode:'live'|'scan'|'catalog', config:unknown):Promise<Channel<T>> {
  await check()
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
