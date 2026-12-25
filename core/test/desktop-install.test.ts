import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { DESKTOP_DIR, installCommand } from '../src/services/desktop-install.js'

/* The desktop's install, run in bash with stand-ins for apt and the system it's for. */

let box: string
beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), 'lunal-install-'))
  writeFileSync(join(box, 'os-release'), 'ID=debian\nVERSION_CODENAME=trixie\n')
  tool('sudo', 'shift; exec "$@"')
  tool('dpkg', 'echo amd64')
  tool('curl', 'exit 0')
  // util-linux's, which a Mac doesn't have: waits for the lock on a descriptor.
  tool('flock', `exec perl -e 'use Fcntl ":flock"; open(my $f, ">&=", $ARGV[0]) or die; flock($f, LOCK_EX) or die' "$3"`)
})
afterEach(() => rmSync(box, { recursive: true, force: true }))

const tool = (name: string, script: string) => {
  writeFileSync(join(box, name), `#!/bin/bash\n${script}\n`)
  chmodSync(join(box, name), 0o755)
}
const TOOLS = 'kasmvncpasswd xfce4-session xfce4-panel xfce4-terminal thunar mousepad dbus-launch xdotool chromium import xdpyinfo'
/** An apt that notes its calls, takes a moment, and puts the desktop there. */
const workingApt = `echo "$*" >> ${'$BOX'}/calls
case "$*" in *xfce4*) sleep 0.7; mkdir -p $BOX/Adwaita-dark
  for t in ${TOOLS}; do printf '#!/bin/bash\\n' > $BOX/$t; chmod +x $BOX/$t; done
  printf '#!/bin/bash\\necho KasmVNC\\n' > $BOX/Xvnc; chmod +x $BOX/Xvnc;; esac`

const install = () =>
  new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const script = installCommand()
      .replaceAll(DESKTOP_DIR, join(box, 'desktop'))
      .replaceAll('/etc/os-release', join(box, 'os-release'))
      .replaceAll('/usr/share/themes/Adwaita-dark', join(box, 'Adwaita-dark'))
      .replaceAll('sleep 2', 'sleep 0.05')
    const child = spawn('bash', ['-c', script], { env: { BOX: box, PATH: [box, '/usr/bin', '/bin'].join(delimiter) } })
    let stderr = ''
    child.stderr.on('data', (data) => (stderr += data))
    child.on('close', (code) => resolve({ code, stderr }))
  })
const calls = () => readFileSync(join(box, 'calls'), 'utf8').trim().split('\n')

test('a second start waits for the first’s install, and doesn’t do it again', async () => {
  tool('apt-get', workingApt)
  const both = await Promise.all([install(), install()])
  expect(both).toEqual([
    { code: 0, stderr: '' },
    { code: 0, stderr: '' },
  ])
  expect(calls().filter((call) => call.includes('xfce4'))).toHaveLength(1)
})

test('waits for the system’s own updates', async () => {
  tool(
    'apt-get',
    `case "$*" in *update*) echo x >> $BOX/updates; [ "$(wc -l < $BOX/updates)" -ge 3 ] || { echo "E: Could not get lock /var/lib/apt/lists/lock" >&2; exit 100; };; esac\n${workingApt}`,
  )
  expect(await install()).toEqual({ code: 0, stderr: '' })
  expect(calls().every((call) => call.includes('DPkg::Lock::Timeout'))).toBe(true)
})

test('says why when it fails, without trying again', async () => {
  tool('apt-get', 'echo x >> $BOX/calls; echo "E: no network" >&2; exit 100')
  const { code, stderr } = await install()
  expect(code).toBe(1)
  expect(stderr).toContain('Installing the desktop failed: E: no network')
  expect(calls()).toHaveLength(1)
  expect(existsSync(join(box, 'Xvnc'))).toBe(false)
})
