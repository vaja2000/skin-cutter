// Desktop shell: starts the local server on a free port and shows it in its own window.
const { app, BrowserWindow, shell, Menu, dialog } = require("electron")
const path = require("path")
const fs = require("fs")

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
      detail: "გადატვირთვისას დაყენდება. თარგები და პარამეტრები შენარჩუნდება. თუ ახლა არა — დაყენდება აპის დახურვისას.",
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
    // templates and settings live in %APPDATA%\Skin Cutter, so updates never touch them
    const dataDir = app.getPath("userData")
    fs.mkdirSync(path.join(dataDir, "templates"), { recursive: true })

    // first run on this laptop: bring over what the browser version saved next to the code
    const oldData = path.join(__dirname, "data")
    if (!app.isPackaged && fs.existsSync(oldData)) {
      const oldSettings = path.join(oldData, "settings.json")
      const newSettings = path.join(dataDir, "settings.json")
      if (fs.existsSync(oldSettings) && !fs.existsSync(newSettings)) fs.copyFileSync(oldSettings, newSettings)
      const oldTemplates = path.join(oldData, "templates")
      if (fs.existsSync(oldTemplates)) {
        for (const f of fs.readdirSync(oldTemplates)) {
          const to = path.join(dataDir, "templates", f)
          if (!fs.existsSync(to)) fs.copyFileSync(path.join(oldTemplates, f), to)
        }
      }
    }

    process.env.SKIN_CUTTER_DATA = dataDir
    process.env.PORT = "0"
    const port = await require("./server.js")

    Menu.setApplicationMenu(null)
    win = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 900,
      minHeight: 600,
      title: "Skin Cutter",
      icon: path.join(__dirname, "build", "icon.png"),
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    })

    // F5 / Ctrl+R reloads, Ctrl+Shift+I opens dev tools (no menu bar)
    win.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return
      if (input.key === "F5" || (input.control && input.key.toLowerCase() === "r")) {
        win.webContents.reloadIgnoringCache()
        event.preventDefault()
      } else if (input.control && input.shift && input.key.toLowerCase() === "i") {
        win.webContents.toggleDevTools()
        event.preventDefault()
      }
    })

    // external links open in the normal browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url)
      return { action: "deny" }
    })

    win.loadURL(`http://127.0.0.1:${port}/`)
    setupUpdates(() => win)
  })

  app.on("window-all-closed", () => app.quit())
}
