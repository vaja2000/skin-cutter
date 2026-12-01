# Sends raw bytes (e.g. HPGL) to the IDskin B158 / SKYCUT cutter over its USB printer-class interface.
# Usage: powershell -ExecutionPolicy Bypass -File send-raw.ps1 -Data "IN;PU0,0;"
param([Parameter(Mandatory = $true)][string]$Data)

$src = @'
using System;using System.Runtime.InteropServices;using System.Text;
public static class SkyCut{
 [DllImport("setupapi.dll",SetLastError=true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g,IntPtr e,IntPtr h,int f);
 [StructLayout(LayoutKind.Sequential)] struct DID{public int cb;public Guid g;public int f;public IntPtr r;}
 [DllImport("setupapi.dll",SetLastError=true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr s,IntPtr d,ref Guid g,int i,ref DID di);
 [DllImport("setupapi.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr s,ref DID di,IntPtr buf,int sz,out int req,IntPtr dd);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string n,uint a,uint s,IntPtr sa,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr h,byte[] b,int n,out int w,IntPtr o);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 public static string Find(){var g=new Guid("28d78fad-5a12-11d1-ae5b-0000f803a8c2");var s=SetupDiGetClassDevs(ref g,IntPtr.Zero,IntPtr.Zero,0x12);
  for(int i=0;;i++){var di=new DID();di.cb=Marshal.SizeOf(di);if(!SetupDiEnumDeviceInterfaces(s,IntPtr.Zero,ref g,i,ref di))return null;int req;SetupDiGetDeviceInterfaceDetail(s,ref di,IntPtr.Zero,0,out req,IntPtr.Zero);var b=Marshal.AllocHGlobal(req);Marshal.WriteInt32(b,IntPtr.Size==8?8:6);SetupDiGetDeviceInterfaceDetail(s,ref di,b,req,out req,IntPtr.Zero);var p=Marshal.PtrToStringUni(b+4);Marshal.FreeHGlobal(b);if(p.ToLower().Contains("vid_0483&pid_5750"))return p;}}
 public static int Send(string data){var p=Find();if(p==null)throw new Exception("Cutter not found");var h=CreateFile(p,0x40000000,3,IntPtr.Zero,3,0,IntPtr.Zero);if(h==(IntPtr)(-1))throw new Exception("Open failed: "+Marshal.GetLastWin32Error());
  try{var b=Encoding.ASCII.GetBytes(data);int w;if(!WriteFile(h,b,b.Length,out w,IntPtr.Zero))throw new Exception("Write failed: "+Marshal.GetLastWin32Error());return w;}finally{CloseHandle(h);}}
}
'@
Add-Type $src
$written = [SkyCut]::Send($Data)
"Sent $written bytes"
