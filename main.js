// Desktop shell: starts the local server on a free port and shows it in its own window.
const { app, BrowserWindow, shell, Menu, dialog, ipcMain } = require("electron")
const path = require("path")
const fs = require("fs")
const os = require("os")

// ---------- printing ----------
// The page builds an SVG of the whole sheet in millimetres. The photo is sent as its original file
// bytes (never re-encoded), saved next to a temporary HTML page and printed at 100 % on a page of
// exactly the sheet's size.
const IMAGE_EXT = /^(jpg|jpeg|png|webp|bmp|gif|tif|tiff)$/i
// a template's outline must not end up in a file: no PDF, no "print to file" printers
const VIRTUAL_PRINTER = /pdf|xps|onenote|fax|writer|document|image|file/i

let server = null

// A sheet with a template from the server: its outline comes into the page here, for this one
// print (the window only has "__SCHEME__" placeholders).
const withScheme = async (job) => {
  if (!job.scheme) return job
  const d = await server.printScheme(job.scheme)
  return { ...job, svg: String(job.svg).split("__SCHEME__").join(d) }
}

const preparePrintPage = (job) => {
  const w = Number(job.widthMm)
  const h = Number(job.heightMm)
  if (!(w > 10 && w < 1000 && h > 10 && h < 1000) || typeof job.svg !== "string") throw new Error("bad_print_job")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skin-cutter-print-"))
  let svg = job.svg
  if (job.image && job.image.bytes) {
    const ext = IMAGE_EXT.test(job.image.ext || "") ? job.image.ext.toLowerCase() : "png"
    const file = path.join(dir, `photo.${ext}`)
    fs.writeFileSync(file, Buffer.from(job.image.bytes))
    svg = svg.split("__PHOTO__").join(`photo.${ext}`)
  }
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${w}mm ${h}mm; margin: 0 }
html, body { margin: 0; padding: 0; background: #fff }
svg { display: block; width: ${w}mm; height: ${h}mm }
</style></head><body>${svg}</body></html>`
  const page = path.join(dir, "sheet.html")
  fs.writeFileSync(page, html)
  return { dir, page, w, h }
}

const withPrintWindow = async (job, fn) => {
  const { dir, page, w, h } = preparePrintPage(job)
  const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } })
  try {
    await pw.loadFile(page)
    // make sure the photo is decoded before printing
    await pw.webContents.executeJavaScript(
      "Promise.all([...document.images].map(i => i.decode ? i.decode().catch(() => {}) : null)).then(() => true)"
    )
    return await fn(pw, w, h)
  } finally {
    pw.destroy()
    fs.rm(dir, { recursive: true, force: true }, () => {})
  }
}

// standard sizes go to the driver by name so it uses its own A4 / A3 form; anything else is custom
const pageSizeFor = (w, h) => {
  const near = (a, b) => Math.abs(a - b) < 0.6
  if ((near(w, 148) && near(h, 210)) || (near(w, 210) && near(h, 148))) return { pageSize: "A5", landscape: w > h }
  if ((near(w, 210) && near(h, 297)) || (near(w, 297) && near(h, 210))) return { pageSize: "A4", landscape: w > h }
  if ((near(w, 297) && near(h, 420)) || (near(w, 420) && near(h, 297))) return { pageSize: "A3", landscape: w > h }
  return { pageSize: { width: Math.round(w * 1000), height: Math.round(h * 1000) }, landscape: false }
}

ipcMain.handle("printers", async (event) => {
  const list = await event.sender.getPrintersAsync()
  return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }))
})

// the printer driver's own "Printing Preferences" (media type, quality, paper source ...);
// Windows keeps what is chosen there as the printer's defaults, which our silent prints use
ipcMain.handle("printer-preferences", async (event, name) => {
  const list = await event.sender.getPrintersAsync()
  if (!list.some((p) => p.name === name)) return { ok: false, reason: "unknown_printer" }
  const { spawn } = require("child_process")
  spawn("rundll32.exe", ["printui.dll,PrintUIEntry", "/e", "/n", name], { detached: true, stdio: "ignore", windowsHide: false }).unref()
  return { ok: true }
})

ipcMain.handle("print-sheet", async (event, raw) => {
  if (raw && raw.scheme) {
    if (raw.showDialog || !raw.deviceName) return { ok: false, reason: "choose_printer" }
    if (VIRTUAL_PRINTER.test(raw.deviceName)) return { ok: false, reason: "virtual_printer" }
  }
  const job = await withScheme(raw)
  return withPrintWindow(
    job,
    (pw, w, h) =>
      new Promise((resolve) => {
        const size = pageSizeFor(w, h)
        const copies = Math.max(1, Math.min(50, Math.round(Number(job.copies) || 1)))
        pw.webContents.print(
          {
            silent: !job.showDialog && !!job.deviceName,
            deviceName: job.deviceName || undefined,
            copies,
            printBackground: true,
            color: true,
            margins: { marginType: "none" },
            pageSize: size.pageSize,
            landscape: size.landscape,
            scaleFactor: 100,
          },
          (ok, reason) => resolve({ ok, reason: reason || "" })
        )
      })
  )
})

ipcMain.handle("pdf-sheet", async (event, job) => {
  if (job && job.scheme) return { ok: false, reason: "template_pdf" }
  const owner = BrowserWindow.fromWebContents(event.sender)
  const { canceled, filePath } = await dialog.showSaveDialog(owner, {
    title: "PDF-ის შენახვა",
    defaultPath: path.join(app.getPath("documents"), "skin-sheet.pdf"),
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  })
  if (canceled || !filePath) return { ok: false, reason: "canceled" }
  return withPrintWindow(job, async (pw) => {
    const pdf = await pw.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } })
    fs.writeFileSync(filePath, pdf)
    return { ok: true, path: filePath }
  })
})

// Updates come from GitHub Releases (see "publish" in package.json). Only the installed app
// updates itself; running from the project folder (this laptop's shortcut) already uses the latest code.
const UPDATE_EVERY_MS = 4 * 60 * 60 * 1000

const setupUpdates = (getWindow) => {
  if (!app.isPackaged) return
  const { autoUpdater } = require("electron-updater")
  const logFile = path.join(app.getPath("userData"), "updates.log")
  const log = (msg) => fs.appendFile(logFile, `${new Date().toISOString()} ${msg}\n`, () => {})
  autoUpdater.logger = { info: log, warn: log, error: log, debug: () => {} }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  let asked = false
  autoUpdater.on("error", (e) => log(`error: ${e && e.message}`))
  autoUpdater.on("update-downloaded", async (info) => {
    if (asked) return
    asked = true
    const win = getWindow()
    const { response } = await dialog.showMessageBox(win, {
      type: "info",
      buttons: ["გადატვირთვა ახლა", "მოგვიანებით"],
      defaultId: 0,
      cancelId: 1,
      title: "Skin Cutter",
      message: `ახალი ვერსია ${info.version} ჩამოიტვირთა.`,
      detail: "გადატვირთვისას დაყენდება. პარამეტრები შენარჩუნდება. თუ ახლა არა — დაყენდება აპის დახურვისას.",
    })
    if (response === 0) autoUpdater.quitAndInstall()
  })

  const check = () => autoUpdater.checkForUpdates().catch((e) => log(`check failed: ${e && e.message}`))
  check()
  setInterval(check, UPDATE_EVERY_MS)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let win = null

  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(async () => {
    // settings live in %APPDATA% (Skin Cutter), so updates never touch them; the templates are on
    // the b2skin server (sign-in at start), never on this computer
    const dataDir = app.getPath("userData")
    process.env.SKIN_CUTTER_DATA = dataDir
    process.env.PORT = "0"
    server = require("./server.js")
    const port = await server.ready

    Menu.setApplicationMenu(null)
    win = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 900,
      minHeight: 600,
      title: "Skin Cutter",
      icon: path.join(__dirname, "build", "icon.png"),
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: path.join(__dirname, "preload.js"),
        // the installed app has no developer tools (they would show the cut jobs)
        devTools: !app.isPackaged,
      },
    })

    // F5 / Ctrl+R reloads, Ctrl+Shift+I opens dev tools (no menu bar; dev tools only when run from the project folder)
    win.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return
      if (input.key === "F5" || (input.control && input.key.toLowerCase() === "r")) {
        win.webContents.reloadIgnoringCache()
        event.preventDefault()
      } else if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === "i") {
        win.webContents.toggleDevTools()
        event.preventDefault()
      }
    })

    // external links open in the normal browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url)
      return { action: "deny" }
    })

    // the window stays on the app's own pages
    const home = `http://127.0.0.1:${port}/`
    win.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(home)) event.preventDefault()
    })
    // the key that lets the window (and only it) use the local server
    win.loadURL(`${home}#k=${server.appKey}`)
    setupUpdates(() => win)
  })

  app.on("window-all-closed", () => app.quit())
}
