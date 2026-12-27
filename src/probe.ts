import { homedir } from 'node:os'
import type { Catalog } from './catalog.ts'
import { connect, type Channel } from './transport.ts'
import type { Frame } from './metrics.ts'

export type Ports = { items: [number,number][]; partial: number }

function configuration(catalog:Catalog) {
  const paths:Array<[string,string,string]> = []
  for (const path of catalog.roots.keys()) {
    for (const spelling of new Set([path,path.normalize('NFD')])) paths.push([spelling,path,path])
  }
  return {volume:homedir(),paths}
}

export function sampler() {
  let channel:Channel<Frame> | undefined, active:Catalog | undefined
  const close = () => { channel?.close(); channel=undefined; active=undefined }
  return {
    close,
    async sample(catalog:Catalog):Promise<Frame> {
      if (!channel || channel.expired() || active!==catalog) {
        close()
        channel = await connect<Frame>('live',configuration(catalog))
        active = catalog
      }
      try { return await channel.read() }
      catch {
        // A sleeping Mac may have crossed the idle deadline between the two calls.
        close()
        channel = await connect<Frame>('live',configuration(catalog))
        active = catalog
        return channel.read()
      }
    }
  }
}
