// MIT © 2026 gaspardmoindrot. Excerpts from orca-worktree-load/src/model.ts
// a1f9ce5b675a4949a49dfa0996b69e19222dba7c. See third_party/Worktree-Load.LICENSE.
// Only pass the process name to classify(). Never obtain command lines.
export type Kind = 'agent' | 'mcp' | 'dev-server' | 'test' | 'build' | 'package-manager' | 'browser' | 'shell' | 'shared' | 'other'

export function parseSize(s: string): number {
  const m = /^([\d.]+)\s*([BKMGT]i?B?)?$/i.exec(s.trim())
  if (!m) return 0
  const unit = (m[2] ?? 'B')[0].toUpperCase() as 'B' | 'K' | 'M' | 'G' | 'T'
  return Math.round(Number(m[1]) * { B: 1, K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 }[unit])
}

export type Container = { id: string; name: string; project: string; workingDir: string; cpu: number; memory: number }

/** `docker ps --format '{{.ID}}\t{{.Label "…working_dir"}}\t{{.Label "…project"}}\t{{.Names}}'`. */
export function parseDockerPs(out: string): Omit<Container, 'cpu' | 'memory'>[] {
  return out
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const [id, workingDir, project, name] = line.split('\t')
      return { id, workingDir: workingDir ?? '', project: project ?? '', name: name || id }
    })
}

/** `docker stats --no-stream --format '{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}'`. */
export function parseDockerStats(out: string): Map<string, { cpu: number; memory: number }> {
  const stats = new Map<string, { cpu: number; memory: number }>()
  for (const line of out.split('\n')) {
    const [id, cpu, mem] = line.split('\t')
    if (id && mem) stats.set(id, { cpu: Number.parseFloat(cpu) || 0, memory: parseSize(mem.split('/')[0]) })
  }
  return stats
}

// ---------------------------------------------------------------------------------------------
// Classification

// Order matters: `claude mcp serve` is an agent, `node …/mcp-server-github` an MCP server.
const KINDS: [Kind, RegExp][] = [
  ['shared', /\.app\/Contents\/|(^|\/)(tmux|screen|ssh-agent|gpg-agent|watchman)(\s|$)|GradleDaemon|turbo(d|\s+daemon)|nx\/.*daemon/i],
  ['agent', /(^|\/)(claude|codex|gemini|opencode|amp|cursor-agent|aider)(\s|$)|@anthropic-ai\/claude-code|claude-code\/cli|@openai\/codex/i],
  ['mcp', /\bmcp\b|mcp-server|server-[a-z-]+\.js|\bmcp\.m?[jt]s\b/i],
  ['test', /\b(vitest|jest|playwright|mocha|pytest|cypress)\b|\bnode --test\b|\.test\.[jt]sx?\b/],
  ['dev-server', /\b(vite|next(-server)?|nest start|nodemon|webpack(-dev-server)?|astro dev|remix dev|nuxt|storybook|uvicorn|rails s|tsx watch)\b|\b(dev|serve|start:dev)\s*$/],
  ['build', /\b(tsc|turbo|esbuild|rollup|swc|nest build|webpack|biome|eslint|oxlint|prettier|cargo|go build|gradle|xcodebuild|swift-build)\b/],
  ['package-manager', /\b(npm|pnpm|yarn|bun|npx|pip|uv)\b/],
  ['browser', /chrom(e|ium)|headless|Google Chrome for Testing/i],
  ['shell', /(^|\/)-?(zsh|bash|fish|sh)(\s|$)/]
]

export function classify(command: string): Kind {
  return KINDS.find(([, re]) => re.test(command))?.[0] ?? 'other'
}
