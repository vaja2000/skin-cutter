// IDskin B158 (SKYCUT "SKY32 Vi", USB printer class) through the Windows usbprint interface.
// Protocol (observed from the Daqin app, 2026-12):
//   job:    IN U<x>,<y> D<x>,<y> ... U0,0 @;   (40 units per mm, 200-byte packets ~20 ms apart)
//   reset:  BAUD1; five times                  (the Daqin "Reset" button; needed or the machine only beeps)
//   jog:    BD:100,<dir>;  ... BD:100,0;       (dir 1 left, 2 right, 3 forward/towards you, 4 back; 0 stops)
using System;
using System.Runtime.InteropServices;

public static class SkyCut {
  [DllImport("setupapi.dll", SetLastError = true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr e, IntPtr h, int f);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr s);
  [StructLayout(LayoutKind.Sequential)] struct DID { public int cb; public Guid g; public int f; public IntPtr r; }
  [DllImport("setupapi.dll", SetLastError = true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr s, IntPtr d, ref Guid g, int i, ref DID di);
  [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr s, ref DID di, IntPtr buf, int sz, out int req, IntPtr dd);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr h, byte[] b, int n, out int w, IntPtr o);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  public static string Find() {
    var g = new Guid("28d78fad-5a12-11d1-ae5b-0000f803a8c2");
    var s = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, 0x12);
    try {
      for (int i = 0; ; i++) {
        var di = new DID(); di.cb = Marshal.SizeOf(di);
        if (!SetupDiEnumDeviceInterfaces(s, IntPtr.Zero, ref g, i, ref di)) return null;
        int req; SetupDiGetDeviceInterfaceDetail(s, ref di, IntPtr.Zero, 0, out req, IntPtr.Zero);
        var b = Marshal.AllocHGlobal(req); Marshal.WriteInt32(b, IntPtr.Size == 8 ? 8 : 6);
        SetupDiGetDeviceInterfaceDetail(s, ref di, b, req, out req, IntPtr.Zero);
        var p = Marshal.PtrToStringUni(b + 4); Marshal.FreeHGlobal(b);
        if (p.ToLower().Contains("vid_0483&pid_5750")) return p;
      }
    } finally { SetupDiDestroyDeviceInfoList(s); }
  }

  static IntPtr Open() {
    var p = Find(); if (p == null) throw new Exception("cutter_not_found");
    var h = CreateFile(p, 0x40000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == (IntPtr)(-1)) throw new Exception("open_failed:" + Marshal.GetLastWin32Error());
    return h;
  }

  static void Write(IntPtr h, byte[] b) {
    int w; if (!WriteFile(h, b, b.Length, out w, IntPtr.Zero)) throw new Exception("write_failed:" + Marshal.GetLastWin32Error());
  }
  static void Write(IntPtr h, string s) { Write(h, System.Text.Encoding.ASCII.GetBytes(s)); }

  static void ResetOn(IntPtr h) {
    for (int i = 0; i < 5; i++) { Write(h, "BAUD1;"); System.Threading.Thread.Sleep(10); }
  }

  public static void Reset() { var h = Open(); try { ResetOn(h); } finally { CloseHandle(h); } }

  // start moving; keeps going until JogStop
  public static void JogStart(int dir) {
    if (dir < 1 || dir > 4) throw new Exception("bad_direction");
    var h = Open(); try { Write(h, "BD:100," + dir + ";"); } finally { CloseHandle(h); }
  }
  public static void JogStop() { var h = Open(); try { Write(h, "BD:100,0;"); } finally { CloseHandle(h); } }

  public static void Jog(int dir, int ms) {
    JogStart(dir);
    try { System.Threading.Thread.Sleep(Math.Max(20, Math.Min(5000, ms))); } finally { JogStop(); }
  }

  public static int Send(byte[] data) {
    var h = Open();
    try {
      // reset first, like pressing "Reset" in the Daqin app, so a beeping machine accepts the job
      ResetOn(h);
      System.Threading.Thread.Sleep(300);
      int sent = 0;
      // same pacing as the manufacturer's software: 200-byte packets about every 20 ms;
      // one large write makes the B158 beep and drop the job
      while (sent < data.Length) {
        int n = Math.Min(200, data.Length - sent); var chunk = new byte[n]; Array.Copy(data, sent, chunk, 0, n);
        int w; if (!WriteFile(h, chunk, n, out w, IntPtr.Zero)) throw new Exception("write_failed:" + Marshal.GetLastWin32Error());
        sent += w;
        if (sent < data.Length) System.Threading.Thread.Sleep(20);
      }
      return sent;
    } finally { CloseHandle(h); }
  }
}
