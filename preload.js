// Bridge for the page: printing needs the desktop shell (exact page size, the printer dialog).
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("skinCutter", {
  // job: { svg, widthMm, heightMm, image: { bytes: ArrayBuffer, ext } | null, deviceName, copies, showDialog }
  printSheet: (job) => ipcRenderer.invoke("print-sheet", job),
  printers: () => ipcRenderer.invoke("printers"),
  printerPreferences: (name) => ipcRenderer.invoke("printer-preferences", name),
  saveSheetPdf: (job) => ipcRenderer.invoke("pdf-sheet", job),
})
