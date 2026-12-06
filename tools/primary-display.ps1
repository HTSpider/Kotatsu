# Makes one screen the Windows main display (the others keep their places around it).
# Chromium times every frame for the main display, so video on a TV with a different refresh rate judders.
#   primary-display.ps1 list               -> one line per screen: name|x|y|width|height|hz|primary
#   primary-display.ps1 at <x> <y>         -> the screen whose top-left corner is x,y (real pixels) becomes main
#   primary-display.ps1 name <\\.\DISPLAYn> -> that screen becomes main
# Prints the screen that was main before, so it can be put back.
param([string]$mode = 'list', [string]$a = '', [string]$b = '')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class KotatsuDisplays {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DISPLAY_DEVICE { public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string dev, uint i, ref DISPLAY_DEVICE dd, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, IntPtr dm, IntPtr hwnd, uint flags, IntPtr param);

  public class Screen { public string Name; public DEVMODE Mode; public bool Primary; }

  public static List<Screen> All() {
    var list = new List<Screen>();
    for (uint i = 0; ; i++) {
      var dd = new DISPLAY_DEVICE(); dd.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
      if (!EnumDisplayDevices(null, i, ref dd, 0)) break;
      if ((dd.StateFlags & 1) == 0) continue; // not part of the desktop
      var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettings(dd.DeviceName, -1, ref dm)) continue;
      list.Add(new Screen { Name = dd.DeviceName, Mode = dm, Primary = (dd.StateFlags & 4) != 0 });
    }
    return list;
  }

  // Moves every screen so the chosen one sits at 0,0 and is main. Returns the screen that was main.
  public static string MakeMain(string name) {
    var screens = All();
    var target = screens.Find(s => s.Name == name);
    if (target == null) throw new Exception("No screen called " + name);
    var before = screens.Find(s => s.Primary);
    if (target.Primary) return before.Name;
    int dx = target.Mode.dmPositionX, dy = target.Mode.dmPositionY;
    const uint UPDATEREGISTRY = 1, NORESET = 0x10000000, SET_PRIMARY = 0x10;
    // The new main screen first, then the rest (Windows wants it in that order).
    screens.Sort((p, q) => (p == target ? 0 : 1) - (q == target ? 0 : 1));
    foreach (var s in screens) {
      var dm = s.Mode;
      dm.dmFields = 0x20; // DM_POSITION
      dm.dmPositionX -= dx; dm.dmPositionY -= dy;
      int r = ChangeDisplaySettingsEx(s.Name, ref dm, IntPtr.Zero, UPDATEREGISTRY | NORESET | (s == target ? SET_PRIMARY : 0), IntPtr.Zero);
      if (r != 0) throw new Exception("Windows refused the change for " + s.Name + " (" + r + ")");
    }
    int done = ChangeDisplaySettingsEx(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero);
    if (done != 0) throw new Exception("Windows refused to apply the change (" + done + ")");
    return before.Name;
  }
}
'@
$screens = [KotatsuDisplays]::All()
switch ($mode) {
  'list' { foreach ($s in $screens) { '{0}|{1}|{2}|{3}|{4}|{5}|{6}' -f $s.Name, $s.Mode.dmPositionX, $s.Mode.dmPositionY, $s.Mode.dmPelsWidth, $s.Mode.dmPelsHeight, $s.Mode.dmDisplayFrequency, $s.Primary } }
  'at' {
    $hit = $screens | Where-Object { $_.Mode.dmPositionX -eq [int]$a -and $_.Mode.dmPositionY -eq [int]$b } | Select-Object -First 1
    if (-not $hit) { throw "No screen at $a,$b" }
    [KotatsuDisplays]::MakeMain($hit.Name)
  }
  'name' { [KotatsuDisplays]::MakeMain($a) }
}
