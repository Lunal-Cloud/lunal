import { BRIDGE_ARG, runBridge } from './bridge.ts'
import { runScreen, SCREEN_ARG } from './screen/main.ts'

/*
 * One program, three jobs: the daemon; started by an agent as
 * `lunal-daemon mcp`, the bridge to the tools the daemon runs for it; or on
 * Windows, the desktop's stream (screen/main.ts). The daemon loads only when
 * it's the one.
 */
if (process.argv[2] === BRIDGE_ARG) runBridge()
else if (process.argv[2] === SCREEN_ARG) await runScreen()
else await import('./daemon.ts')
