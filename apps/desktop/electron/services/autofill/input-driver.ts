import { spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { requireTicket, type GateTicket } from './portal/safety/action-gate'

/**
 * OS-level mouse/keyboard automation (the pyautogui part of AutoFill Desk).
 *
 * Uses only built-in OS tooling so there are no native Node modules to rebuild for Electron:
 *  - macOS:   JXA (`osascript -l JavaScript`) posting CoreGraphics events. Needs Accessibility.
 *  - Windows: PowerShell + user32 SendInput (KEYEVENTF_UNICODE for full Unicode typing).
 *
 * The whole run executes inside one child process. Like `pyautogui.FAILSAFE = True`, the script
 * aborts as soon as the mouse is pushed into any corner of the primary screen; it checks before
 * every field and between every typed character.
 */

export interface FillStep {
  label: string
  /** Click target in OS input coordinates (macOS: global points, Windows: physical pixels) */
  x: number
  y: number
  /** Text to type after clicking; null means click only (checkbox / radio) */
  text: string | null
  /** When true, "\n" presses Return; otherwise newlines become spaces */
  multiline: boolean
}

export interface ScreenRect {
  x: number
  y: number
  width: number
  height: number
}

export interface DriverRunOptions {
  /** From the portal action gate (`gateScreenField` / `gateScreenInput`); without an issued one nothing is typed. */
  ticket: GateTicket
  steps: FillStep[]
  /** Primary screen rect in the same coordinate space as the steps (for the corner failsafe) */
  screen: ScreenRect
  signal: AbortSignal
  onStepStart?: (index: number) => void
  onStepDone?: (index: number) => void
  /** Pause before the first action so the user can bail out (pyautogui-style failsafe delay) */
  startDelayMs?: number
  /** Wait between clicking a field and typing into it */
  clickDelayMs?: number
  charDelayMs?: number
  betweenFieldsMs?: number
  /** Run the script without posting any input events (for diagnostics) */
  dryRun?: boolean
}

export type DriverOutcome = 'completed' | 'failsafe' | 'cancelled'

export interface ScrollOptions {
  /** Cursor point inside the scrollable webpage area (OS input coordinates) */
  x: number
  y: number
  /** Approximate vertical scroll distance in pixels/points (always positive) */
  deltaPx: number
  /** 'down' moves toward the bottom of the page; 'up' moves toward the top */
  direction?: 'down' | 'up'
  /** Primary screen rect in the same coordinate space (for the corner failsafe) */
  screen: ScreenRect
  signal: AbortSignal
  dryRun?: boolean
}

interface ScrollPlan {
  x: number
  y: number
  steps: number
  /** Signed per-step pixel delta (negative = down, positive = up) */
  stepPx: number
  stepDelayMs: number
  screen: ScreenRect
  cornerPx: number
  dryRun: boolean
}

interface ScriptPlan {
  steps: FillStep[]
  screen: ScreenRect
  startDelayMs: number
  clickDelayMs: number
  charDelayMs: number
  betweenFieldsMs: number
  cornerPx: number
  dryRun: boolean
}

const FAILSAFE_EXIT_CODE = 3

export function isInputAutomationSupported(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32'
}

export async function runFillSteps(options: DriverRunOptions): Promise<DriverOutcome> {
  requireTicket(options.ticket, 'screen-input')
  if (!isInputAutomationSupported()) {
    throw new Error(`Typing automation is not supported on ${process.platform}`)
  }

  const plan: ScriptPlan = {
    steps: options.steps.map((s) => ({ ...s, x: Math.round(s.x), y: Math.round(s.y) })),
    screen: options.screen,
    startDelayMs: options.startDelayMs ?? 750,
    clickDelayMs: options.clickDelayMs ?? 100,
    charDelayMs: options.charDelayMs ?? 8,
    betweenFieldsMs: options.betweenFieldsMs ?? 150,
    cornerPx: 3,
    dryRun: options.dryRun ?? false
  }

  if (options.signal.aborted) return 'cancelled'

  return process.platform === 'darwin'
    ? runProcess('osascript', ['-l', 'JavaScript'], buildMacScript(plan), options)
    : runWindows(plan, options)
}

export async function scrollPage(options: ScrollOptions): Promise<DriverOutcome> {
  if (!isInputAutomationSupported()) {
    throw new Error(`Scroll automation is not supported on ${process.platform}`)
  }
  if (options.signal.aborted) return 'cancelled'

  const dirSign = options.direction === 'up' ? 1 : -1
  const totalPx = Math.max(120, Math.round(options.deltaPx))
  // macOS uses exact 1:1 continuous pixel events (no mouse-wheel acceleration); Windows uses 120-unit notches
  const steps =
    process.platform === 'darwin'
      ? Math.max(6, Math.min(20, Math.round(totalPx / 55)))
      : Math.max(3, Math.min(14, Math.round(totalPx / 95)))
  const stepPx = Math.max(12, Math.round(totalPx / steps)) * dirSign

  const plan: ScrollPlan = {
    x: Math.round(options.x),
    y: Math.round(options.y),
    steps,
    stepPx,
    stepDelayMs: process.platform === 'darwin' ? 14 : 35,
    screen: options.screen,
    cornerPx: 3,
    dryRun: options.dryRun ?? false
  }

  return process.platform === 'darwin'
    ? runProcess('osascript', ['-l', 'JavaScript'], buildMacScrollScript(plan), { signal: options.signal })
    : runWindowsScroll(plan, options.signal)
}

export async function scrollPageDown(options: Omit<ScrollOptions, 'direction'>): Promise<DriverOutcome> {
  return scrollPage({ ...options, direction: 'down' })
}

export async function scrollPageUp(options: Omit<ScrollOptions, 'direction'>): Promise<DriverOutcome> {
  return scrollPage({ ...options, direction: 'up' })
}

async function runWindowsScroll(plan: ScrollPlan, signal: AbortSignal): Promise<DriverOutcome> {
  const scriptPath = join(tmpdir(), `autofill-scroll-${randomBytes(6).toString('hex')}.ps1`)
  await writeFile(scriptPath, `﻿${buildWindowsScrollScript(plan)}`, { encoding: 'utf8', mode: 0o600 })
  try {
    return await runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      null,
      { signal }
    )
  } finally {
    await unlink(scriptPath).catch(() => undefined)
  }
}

async function runWindows(plan: ScriptPlan, options: DriverRunOptions): Promise<DriverOutcome> {
  const scriptPath = join(tmpdir(), `autofill-desk-${randomBytes(6).toString('hex')}.ps1`)
  // UTF-8 BOM so Windows PowerShell 5.1 doesn't decode non-ASCII answers as ANSI
  await writeFile(scriptPath, `﻿${buildWindowsScript(plan)}`, { encoding: 'utf8', mode: 0o600 })
  try {
    return await runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      null,
      options
    )
  } finally {
    await unlink(scriptPath).catch(() => undefined)
  }
}

function runProcess(
  command: string,
  args: string[],
  stdinScript: string | null,
  {
    signal,
    onStepStart,
    onStepDone
  }: Pick<DriverRunOptions, 'signal' | 'onStepStart' | 'onStepDone'>
): Promise<DriverOutcome> {
  return new Promise<DriverOutcome>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })

    let sawFailsafe = false
    let sawComplete = false
    const errorLines: string[] = []

    const handleOutput = (chunk: Buffer, isStderr: boolean): void => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        if (!trimmed.startsWith('AF:')) {
          if (isStderr) errorLines.push(trimmed)
          continue
        }
        const [event, arg] = trimmed.slice(3).split(' ')
        const index = Number(arg)
        if (event === 'START' && Number.isInteger(index)) onStepStart?.(index)
        else if (event === 'DONE' && Number.isInteger(index)) onStepDone?.(index)
        else if (event === 'FAILSAFE') sawFailsafe = true
        else if (event === 'COMPLETE') sawComplete = true
      }
    }

    child.stdout.on('data', (chunk: Buffer) => handleOutput(chunk, false))
    child.stderr.on('data', (chunk: Buffer) => handleOutput(chunk, true))

    const onAbort = (): void => {
      child.kill()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort)
      reject(error)
    })

    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return resolve('cancelled')
      if (sawFailsafe || code === FAILSAFE_EXIT_CODE) return resolve('failsafe')
      if (code === 0 && sawComplete) return resolve('completed')
      const detail = errorLines.slice(-3).join(' ').replace(/\s+/g, ' ').slice(0, 300)
      reject(new Error(`Input automation failed (exit ${code ?? 'signal'})${detail ? `: ${detail}` : ''}`))
    })

    if (stdinScript !== null) {
      child.stdin.end(stdinScript, 'utf8')
    } else {
      child.stdin.end()
    }
  })
}

/** JSON is a valid JS literal; escape U+2028/9 for older JavaScriptCore parsers */
function toJsLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/[\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`)
}

function buildMacScript(plan: ScriptPlan): string {
  return `
ObjC.import('CoreGraphics')
ObjC.import('Foundation')
ObjC.import('stdlib')
// Rebind with void* so JXA can hand CoreGraphics a raw UTF-16 buffer (enables full Unicode typing)
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']])

var PLAN = ${toJsLiteral(plan)}
var kMouseMoved = 5, kLeftDown = 1, kLeftUp = 2, kHidTap = 0, kClickStateField = 1, kReturn = 36

function emit(msg) { console.log('AF:' + msg) }
function sleep(ms) { if (ms > 0) delay(ms / 1000) }

function checkFailsafe() {
  var c = $.CGEventGetLocation($.CGEventCreate(null))
  var s = PLAN.screen, t = PLAN.cornerPx
  var left = c.x <= s.x + t, right = c.x >= s.x + s.width - 1 - t
  var top = c.y <= s.y + t, bottom = c.y >= s.y + s.height - 1 - t
  if ((left || right) && (top || bottom)) { emit('FAILSAFE'); $.exit(${FAILSAFE_EXIT_CODE}) }
}

function post(ev) {
  $.CGEventSetFlags(ev, 0) // ignore any modifier keys still held from the hotkey
  if (!PLAN.dryRun) $.CGEventPost(kHidTap, ev)
}

function click(x, y) {
  var p = { x: x, y: y }
  post($.CGEventCreateMouseEvent(null, kMouseMoved, p, 0))
  sleep(40)
  var down = $.CGEventCreateMouseEvent(null, kLeftDown, p, 0)
  $.CGEventSetIntegerValueField(down, kClickStateField, 1)
  post(down)
  sleep(30)
  var up = $.CGEventCreateMouseEvent(null, kLeftUp, p, 0)
  $.CGEventSetIntegerValueField(up, kClickStateField, 1)
  post(up)
}

function pressKey(keyCode) {
  post($.CGEventCreateKeyboardEvent(null, keyCode, true))
  post($.CGEventCreateKeyboardEvent(null, keyCode, false))
}

function typeChar(ch) {
  var data = $(ch).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding)
  var down = $.CGEventCreateKeyboardEvent(null, 0, true)
  $.CGEventKeyboardSetUnicodeString(down, ch.length, data.bytes)
  post(down)
  var up = $.CGEventCreateKeyboardEvent(null, 0, false)
  $.CGEventKeyboardSetUnicodeString(up, ch.length, data.bytes)
  post(up)
}

function typeText(text, multiline) {
  var chars = Array.from(text)
  for (var i = 0; i < chars.length; i++) {
    checkFailsafe()
    var ch = chars[i]
    if (ch === '\\r') continue
    if (ch === '\\n') { if (multiline) pressKey(kReturn); else typeChar(' ') }
    else typeChar(ch)
    sleep(PLAN.charDelayMs)
  }
}

sleep(PLAN.startDelayMs)
for (var i = 0; i < PLAN.steps.length; i++) {
  var step = PLAN.steps[i]
  checkFailsafe()
  emit('START ' + i)
  click(step.x, step.y)
  sleep(PLAN.clickDelayMs)
  if (step.text !== null) typeText(step.text, step.multiline)
  emit('DONE ' + i)
  sleep(PLAN.betweenFieldsMs)
}
emit('COMPLETE')
`
}

function buildWindowsScript(plan: ScriptPlan): string {
  // JSON is single-line, so it can never contain the here-string terminator ('@ at line start)
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class AutoFillInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);

  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
  const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;

  public static bool DryRun = false;
  public static int SX, SY, SW, SH, Corner = 3;

  static void Send(INPUT[] inputs) { if (!DryRun) SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT Mouse(uint flags) { INPUT i = new INPUT(); i.type = INPUT_MOUSE; i.u.mi.dwFlags = flags; return i; }
  static INPUT Key(ushort vk, ushort scan, uint flags) { INPUT i = new INPUT(); i.type = INPUT_KEYBOARD; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }

  public static bool InCorner() {
    POINT p; GetCursorPos(out p);
    bool left = p.X <= SX + Corner, right = p.X >= SX + SW - 1 - Corner;
    bool top = p.Y <= SY + Corner, bottom = p.Y >= SY + SH - 1 - Corner;
    return (left || right) && (top || bottom);
  }

  // Don't type while Shift/Ctrl/Alt/Win from the hotkey are still physically held
  public static void WaitForModifiersReleased(int timeoutMs) {
    int[] keys = { 0x10, 0x11, 0x12, 0x5B, 0x5C };
    int waited = 0;
    while (waited < timeoutMs) {
      bool held = false;
      foreach (int k in keys) { if ((GetAsyncKeyState(k) & 0x8000) != 0) { held = true; break; } }
      if (!held) return;
      Thread.Sleep(50); waited += 50;
    }
  }

  public static void Click(int x, int y) {
    if (!DryRun) SetCursorPos(x, y);
    Thread.Sleep(40);
    Send(new INPUT[] { Mouse(MOUSEEVENTF_LEFTDOWN) });
    Thread.Sleep(30);
    Send(new INPUT[] { Mouse(MOUSEEVENTF_LEFTUP) });
  }

  // Returns false if the corner failsafe fired
  public static bool TypeText(string text, bool multiline, int charDelayMs) {
    for (int i = 0; i < text.Length; i++) {
      if (InCorner()) return false;
      char c = text[i];
      if (c == '\\r') continue;
      if (c == '\\n') {
        if (multiline) Send(new INPUT[] { Key(0x0D, 0, 0), Key(0x0D, 0, KEYEVENTF_KEYUP) });
        else Send(new INPUT[] { Key(0, (ushort)' ', KEYEVENTF_UNICODE), Key(0, (ushort)' ', KEYEVENTF_UNICODE | KEYEVENTF_KEYUP) });
      } else if (char.IsHighSurrogate(c) && i + 1 < text.Length) {
        char low = text[++i];
        Send(new INPUT[] {
          Key(0, c, KEYEVENTF_UNICODE), Key(0, low, KEYEVENTF_UNICODE),
          Key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP), Key(0, low, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
        });
      } else {
        Send(new INPUT[] { Key(0, c, KEYEVENTF_UNICODE), Key(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP) });
      }
      if (charDelayMs > 0) Thread.Sleep(charDelayMs);
    }
    return true;
  }
}
'@

function Emit([string]$message) { [Console]::Out.WriteLine('AF:' + $message); [Console]::Out.Flush() }

[void][AutoFillInput]::SetProcessDPIAware()
$plan = @'
${JSON.stringify(plan)}
'@ | ConvertFrom-Json

[AutoFillInput]::DryRun = [bool]$plan.dryRun
[AutoFillInput]::SX = [int]$plan.screen.x
[AutoFillInput]::SY = [int]$plan.screen.y
[AutoFillInput]::SW = [int]$plan.screen.width
[AutoFillInput]::SH = [int]$plan.screen.height
[AutoFillInput]::Corner = [int]$plan.cornerPx

Start-Sleep -Milliseconds ([int]$plan.startDelayMs)
[AutoFillInput]::WaitForModifiersReleased(5000)

$steps = @($plan.steps)
for ($i = 0; $i -lt $steps.Count; $i++) {
  $step = $steps[$i]
  if ([AutoFillInput]::InCorner()) { Emit 'FAILSAFE'; exit ${FAILSAFE_EXIT_CODE} }
  Emit "START $i"
  [AutoFillInput]::Click([int]$step.x, [int]$step.y)
  Start-Sleep -Milliseconds ([int]$plan.clickDelayMs)
  if ($null -ne $step.text) {
    if (-not [AutoFillInput]::TypeText([string]$step.text, [bool]$step.multiline, [int]$plan.charDelayMs)) {
      Emit 'FAILSAFE'; exit ${FAILSAFE_EXIT_CODE}
    }
  }
  Emit "DONE $i"
  Start-Sleep -Milliseconds ([int]$plan.betweenFieldsMs)
}
Emit 'COMPLETE'
exit 0
`
}

function buildMacScrollScript(plan: ScrollPlan): string {
  return `
ObjC.import('CoreGraphics')
ObjC.import('stdlib')

var PLAN = ${toJsLiteral(plan)}
var kMouseMoved = 5, kHidTap = 0, kScrollUnitPixel = 1
var kScrollIsContinuousField = 88, kScrollPointDeltaAxis1Field = 96

function emit(msg) { console.log('AF:' + msg) }
function sleep(ms) { if (ms > 0) delay(ms / 1000) }

function checkFailsafe() {
  var c = $.CGEventGetLocation($.CGEventCreate(null))
  var s = PLAN.screen, t = PLAN.cornerPx
  var left = c.x <= s.x + t, right = c.x >= s.x + s.width - 1 - t
  var top = c.y <= s.y + t, bottom = c.y >= s.y + s.height - 1 - t
  if ((left || right) && (top || bottom)) { emit('FAILSAFE'); $.exit(${FAILSAFE_EXIT_CODE}) }
}

function post(ev) {
  $.CGEventSetFlags(ev, 0)
  if (!PLAN.dryRun) $.CGEventPost(kHidTap, ev)
}

checkFailsafe()
post($.CGEventCreateMouseEvent(null, kMouseMoved, { x: PLAN.x, y: PLAN.y }, 0))
sleep(30)
for (var i = 0; i < PLAN.steps; i++) {
  checkFailsafe()
  var ev = $.CGEventCreateScrollWheelEvent2(null, kScrollUnitPixel, 1, PLAN.stepPx, 0, 0)
  if (ev) {
    // Mark as continuous trackpad-style pixel delta so macOS does NOT apply mouse-wheel acceleration
    $.CGEventSetIntegerValueField(ev, kScrollIsContinuousField, 1)
    $.CGEventSetIntegerValueField(ev, kScrollPointDeltaAxis1Field, PLAN.stepPx)
    post(ev)
  }
  sleep(PLAN.stepDelayMs)
}
emit('COMPLETE')
`
}

function buildWindowsScrollScript(plan: ScrollPlan): string {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class AutoFillScroll {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);

  const uint INPUT_MOUSE = 0, MOUSEEVENTF_WHEEL = 0x0800;
  public static bool DryRun = false;
  public static int SX, SY, SW, SH, Corner = 3;

  public static bool InCorner() {
    POINT p; GetCursorPos(out p);
    bool left = p.X <= SX + Corner, right = p.X >= SX + SW - 1 - Corner;
    bool top = p.Y <= SY + Corner, bottom = p.Y >= SY + SH - 1 - Corner;
    return (left || right) && (top || bottom);
  }

  public static void MoveTo(int x, int y) { if (!DryRun) SetCursorPos(x, y); }

  public static void Wheel(int delta) {
    if (DryRun) return;
    INPUT i = new INPUT();
    i.type = INPUT_MOUSE;
    i.u.mi.dwFlags = MOUSEEVENTF_WHEEL;
    i.u.mi.mouseData = unchecked((uint)delta);
    SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT)));
  }
}
'@

function Emit([string]$message) { [Console]::Out.WriteLine('AF:' + $message); [Console]::Out.Flush() }

[void][AutoFillScroll]::SetProcessDPIAware()
$plan = @'
${JSON.stringify(plan)}
'@ | ConvertFrom-Json

[AutoFillScroll]::DryRun = [bool]$plan.dryRun
[AutoFillScroll]::SX = [int]$plan.screen.x
[AutoFillScroll]::SY = [int]$plan.screen.y
[AutoFillScroll]::SW = [int]$plan.screen.width
[AutoFillScroll]::SH = [int]$plan.screen.height
[AutoFillScroll]::Corner = [int]$plan.cornerPx

if ([AutoFillScroll]::InCorner()) { Emit 'FAILSAFE'; exit ${FAILSAFE_EXIT_CODE} }
[AutoFillScroll]::MoveTo([int]$plan.x, [int]$plan.y)
Start-Sleep -Milliseconds 30
$wheelDelta = if ([int]$plan.stepPx -gt 0) { 120 } else { -120 }
for ($i = 0; $i -lt [int]$plan.steps; $i++) {
  if ([AutoFillScroll]::InCorner()) { Emit 'FAILSAFE'; exit ${FAILSAFE_EXIT_CODE} }
  [AutoFillScroll]::Wheel($wheelDelta)
  Start-Sleep -Milliseconds ([int]$plan.stepDelayMs)
}
Emit 'COMPLETE'
exit 0
`
}

/** Exposed for diagnostics/tests */
export const __scriptBuilders = {
  buildMacScript,
  buildWindowsScript,
  buildMacScrollScript,
  buildWindowsScrollScript
}
