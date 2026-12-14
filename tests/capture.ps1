param([int]$TestId, [string]$Folder)
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class MoonCapture {
 private delegate bool WindowCallback(IntPtr h, IntPtr p);
 [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback fn, IntPtr p);
 [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
 public static IntPtr VisibleFrame(uint expected){
   IntPtr chosen=IntPtr.Zero;
   int area=0;
   EnumWindows((h,p)=>{
     uint owner;
     GetWindowThreadProcessId(h,out owner);
     if(owner==expected && IsWindowVisible(h) && !IsIconic(h)){
       RECT r;
       if(GetWindowRect(h,out r)){
          int size=(r.right-r.left)*(r.bottom-r.top);
          if(size>area){chosen=h;area=size;}
       }
     }
     return true;
   },IntPtr.Zero);
   return chosen;
 }
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
 [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
}
'@
[MoonCapture]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
$request=Join-Path $Folder 'shot'
while ($app=Get-Process -Id $TestId -ErrorAction SilentlyContinue) {
 if (Test-Path -LiteralPath $request) {
   $name=Get-Content -LiteralPath $request -Raw
   if($name -notmatch '^[a-zA-Z0-9]+$'){break}
   $handle=[MoonCapture]::VisibleFrame($TestId)
   if($handle -eq [IntPtr]::Zero) {Start-Sleep -Milliseconds 75; continue}
   [uint32]$windowOwner=0
   [MoonCapture]::GetWindowThreadProcessId($handle,[ref]$windowOwner) | Out-Null
   if($windowOwner -ne $TestId){break}
   $rect=New-Object MoonCapture+RECT
   [MoonCapture]::GetWindowRect($handle,[ref]$rect) | Out-Null
   $bmp=[Drawing.Bitmap]::new(($rect.right-$rect.left),($rect.bottom-$rect.top))
   $g=[Drawing.Graphics]::FromImage($bmp)
   $dc=$g.GetHdc()
   [MoonCapture]::PrintWindow($handle,$dc,2) | Out-Null
   $g.ReleaseHdc($dc)
   $g.Dispose()
   $bmp.Save((Join-Path $Folder "$name.png"),[Drawing.Imaging.ImageFormat]::Png)
   $bmp.Dispose()
   Remove-Item -LiteralPath $request
 }
 Start-Sleep -Milliseconds 70
}

