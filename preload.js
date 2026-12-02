// Bridge for the page: printing needs the desktop shell (exact page size, the printer dialog).
const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("skinCutter", {
  // job: { svg, widthMm, heightMm, image: { bytes: ArrayBuffer, ext } | null }
  printSheet: (job) => ipcRenderer.invoke("print-sheet", job),
  saveSheetPdf: (job) => ipcRenderer.invoke("pdf-sheet", job),
})
