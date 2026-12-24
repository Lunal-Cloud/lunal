/*
 * A Windows sandbox's screen is streamed from far away and has no graphics
 * card, so what it draws is what makes it lag: closing the Start menu over
 * Windows' wallpaper alone sent hundreds of KB. A plain background without
 * animations, shadows, see-through menus or windows drawn as they're dragged
 * sends about 30 times less.
 *
 * Part of the daemon's start script (Git Bash), once per sandbox: what the
 * user changes after that stays. The settings only take on the desktop's own
 * session, which commands don't run in, so a scheduled task runs them there;
 * it needs someone signed in, and is tried again at the next start otherwise.
 * In the background, while Node installs.
 */
export const LIGHT_DESKTOP = String.raw`
light_desktop() {
  LIGHT="$HOME/.lunal/light-desktop"
  [ -f "$LIGHT.done" ] && return
  mkdir -p "$HOME/.lunal"
  cat > "$LIGHT.ps1" <<'PS'
Add-Type @'
using System; using System.Runtime.InteropServices;
public struct Animation { public uint size; public int on; }
public static class User32 {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SystemParametersInfo(uint action, uint param, string value, uint save);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, IntPtr value, uint save);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, ref Animation value, uint save);
  [DllImport("user32.dll")] public static extern bool SetSysColors(int count, int[] elements, int[] colors);
}
'@
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' EnableTransparency 0 -Type DWord
Set-ItemProperty 'HKCU:\Control Panel\Colors' Background '24 26 33'
$plain = [User32]::SystemParametersInfo(0x14, 0, '', 3)                     # no wallpaper
$null = [User32]::SetSysColors(1, @(1), @(0x211A18))                       # the background's color now
$null = [User32]::SystemParametersInfo(0x25, 0, [IntPtr]::Zero, 3)         # windows dragged as outlines
$null = [User32]::SystemParametersInfo(0x1043, 0, [IntPtr]::Zero, 3)       # no animations in windows
$null = [User32]::SystemParametersInfo(0x103F, 0, [IntPtr]::Zero, 3)       # no menu fades or shadows
$animation = New-Object Animation; $animation.size = 8; $animation.on = 0
$null = [User32]::SystemParametersInfo(0x49, 8, [ref]$animation, 3)        # none on minimizing
if ($plain) { New-Item -Force ($PSCommandPath -replace 'ps1$', 'done') | Out-Null }
PS
  powershell -NoProfile -Command "
\$action = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"$(cygpath -w "$LIGHT.ps1")\"'
\$user = New-ScheduledTaskPrincipal -UserId \$env:USERNAME -LogonType Interactive
Register-ScheduledTask -Force -TaskName LunalLightDesktop -Action \$action -Principal \$user
Start-ScheduledTask LunalLightDesktop"
  for i in $(seq 30); do [ -f "$LIGHT.done" ] && break; sleep 0.5; done
  powershell -NoProfile -Command "Unregister-ScheduledTask LunalLightDesktop -Confirm:\$false"
}
`
