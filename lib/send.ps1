# Talks to the IDskin B158 (SKYCUT "SKY32 Vi", USB printer class) through the Windows usbprint interface.
#   -Status          prints "found" or "missing"
#   -Path <file>     resets the cutter, then sends the file's bytes
#   -Reset           only the reset ("BAUD1;" x5, as the Daqin app's Reset button)
param([string]$Path, [switch]$Status, [switch]$Reset)
$ErrorActionPreference = "Stop"

$src = @'
using System;using System.IO;using System.Runtime.InteropServices;
public static class SkyCut{
 [DllImport("setupapi.dll",SetLastError=true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g,IntPtr e,IntPtr h,int f);
 [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr s);
 [StructLayout(LayoutKind.Sequential)] struct DID{public int cb;public Guid g;public int f;public IntPtr r;}
 [DllImport("setupapi.dll",SetLastError=true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr s,IntPtr d,ref Guid g,int i,ref DID di);
 [DllImport("setupapi.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr s,ref DID di,IntPtr buf,int sz,out int req,IntPtr dd);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string n,uint a,uint s,IntPtr sa,uint c,uint f,IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr h,byte[] b,int n,out int w,IntPtr o);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 public static string Find(){
  var g=new Guid("28d78fad-5a12-11d1-ae5b-0000f803a8c2");var s=SetupDiGetClassDevs(ref g,IntPtr.Zero,IntPtr.Zero,0x12);
  try{
   for(int i=0;;i++){
    var di=new DID();di.cb=Marshal.SizeOf(di);
    if(!SetupDiEnumDeviceInterfaces(s,IntPtr.Zero,ref g,i,ref di))return null;
    int req;SetupDiGetDeviceInterfaceDetail(s,ref di,IntPtr.Zero,0,out req,IntPtr.Zero);
    var b=Marshal.AllocHGlobal(req);Marshal.WriteInt32(b,IntPtr.Size==8?8:6);
    SetupDiGetDeviceInterfaceDetail(s,ref di,b,req,out req,IntPtr.Zero);
    var p=Marshal.PtrToStringUni(b+4);Marshal.FreeHGlobal(b);
    if(p.ToLower().Contains("vid_0483&pid_5750"))return p;
   }
  }finally{SetupDiDestroyDeviceInfoList(s);}
 }
 // The Daqin app's "Reset" button writes "BAUD1;" five times as separate packets.
 // It brings the B158 out of the state where it only beeps and ignores jobs.
 static void ResetOn(IntPtr h){
  var cmd=System.Text.Encoding.ASCII.GetBytes("BAUD1;");
  for(int i=0;i<5;i++){
   int w;if(!WriteFile(h,cmd,cmd.Length,out w,IntPtr.Zero))throw new Exception("write_failed:"+Marshal.GetLastWin32Error());
   System.Threading.Thread.Sleep(10);
  }
 }
 static IntPtr Open(){
  var p=Find();if(p==null)throw new Exception("cutter_not_found");
  var h=CreateFile(p,0x40000000,3,IntPtr.Zero,3,0,IntPtr.Zero);
  if(h==(IntPtr)(-1))throw new Exception("open_failed:"+Marshal.GetLastWin32Error());
  return h;
 }
 public static void Reset(){
  var h=Open();
  try{ResetOn(h);}finally{CloseHandle(h);}
 }
 public static int Send(byte[] data){
  var h=Open();
  try{
   // reset first, like pressing "Reset" in the Daqin app, so a beeping machine accepts the job
   ResetOn(h);
   System.Threading.Thread.Sleep(300);
   int sent=0;
   // same pacing as the manufacturer's software: 200-byte packets about every 20 ms;
   // one large write makes the B158 beep and drop the job
   while(sent<data.Length){
    int n=Math.Min(200,data.Length-sent);var chunk=new byte[n];Array.Copy(data,sent,chunk,0,n);
    int w;if(!WriteFile(h,chunk,n,out w,IntPtr.Zero))throw new Exception("write_failed:"+Marshal.GetLastWin32Error());
    sent+=w;
    if(sent<data.Length)System.Threading.Thread.Sleep(20);
   }
   return sent;
  }finally{CloseHandle(h);}
 }
}
'@
Add-Type $src

if ($Reset) {
  [SkyCut]::Reset()
  "reset"
  exit 0
}
if ($Status) {
  if ([SkyCut]::Find()) { "found" } else { "missing" }
  exit 0
}
if (-not $Path) { throw "Path is required" }
$bytes = [System.IO.File]::ReadAllBytes($Path)
"sent " + [SkyCut]::Send($bytes)
