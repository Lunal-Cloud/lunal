import { DESKTOP_PORT } from './desktop-access.js'

/*
 * A Windows sandbox's screen, streamed by Lunal instead of its provider's
 * viewer: as H.264 video, over the same way as the Linux desktop's (see
 * daemon/src/screen). The daemon's own program does it, started a second time
 * in the session someone is signed in to, as commands run outside it and have
 * no desktop. Until it can (ffmpeg still downloading, nobody signed in), the
 * provider's viewer is used. All of it runs in Git Bash.
 */

const FFMPEG_VERSION = '9.1'
const FFMPEG_BUILD = `ffmpeg-${FFMPEG_VERSION}-essentials_build`
/** Of ffmpeg.exe itself. */
const FFMPEG_SHA256 = 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07'

/** Where the header the screen lets in comes from: never in the script itself. */
export const AUTHORIZATION_VAR = 'LUNAL_SCREEN_AUTHORIZATION'

/** The daemon's argument for its screen (daemon/src/screen/main.ts): an older one's program doesn't contain it. */
const SCREEN_ARG = 'lunal-screen-1'

const FOLDER = `SCREEN="$HOME/.lunal/screen"; FFMPEG_READY="$SCREEN/ffmpeg-${FFMPEG_VERSION}.ready"`

/**
 * Gets ffmpeg (113 MB to download), once per sandbox. Unpacked as it arrives,
 * by Windows' own tar. Run through the daemon, once it's connected: what a
 * provider's own command leaves running ends with it.
 */
export const SCREEN_SETUP_TIMEOUT_MS = 10 * 60_000
export const SCREEN_SETUP = String.raw`
unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
${FOLDER}
[ -f "$FFMPEG_READY" ] && exit 0
mkdir -p "$SCREEN/new"
# One at a time: another start's, begun within the time one gets, is left to finish.
BEGUN="$(cat "$SCREEN/setup.begun" 2>/dev/null)"
[ $(($(date +%s) - BEGUN)) -lt ${SCREEN_SETUP_TIMEOUT_MS / 1000} ] && exit 0
date +%s > "$SCREEN/setup.begun"
for TRY in 1 2 3; do
  curl -fsSL --connect-timeout 15 "https://github.com/GyanD/codexffmpeg/releases/download/${FFMPEG_VERSION}/${FFMPEG_BUILD}.zip" |
    /c/Windows/System32/tar.exe -xf - -C "$(cygpath -w "$SCREEN/new")" --strip-components 2 "${FFMPEG_BUILD}/bin/ffmpeg.exe"
  if [ "$(sha256sum "$SCREEN/new/ffmpeg.exe" 2>/dev/null | cut -c1-64)" = ${FFMPEG_SHA256} ]; then
    mv -f "$SCREEN/new/ffmpeg.exe" "$SCREEN/ffmpeg.exe" && touch "$FFMPEG_READY"
    exit 0
  fi
  sleep $((TRY * 5))
done
echo 0 > "$SCREEN/setup.begun"
exit 1
`

/** What it's waiting for while ffmpeg downloads. */
export const SCREEN_DOWNLOADING = 'WAIT downloading'

/**
 * Starts the screen unless it's on, and prints READY; WAIT and why when it can't
 * be yet (SCREEN_DOWNLOADING: it will be, by itself). It's a copy of the daemon's program (`daemon`, its path) under its own
 * name, as the daemon's start script ends, and looks for, whatever runs under
 * the daemon's. A new daemon brings a new copy.
 */
export const startScreen = (daemon: string) => String.raw`
unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
AUTHORIZATION="$${AUTHORIZATION_VAR}"; unset ${AUTHORIZATION_VAR}
${FOLDER}
grep -qa ${SCREEN_ARG} "${daemon}" || { echo "WAIT the daemon is too old for it"; exit 0; }
[ -f "$FFMPEG_READY" ] || { echo "${SCREEN_DOWNLOADING}"; exit 0; }
up() { [ "$(printf 'Authorization: %s\n' "$AUTHORIZATION" | curl -s -o /dev/null -m 3 -w '%{http_code}' -H @- http://127.0.0.1:${DESKTOP_PORT}/)" = 200 ]; }
SAME=0; cmp -s "${daemon}" "$SCREEN/lunal-screen.exe" && SAME=1
[ $SAME = 1 ] && up && { echo READY; exit 0; }
taskkill //F //T //IM lunal-screen.exe >/dev/null 2>&1 && sleep 0.5
[ $SAME = 1 ] || cp -f "${daemon}" "$SCREEN/lunal-screen.exe" || { echo "WAIT its program is in use"; exit 0; }
printf '%s' "$AUTHORIZATION" > "$SCREEN/authorization"
# A task runs in the signed-in session. As an administrator, so it can also click in windows that run as one.
SCREEN_FOLDER="$(cygpath -w "$SCREEN")" powershell -NoProfile -Command '
$folder = $env:SCREEN_FOLDER; $q = [char]39
$run = "& $q$folder\lunal-screen.exe$q ${SCREEN_ARG} $q$folder$q ${DESKTOP_PORT} *> $q$folder\screen.log$q"
$action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command $run"
$user = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -Priority 4 -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -Force -TaskName LunalScreen -Action $action -Principal $user -Settings $settings
Start-ScheduledTask LunalScreen' >/dev/null 2>&1
for i in $(seq 32); do up && { echo READY; exit 0; }; sleep 0.25; done
# PowerShell writes it as UTF-16.
echo "WAIT it didn't start: $(tr -d '\000\r' < "$SCREEN/screen.log" 2>/dev/null | tail -c 500 | tr '\n' ' ')"
`

/** Turns it off, for every viewer. */
export const STOP_SCREEN = `unset MSYS2_ARG_CONV_EXCL MSYS_NO_PATHCONV
taskkill //F //T //IM lunal-screen.exe >/dev/null 2>&1
exit 0`
