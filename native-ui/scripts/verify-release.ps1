# Automated Windows Release Resource, Thermal & Shutdown Verification Gate for udac_studio.exe
param(
  [string]$ExePath = "native-ui\build\release\Release\udac_studio.exe",
  [double]$MaxExeMb = 10.0,
  [double]$MaxRamMb = 95.0,
  [double]$MaxPrivateMb = 75.0,
  [double]$MaxIdleCpuCorePct = 8.0,
  [double]$MaxMinimizedCpuCorePct = 8.0,
  [int]$MaxCloseMs = 1500
)

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class NativeStudioWin {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  public static IntPtr FindWindow(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) {
        var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
        if (sb.ToString().Contains("UDAC")) { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Minimize(IntPtr h) { return ShowWindow(h, 6 /*SW_MINIMIZE*/); }
  public static bool Close(IntPtr h)    { return PostMessage(h, 0x0010 /*WM_CLOSE*/, IntPtr.Zero, IntPtr.Zero); }
}
"@

$fullExe = (Resolve-Path $ExePath).Path
$exeMb = [math]::Round((Get-Item $fullExe).Length / 1MB, 2)
Write-Host ("Binary: {0} ({1} MB)" -f $fullExe, $exeMb)
if ($exeMb -gt $MaxExeMb) { throw "Binary size $exeMb MB exceeds limit $MaxExeMb MB" }

$vi = (Get-Item $fullExe).VersionInfo
Write-Host ("Metadata: ProductName='{0}' FileVersion='{1}'" -f $vi.ProductName, $vi.FileVersion)

$tmpData = Join-Path $env:TEMP ("udac-studio-gate-" + [guid]::NewGuid().ToString("N").Substring(0,8))
New-Item -ItemType Directory -Path $tmpData -Force | Out-Null

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $fullExe
$psi.WorkingDirectory = Split-Path $fullExe -Parent
$psi.UseShellExecute = $false
$psi.EnvironmentVariables["UDAC_USER_DATA_DIR"] = $tmpData

$proc = [System.Diagnostics.Process]::Start($psi)
Write-Host ("Started udac_studio.exe PID={0}" -f $proc.Id)

try {
  # Wait up to 10s for visible UDAC window
  $hwnd = [IntPtr]::Zero
  $deadline = (Get-Date).AddSeconds(10)
  while ($hwnd -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline) {
    if ($proc.HasExited) { throw "udac_studio.exe exited prematurely with code $($proc.ExitCode)" }
    $hwnd = [NativeStudioWin]::FindWindow([uint32]$proc.Id)
    if ($hwnd -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 200 }
  }
  if ($hwnd -eq [IntPtr]::Zero) { throw "Visible UDAC Studio window did not appear" }

  # Let startup + Windows cold-start settle into DeepIdle0Hz
  Start-Sleep -Seconds 7

  # Verify process tree == 1 (no sidecars, no conhost!)
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
  $children = @($all | Where-Object { [int]$_.ParentProcessId -eq $proc.Id })
  $procCount = 1 + $children.Count
  Write-Host ("Process tree count: {0}" -f $procCount)
  if ($procCount -ne 1) {
    $children | ForEach-Object { Write-Host ("  UNEXPECTED CHILD: PID={0} {1}" -f $_.ProcessId, $_.Name) }
    throw "Expected single OS process (1), found $procCount"
  }

  # Sample visible-idle RAM & CPU over 5 seconds
  $gp0 = Get-Process -Id $proc.Id
  $cpu0 = $gp0.CPU
  Start-Sleep -Seconds 5
  $gp1 = Get-Process -Id $proc.Id
  $idleCpuPct = [math]::Round((($gp1.CPU - $cpu0) / 5.0) * 100.0, 2)
  $wsMb = [math]::Round($gp1.WorkingSet64 / 1MB, 2)
  $pmMb = [math]::Round($gp1.PrivateMemorySize64 / 1MB, 2)
  $nCores = [Environment]::ProcessorCount
  $idleMachPct = [math]::Round($idleCpuPct / $nCores, 2)
  Write-Host ("Visible Idle (5s avg): WorkingSet={0} MB | Private={1} MB | CPU={2}% of 1 core ({3}% of {4}-core CPU)" -f $wsMb, $pmMb, $idleCpuPct, $idleMachPct, $nCores)

  # Minimize window and sample 5s CPU
  [void][NativeStudioWin]::Minimize($hwnd)
  Start-Sleep -Seconds 1
  $gp2 = Get-Process -Id $proc.Id
  $cpu2 = $gp2.CPU
  Start-Sleep -Seconds 5
  $gp3 = Get-Process -Id $proc.Id
  $minCpuPct = [math]::Round((($gp3.CPU - $cpu2) / 5.0) * 100.0, 2)
  $minMachPct = [math]::Round($minCpuPct / $nCores, 2)
  Write-Host ("Minimized    (5s avg): CPU={0}% of 1 core ({1}% of {2}-core CPU)" -f $minCpuPct, $minMachPct, $nCores)

  # Graceful WM_CLOSE
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  [void][NativeStudioWin]::Close($hwnd)
  $exited = $proc.WaitForExit(5000)
  $sw.Stop()
  Write-Host ("Graceful WM_CLOSE: Exited={0} ExitCode={1} ElapsedMs={2}" -f $exited, $(if ($exited) { $proc.ExitCode } else { "TIMEOUT" }), $sw.ElapsedMilliseconds)
  if (-not $exited -or $proc.ExitCode -ne 0) { throw "Did not exit cleanly with code 0" }

  # Verify SQLite DB and state.json persisted cleanly
  $dbFile = Join-Path $tmpData "db\udac.db"
  $stFile = Join-Path $tmpData "engine\state.json"
  if (-not (Test-Path $dbFile)) { throw "Missing persisted SQLite DB: $dbFile" }
  if (-not (Test-Path $stFile)) { throw "Missing persisted state.json: $stFile" }
  Write-Host ("Persisted files OK: udac.db ({0} B), state.json ({1} B)" -f (Get-Item $dbFile).Length, (Get-Item $stFile).Length)

  # Enforce hard performance gates
  if ($wsMb -gt $MaxRamMb) { throw "WorkingSet RAM $wsMb MB exceeds gate $MaxRamMb MB" }
  if ($pmMb -gt $MaxPrivateMb) { throw "PrivateBytes RAM $pmMb MB exceeds gate $MaxPrivateMb MB" }
  if ($idleCpuPct -gt $MaxIdleCpuCorePct) { throw "Visible Idle CPU $idleCpuPct% exceeds gate $MaxIdleCpuCorePct%" }
  if ($minCpuPct -gt $MaxMinimizedCpuCorePct) { throw "Minimized CPU $minCpuPct% exceeds gate $MaxMinimizedCpuCorePct%" }
  if ($sw.ElapsedMilliseconds -gt $MaxCloseMs) { throw "Graceful close $($sw.ElapsedMilliseconds) ms exceeds gate $MaxCloseMs ms" }

  # Also verify zero-heat frame budget over 5s via --smoke-test (must render <= 30 frames total vs 300 at 60fps)
  $psiS = New-Object System.Diagnostics.ProcessStartInfo
  $psiS.FileName = $fullExe
  $psiS.Arguments = "--smoke-test --auto-close-ms=5000"
  $psiS.WorkingDirectory = Split-Path $fullExe -Parent
  $psiS.UseShellExecute = $false
  $psiS.RedirectStandardOutput = $true
  $psiS.RedirectStandardError = $true
  $psiS.EnvironmentVariables["UDAC_USER_DATA_DIR"] = $tmpData
  $ps = [System.Diagnostics.Process]::Start($psiS)
  $so = $ps.StandardOutput.ReadToEnd().Trim()
  $se = $ps.StandardError.ReadToEnd().Trim()
  $ps.WaitForExit()
  Write-Host ("Smoke 5s: {0}" -f $so)
  if ($ps.ExitCode -ne 0 -or $se.Length -gt 0) { throw "Smoke test failed: exit=$($ps.ExitCode) err=$se" }
  if ($so -match 'frames=(\d+)') {
    $frames = [int]$Matches[1]
    if ($frames -gt 30) { throw "Zero-heat frame budget exceeded: $frames frames in 5s (limit 30)" }
  } else {
    throw "Smoke output missing frame count: $so"
  }

  Write-Host "ALL NATIVE RELEASE RESOURCE & THERMAL GATES PASSED!"
} finally {
  if (-not $proc.HasExited) { try { $proc.Kill() } catch {} }
  Start-Sleep -Milliseconds 300
  Remove-Item $tmpData -Recurse -Force -ErrorAction SilentlyContinue
}
