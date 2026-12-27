import type { OrcaWorkerApi } from 'orca/worker'
import activate, { deactivate as stop } from './worker.ts'

// Only the Orca entry point starts the account-local listener. Isolated hosts
// and benchmarks mount the same worker without any background activity.
export default function main(api:OrcaWorkerApi) { return activate(api,true) }
export function deactivate() { stop() }
