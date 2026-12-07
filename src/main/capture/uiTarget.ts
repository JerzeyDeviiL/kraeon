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
# Explorer, Settings return a full-width Pane), so drill down through the
# children that contain the point to reach the deepest element there.
function Drill($el, $pt) {
  for ($d = 0; $d -lt 15; $d++) {
    $found = $null; $best = [double]::MaxValue
    $ch = $walker.GetFirstChild($el); $n = 0
    while ($null -ne $ch -and $n -lt 300) {
      $r = $ch.Current.BoundingRectangle
      if (-not $r.IsEmpty -and $r.Contains($pt)) {
        $area = $r.Width * $r.Height
        if ($area -lt $best) { $found = $ch; $best = $area }
      }
      $ch = $walker.GetNextSibling($ch); $n++
    }
    if ($null -eq $found) { break }
    $el = $found
  }
  return $el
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
    if ($null -ne $el) {
      $c = $el.Current
      $r = $c.BoundingRectangle
      if ($null -ne $r) {
        $o = @{ x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
        $type = ShortType $c.ControlType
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
              $name = $pname; $type = $ptype; break
            }
            if (-not $hasName) { $name = $pname }
          }
        }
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
