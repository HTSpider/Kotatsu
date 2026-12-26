# Twice a second (server/fullscreen.js): 1 while a window fills a whole screen (a game or a video), 2 when it's only
# Kotatsu's own (-Own: its process), else 0.
param([uint32]$Own = 0)
$ErrorActionPreference = 'Stop' # Kotatsu gone: writing fails, and this ends too
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class Screens {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] public struct M { public int cb; public R mon, work; public uint f; }
  public delegate bool E(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(E e, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref M i);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  static bool Fills(IntPtr h) {
    if (!IsWindowVisible(h) || IsIconic(h)) return false;
    var s = new StringBuilder(64); GetClassName(h, s, 64); var n = s.ToString();
    if (n == "WorkerW" || n == "Progman" || n == "Shell_TrayWnd" || n.StartsWith("Windows.UI.Core")) return false; // the desktop itself
    int hidden; DwmGetWindowAttribute(h, 14, out hidden, 4); if (hidden != 0) return false;
    if ((GetWindowLong(h, -20) & 0xA0) != 0) return false; // tool windows, and overlays that clicks go through
    if ((GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) return false; // has a title bar: maximised, not full screen
    R r; GetWindowRect(h, out r); M m = new M(); m.cb = Marshal.SizeOf(typeof(M)); GetMonitorInfo(MonitorFromWindow(h, 2), ref m);
    return r.l <= m.mon.l && r.t <= m.mon.t && r.r >= m.mon.r && r.b >= m.mon.b;
  }
  public static int Full(uint own) {
    int found = 0;
    EnumWindows((h, l) => { if (!Fills(h)) return true; uint p; GetWindowThreadProcessId(h, out p); found = p == own ? 2 : 1; return found == 2; }, IntPtr.Zero);
    return found;
  }
}
'@
[void][Screens]::SetProcessDPIAware()
while ($true) {
  [Console]::Out.WriteLine([Screens]::Full($Own)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds 500
}
