import type { RunDocker } from '../src/worker/docker.js'

interface Container {
  name: string
  labels: Record<string, string>
  status: string
  args: string[]
}

/** Docker as far as the worker uses it: containers and images in memory, and every command it was given. */
export class FakeDocker {
  containers = new Map<string, Container>()
  images = new Map<string, string>()
  calls: { args: string[]; env?: Record<string, string> }[] = []
  /** Set to make pulls fail, or commands wait. */
  pullFails = false
  down = false
  pulls = 0
  /** Which Docker this is: another one after a reinstall, or with another DOCKER_HOST. */
  engine = 'engine-1'
  before: (args: string[]) => Promise<void> = async () => {}
  exec: (args: string[]) => { code: number; stdout: string; stderr: string } = () => ({ code: 0, stdout: 'ok\n', stderr: '' })

  add(sandboxId: string, status = 'running', labels: Record<string, string> = {}) {
    const name = `lunal-${sandboxId}`
    const all = { 'lunal.worker': '1', 'lunal.machine': 'm1', 'lunal.sandbox': sandboxId, 'lunal.on-idle': 'stop', ...labels }
    this.containers.set(name, { name, labels: all, status, args: [] })
    return name
  }
  /** The commands of one kind, without the subcommand's name. */
  of(command: string) {
    return this.calls.filter(({ args }) => args[0] === command)
  }

  run: RunDocker = async (args, options = {}) => {
    this.calls.push({ args, env: options.env })
    await this.before(args)
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
    const fail = (stderr: string, code = 1) => ({ code, stdout: '', stderr })
    if (this.down) return fail('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?')
    const last = args.at(-1)!
    const container = this.containers.get(last)
    const missing = () => fail(`Error response from daemon: No such container: ${last}`)
    switch (args[0]) {
      case 'info':
        return ok(`${this.engine}\n`)
      case 'container': // inspect
        if (!container) return missing()
        return ok(`${container.status}\t${container.labels['lunal.machine']}\t${container.labels['lunal.on-idle']}\n`)
      case 'run': {
        const name = args[args.indexOf('--name') + 1]!
        const labels = Object.fromEntries(args.flatMap((arg, i) => (args[i - 1] === '--label' ? [arg.split('=') as [string, string]] : [])))
        this.containers.set(name, { name, labels, status: 'running', args })
        return ok('id\n')
      }
      case 'start':
      case 'unpause':
        if (!container) return missing()
        container.status = 'running'
        return ok()
      case 'stop':
        if (!container) return missing()
        container.status = 'exited'
        return ok()
      case 'rm':
        if (!this.containers.delete(last)) return missing()
        return ok()
      case 'ps': {
        const machine = args.find((arg) => arg.startsWith('label=lunal.machine='))?.split('=')[2]
        const rows = [...this.containers.values()].filter(
          (c) => c.labels['lunal.worker'] && (!machine || c.labels['lunal.machine'] === machine),
        )
        return ok(rows.map((c) => `${c.labels['lunal.sandbox']}\t${c.name}\t${c.status}\n`).join(''))
      }
      case 'pull':
        if (this.pullFails) return fail('no route to host')
        this.images.set(last, `sha256:${++this.pulls}`)
        return ok()
      case 'image':
        if (args[1] === 'rm') return ok()
        return this.images.has(last) ? ok(`${this.images.get(last)}\n`) : fail(`Error response from daemon: No such image: ${last}`)
      case 'exec':
        return this.exec(args)
    }
    throw new Error(`docker ${args.join(' ')}: not faked`)
  }
}
