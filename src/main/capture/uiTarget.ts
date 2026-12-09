// Persistent hidden PowerShell helper that answers "what element is at this
// physical screen point" via UI Automation. One child process is spawned when
// desktop capture starts and killed on stop; each query is one "x y" line on
// stdin and one "seq {json}" line on stdout. All coordinates here are PHYSICAL
// screen pixels — callers convert to/from Electron DIP themselves.
// Non-Windows: the module stays inert and targetRectAt always resolves null.
import { spawn, type ChildProcess } from 'node:child_process';

export interface PhysRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Element under the click: physical-px rect plus accessible name/type when known. */
export interface UiTarget extends PhysRect {
  /** UIA Name of the element (or its named control/ancestor) */
  name?: string;
  /** UIA ControlType without the "ControlType." prefix, e.g. "Button" */
  type?: string;
}

const MAX_NAME = 120;

// generous: the clicked app is often busy handling the press; the screenshot
// grab (~200-400ms at physical resolution) runs in parallel anyway
const TIMEOUT_MS = 900;
// PowerShell + the UIA assemblies take a few seconds to load; clicks made
// before the helper reports "ready" wait longer instead of losing their name
const STARTUP_TIMEOUT_MS = 6000;

// Reads "seq x y" lines, writes "seq {json}" (x/y/w/h in physical screen px,
// plus the element's accessible name and ControlType when known) or "seq {}".
// The name feeds the rule-based step title ("Click button \"Save\"").
// Text/Image hits inside a named control (a button's label) adopt the
// control's name+type; unnamed hits borrow the nearest named ancestor, but
// never a Window/Pane (that would just repeat the window title).
// Password fields never report a name.
const PS_SCRIPT = `
# WindowsBase provides System.Windows.Point (needed by FromPoint)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$auto = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$interactive = @('Button','Hyperlink','MenuItem','TabItem','CheckBox','RadioButton','ListItem','SplitButton','ComboBox','TreeItem','Edit')
function ShortType($ct) { if ($null -eq $ct) { return '' }; return ($ct.ProgrammaticName -replace '^ControlType\\.', '') }
# FromPoint stops at hosts it can't see into (XAML islands in Win11 Notepad,
# Explorer, Settings and the taskbar return a full-width Pane), so search the
# children that contain the point for the smallest element there. All
# containing branches are searched, not just the smallest one: the taskbar
# has an empty legacy pane lying over its real buttons. Real controls win
# over panes. XAML island hosts report their rect unscaled on scaled
# displays, so they are searched even when the point seems to miss them.
$islandHosts = @('Windows.UI.Input.InputSite.WindowClass', 'Windows.UI.Composition.DesktopWindowContentBridge')
$script:visited = 0
function Deepest($el, $pt, $depth) {
  if ($depth -ge 15) { return $null }
  $best = $null; $bestArea = [double]::MaxValue; $bestIsPane = $true
  $ch = $walker.GetFirstChild($el)
  while ($null -ne $ch -and $script:visited -lt 300) {
    $script:visited++
    $c = $ch.Current
    $r = $c.BoundingRectangle
    $inside = (-not $r.IsEmpty) -and $r.Contains($pt)
    if ($inside -or ($islandHosts -contains $c.ClassName)) {
      $cand = Deepest $ch $pt ($depth + 1)
      if ($null -eq $cand -and $inside) { $cand = $ch }
      if ($null -ne $cand) {
        $cr = $cand.Current.BoundingRectangle
        $area = $cr.Width * $cr.Height
        $isPane = IsContainer $cand
        if (($bestIsPane -and -not $isPane) -or (($isPane -eq $bestIsPane) -and ($area -lt $bestArea))) {
          $best = $cand; $bestArea = $area; $bestIsPane = $isPane
        }
      }
    }
    $ch = $walker.GetNextSibling($ch)
  }
  return $best
}
function Drill($el, $pt) {
  $script:visited = 0
  $found = Deepest $el $pt 0
  if ($null -ne $found) { return $found }
  return $el
}
# Fallback for lists UI Automation's managed client cannot see into (desktop
# icons, classic list views report as one big Pane): the older MSAA API still
# hit-tests their items. Returns "x y w h role name" or null.
$msaaOk = $true
try {
Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;
public static class KraeonMsaa {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x; public int y; }
  [DllImport("oleacc.dll")]
  static extern int AccessibleObjectFromPoint(POINT pt, [MarshalAs(UnmanagedType.Interface)] out IAccessible acc, [MarshalAs(UnmanagedType.Struct)] out object child);
  // A clicked desktop icon is selected by the time we ask, and a selected
  // icon reports a taller rect (its full label unfolds over the icon below),
  // so the outline covered two icons. Cut the rect back so it never reaches
  // into a neighbouring item and is no taller/wider than the unselected ones.
  static void Tighten(IAccessible acc, int self, int x, int y, ref int l, ref int t, ref int w, ref int h) {
    int r = l + w, b = t + h, maxW = 0, maxH = 0;
    int n = Math.Min(acc.accChildCount, 400);
    for (int i = 1; i <= n; i++) {
      if (i == self) continue;
      int sl, st, sw, sh;
      try { acc.accLocation(out sl, out st, out sw, out sh, i); } catch { continue; }
      if (sw <= 0 || sh <= 0) continue;
      if (sw > maxW) maxW = sw;
      if (sh > maxH) maxH = sh;
      bool overlaps = sl < r && sl + sw > l && st < b && st + sh > t;
      bool holdsClick = x >= sl && x < sl + sw && y >= st && y < st + sh;
      if (!overlaps || holdsClick) continue;
      if (st > y) b = Math.Min(b, st);
      else if (st + sh <= y) t = Math.Max(t, st + sh);
      else if (sl > x) r = Math.Min(r, sl);
      else if (sl + sw <= x) l = Math.Max(l, sl + sw);
    }
    if (maxH > 0 && b - t > maxH && y < t + maxH) b = t + maxH;
    if (maxW > 0 && r - l > maxW && x < l + maxW) r = l + maxW;
    w = r - l; h = b - t;
  }
  public static string At(int x, int y) {
    try {
      IAccessible acc; object child; POINT p; p.x = x; p.y = y;
      if (AccessibleObjectFromPoint(p, out acc, out child) != 0 || acc == null) return null;
      int l, t, w, h;
      acc.accLocation(out l, out t, out w, out h, child);
      if (child is int && (int)child > 0) Tighten(acc, (int)child, x, y, ref l, ref t, ref w, ref h);
      return l + " " + t + " " + w + " " + h + " " + acc.get_accRole(child) + " " + acc.get_accName(child);
    } catch { return null; }
  }
}
'@
} catch { $msaaOk = $false }
# MSAA role number -> the UIA ControlType names the app already understands.
# Only item-like roles: containers (window, pane, list) are not click targets.
$msaaRoles = @{ '34' = 'ListItem'; '43' = 'Button'; '12' = 'MenuItem'; '30' = 'Hyperlink'; '37' = 'TabItem'; '44' = 'CheckBox'; '45' = 'RadioButton'; '36' = 'TreeItem' }
function IsContainer($el) {
  if ($null -eq $el) { return $true }
  $t = ShortType $el.Current.ControlType
  return ($t -eq 'Pane') -or ($t -eq 'Window') -or ($t -eq 'List')
}
function MsaaTarget($x, $y) {
  if (-not $msaaOk) { return $null }
  $s = [KraeonMsaa]::At($x, $y)
  if ([string]::IsNullOrEmpty($s)) { return $null }
  $f = $s.Split(' ', 6)
  if ($f.Count -lt 5 -or -not $msaaRoles.ContainsKey($f[4])) { return $null }
  $o = @{ x = [int]$f[0]; y = [int]$f[1]; w = [int]$f[2]; h = [int]$f[3]; type = $msaaRoles[$f[4]] }
  if ($f.Count -gt 5 -and -not [string]::IsNullOrWhiteSpace($f[5])) { $o.name = $f[5] }
  return $o
}
# element names are not always ASCII; the default console code page mangles them
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
# Window caption buttons (minimize / maximize / close). Apps that draw their
# own title bar (VS Code-style and other Electron apps) do not expose these
# buttons to accessibility APIs; the page only has one placeholder box behind
# all three, so the outline covered the whole group. Windows itself always
# knows which button is under a point (WM_NCHITTEST, the same question it
# asks for snap layouts), so ask the window and measure how far that answer
# extends. Returns "x y w h code" or null.
$captionOk = $true
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class KraeonCaption {
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, uint flags, uint timeoutMs, out IntPtr result);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  const int MaxReach = 200; // px searched each way from the click
  static int Hit(IntPtr hwnd, int x, int y) {
    IntPtr res;
    IntPtr pos = (IntPtr)((y << 16) | (x & 0xFFFF));
    // 0x84 = WM_NCHITTEST, 2 = SMTO_ABORTIFHUNG: never wait on a frozen app
    if (SendMessageTimeout(hwnd, 0x84, IntPtr.Zero, pos, 2, 50, out res) == IntPtr.Zero) return 0;
    return (int)res.ToInt64();
  }
  public static string At(IntPtr child, int x, int y) {
    try {
      // coordinates here are physical pixels (-4 = per-monitor DPI aware v2)
      try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch { }
      IntPtr hwnd = GetAncestor(child, 2); // 2 = GA_ROOT: the top-level window
      if (hwnd == IntPtr.Zero) return null;
      int code = Hit(hwnd, x, y);
      if (code != 8 && code != 9 && code != 20) return null; // min, max, close
      int l = x, r = x, t = y, b = y;
      while (x - l < MaxReach && Hit(hwnd, l - 1, y) == code) l--;
      while (r - x < MaxReach && Hit(hwnd, r + 1, y) == code) r++;
      while (y - t < MaxReach && Hit(hwnd, x, t - 1) == code) t--;
      while (b - y < MaxReach && Hit(hwnd, x, b + 1) == code) b++;
      return l + " " + t + " " + (r - l + 1) + " " + (b - t + 1) + " " + code;
    } catch { return null; }
  }
}
'@
} catch { $captionOk = $false }
$captionNames = @{ '8' = 'Minimize'; '9' = 'Maximize'; '20' = 'Close' }
function CaptionTarget($el, $x, $y) {
  if (-not $captionOk) { return $null }
  # the window that owns the hit element (web content has no handle of its own)
  $h = 0; $cur = $el
  for ($i = 0; $i -lt 40 -and $null -ne $cur; $i++) {
    $h = $cur.Current.NativeWindowHandle
    if ($h -ne 0) { break }
    $cur = $walker.GetParent($cur)
  }
  if ($h -eq 0) { return $null }
  $s = [KraeonCaption]::At([IntPtr]$h, $x, $y)
  if ([string]::IsNullOrEmpty($s)) { return $null }
  $f = $s.Split(' ')
  return @{ x = [int]$f[0]; y = [int]$f[1]; w = [int]$f[2]; h = [int]$f[3]; type = 'Button'; name = $captionNames[$f[4]] }
}
# Same rule for UI Automation results: an outline must never reach into a
# neighbouring control. Trims rect $o (x/y/w/h) on the side of every sibling
# of $el that overlaps it without containing the click.
function TrimToSiblings($o, $el, $x, $y) {
  $parent = $walker.GetParent($el)
  if ($null -eq $parent) { return }
  $l = $o.x; $t = $o.y; $r = $o.x + $o.w; $b = $o.y + $o.h
  $sib = $walker.GetFirstChild($parent); $n = 0
  while ($null -ne $sib -and $n -lt 150) {
    $n++
    if (-not [System.Windows.Automation.Automation]::Compare($sib, $el)) {
      $s = $sib.Current.BoundingRectangle
      if (-not $s.IsEmpty -and $s.Width -gt 0 -and $s.Height -gt 0) {
        $overlaps = ($s.Left -lt $r) -and ($s.Right -gt $l) -and ($s.Top -lt $b) -and ($s.Bottom -gt $t)
        $holdsClick = ($x -ge $s.Left) -and ($x -lt $s.Right) -and ($y -ge $s.Top) -and ($y -lt $s.Bottom)
        if ($overlaps -and -not $holdsClick) {
          if ($s.Top -gt $y) { $b = [Math]::Min($b, [int]$s.Top) }
          elseif ($s.Bottom -le $y) { $t = [Math]::Max($t, [int]$s.Bottom) }
          elseif ($s.Left -gt $x) { $r = [Math]::Min($r, [int]$s.Left) }
          elseif ($s.Right -le $x) { $l = [Math]::Max($l, [int]$s.Right) }
        }
      }
    }
    $sib = $walker.GetNextSibling($sib)
  }
  $o.x = $l; $o.y = $t; $o.w = $r - $l; $o.h = $b - $t
}
$in = [Console]::In
$out = [Console]::Out
$out.WriteLine('ready')
$out.Flush()
while ($true) {
  $line = $in.ReadLine()
  if ($null -eq $line) { break }
  $p = $line -split ' '
  if ($p.Count -lt 3) { continue }
  $seq = $p[0]; $x = [int]$p[1]; $y = [int]$p[2]
  $res = '{}'
  try {
    $pt = New-Object System.Windows.Point($x, $y)
    $el = $auto::FromPoint($pt)
    if ($null -ne $el) { $el = Drill $el $pt }
    $m = $null
    # no real control found: it may be a caption button the app drew itself
    if (($null -ne $el) -and -not ($interactive -contains (ShortType $el.Current.ControlType))) { $m = CaptionTarget $el $x $y }
    if (($null -eq $m) -and (IsContainer $el)) { $m = MsaaTarget $x $y }
    if ($null -ne $m) {
      $res = ConvertTo-Json -InputObject $m -Compress
    } elseif ($null -ne $el) {
      $c = $el.Current
      $r = $c.BoundingRectangle
      if ($null -ne $r) {
        $o = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
        $type = ShortType $c.ControlType
        $rectEl = $el
        $name = ''
        if (-not $c.IsPassword) {
          $name = $c.Name
          $cur = $el
          for ($i = 0; $i -lt 3; $i++) {
            $hasName = -not [string]::IsNullOrWhiteSpace($name)
            if ($hasName -and ($interactive -contains $type)) { break }
            $cur = $walker.GetParent($cur)
            if ($null -eq $cur) { break }
            $pc = $cur.Current
            $ptype = ShortType $pc.ControlType
            if ($ptype -eq 'Window' -or $ptype -eq 'Pane') { break }
            if ($pc.IsPassword) { $name = ''; break }
            $pname = $pc.Name
            if (($interactive -contains $ptype) -and -not [string]::IsNullOrWhiteSpace($pname)) {
              # the label sits inside the control: outline the whole control
              $name = $pname; $type = $ptype
              $pr = $pc.BoundingRectangle
              if (-not $pr.IsEmpty) { $o.x = [int]$pr.X; $o.y = [int]$pr.Y; $o.w = [int]$pr.Width; $o.h = [int]$pr.Height; $rectEl = $cur }
              break
            }
            if (-not $hasName) { $name = $pname }
          }
        }
        try { TrimToSiblings $o $rectEl $x $y } catch { }
        if ($type) { $o.type = $type }
        if (-not [string]::IsNullOrWhiteSpace($name)) { $o.name = $name }
        $res = ConvertTo-Json -InputObject $o -Compress
      }
    }
  } catch { }
  $out.WriteLine($seq + ' ' + $res)
  $out.Flush()
}
`;

let proc: ChildProcess | null = null;
let buf = '';
let seq = 0;
let ready = false;
const pending = new Map<number, { resolve: (r: UiTarget | null) => void; timer: NodeJS.Timeout }>();

function onStdout(chunk: Buffer): void {
  buf += chunk.toString('utf8');
  let nl: number;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) handleLine(line);
  }
}

function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim().slice(0, max);
  return t || undefined;
}

/** Parse one helper output line ("seq {json}") into a physical-px rect + name/type. */
export function parseTargetResponse(line: string): UiTarget | null {
  const sp = line.indexOf(' ');
  if (sp === -1) return null;
  try {
    const j = JSON.parse(line.slice(sp + 1)) as Record<string, unknown>;
    if (typeof j.x !== 'number' || typeof j.y !== 'number' || typeof j.w !== 'number' || typeof j.h !== 'number') {
      return null;
    }
    const out: UiTarget = { x: j.x, y: j.y, w: j.w, h: j.h };
    const name = cleanText(j.name, MAX_NAME);
    const type = cleanText(j.type, 40);
    if (name) out.name = name;
    if (type) out.type = type;
    return out;
  } catch {
    return null;
  }
}

function handleLine(line: string): void {
  if (line === 'ready') {
    ready = true;
    return;
  }
  const sp = line.indexOf(' ');
  if (sp === -1) return;
  const id = Number(line.slice(0, sp));
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  p.resolve(parseTargetResponse(line));
}

function killProc(): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.resolve(null);
  }
  pending.clear();
  try {
    proc?.kill();
  } catch { /* already gone */ }
  proc = null;
  buf = '';
  ready = false;
}

/** Spawn the helper (idempotent). No-op off Windows. */
export function startUiTarget(): void {
  if (proc || process.platform !== 'win32') return;
  try {
    proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    proc.stdout?.on('data', onStdout);
    proc.on('exit', killProc);
    proc.on('error', killProc);
  } catch {
    proc = null;
  }
}

/** Kill the helper (idempotent). */
export function stopUiTarget(): void {
  killProc();
}

/**
 * Bounding rect of the UI element at a PHYSICAL screen point, or null on
 * timeout/failure/non-Windows. Never throws; never blocks longer than
 * TIMEOUT_MS so capture latency is unaffected.
 */
export function targetRectAt(x: number, y: number, timeoutMs?: number): Promise<UiTarget | null> {
  if (!proc || process.platform !== 'win32') return Promise.resolve(null);
  const wait = timeoutMs ?? (ready ? TIMEOUT_MS : STARTUP_TIMEOUT_MS);
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(null);
    }, wait);
    pending.set(id, { resolve, timer });
    try {
      proc!.stdin?.write(`${id} ${Math.round(x)} ${Math.round(y)}\n`);
    } catch {
      pending.delete(id);
      clearTimeout(timer);
      resolve(null);
    }
  });
}
