# 截取 Windows 桌面程序窗口（真实界面）。
# 列出某进程的可见窗口：  wincap.ps1 -List -Process LiveAI.Assistant.Sender
# 按标题截图（默认最大化）：wincap.ps1 -Title "LiveAI 弹幕采集助手" -Out D:\raw\main.png
# 按句柄截图（子窗口/对话框）：wincap.ps1 -Handle 8456704 -Out D:\raw\room.png
# 不改变窗口大小：加 -NoResize
param(
  [long]$Handle = 0,
  [string]$Title,
  [string]$Out,
  [string]$Process,
  [switch]$List,
  [switch]$NoResize
)
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class ShotWin {
  public delegate bool CB(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool EnumWindows(CB cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static List<string> Windows(int pid) {
    var r = new List<string>();
    EnumWindows((h, l) => { int p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) { var s = new StringBuilder(256); GetWindowText(h, s, 256); r.Add(h.ToInt64() + " | " + s); }
      return true; }, IntPtr.Zero);
    return r;
  }
}
"@
# 按物理像素工作，屏幕缩放（如 150%）下截图也不会错位
[ShotWin]::SetProcessDPIAware() | Out-Null

if ($List) {
  $procs = Get-Process -Name $Process -ErrorAction Stop
  foreach ($p in $procs) { [ShotWin]::Windows($p.Id) | ForEach-Object { "进程 $($p.Id) 窗口 $_" } }
  return
}
if (-not $Out) { throw "请用 -Out 指定输出文件" }
if ($Handle) { $h = [IntPtr]$Handle }
else {
  $p = Get-Process | Where-Object { $_.MainWindowTitle -like "*$Title*" } | Select-Object -First 1
  if (-not $p) { throw "找不到窗口：$Title（子窗口请先用 -List 查句柄再用 -Handle）" }
  $h = $p.MainWindowHandle
}
[ShotWin]::ShowWindow($h, 9) | Out-Null           # 还原（若最小化）
if (-not $NoResize) { [ShotWin]::ShowWindow($h, 3) | Out-Null }   # 最大化
[ShotWin]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 800
$r = New-Object ShotWin+RECT
[ShotWin]::DwmGetWindowAttribute($h, 9, [ref]$r, 16) | Out-Null    # 不含阴影的可见边界
# 自动隐藏的任务栏在切换窗口时会短暂弹出：把鼠标移到窗口中央，再等它收回
[ShotWin]::SetCursorPos([int](($r.L + $r.R) / 2), [int](($r.T + $r.B) / 2)) | Out-Null
Start-Sleep -Milliseconds 1500
# 与屏幕工作区（不含任务栏）取交集，避免把任务栏截进去
Add-Type -AssemblyName System.Windows.Forms
$wa = [System.Windows.Forms.Screen]::FromHandle($h).WorkingArea
$r.L = [Math]::Max($r.L, $wa.Left); $r.T = [Math]::Max($r.T, $wa.Top)
$r.R = [Math]::Min($r.R, $wa.Right); $r.B = [Math]::Min($r.B, $wa.Bottom)
$bw = $r.R - $r.L; $bh = $r.B - $r.T
$bmp = New-Object System.Drawing.Bitmap $bw, $bh
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, (New-Object System.Drawing.Size $bw, $bh))
New-Item -ItemType Directory -Force -Path (Split-Path $Out) | Out-Null
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"已截取 -> $Out ($bw x $bh)"
