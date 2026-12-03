// Skin Cutter: local server for the IDskin B158 cutter.
// Runs only on this laptop (127.0.0.1). Node built-ins only, no npm packages.
const http = require("http")
const fs = require("fs")
const path = require("path")
const os = require("os")
const crypto = require("crypto")
const { spawn } = require("child_process")

const PORT = Number(process.env.PORT ?? 4545)
const ROOT = __dirname
const PUBLIC = path.join(ROOT, "public")
// the desktop app passes its user-data folder; plain `node server.js` keeps data next to the code
const DATA = process.env.SKIN_CUTTER_DATA || path.join(ROOT, "data")
const TEMPLATES = path.join(DATA, "templates")
const SETTINGS = path.join(DATA, "settings.json")
// PowerShell cannot read inside app.asar, so lib/ is unpacked next to it in the installed app (see agentPath)

const DEFAULT_SETTINGS = {
  unitsPerMm: 40, // confirmed 2026-12-01: 300 units = 7.5 mm
  // B158 (checked on a cut S24 Ultra skin, 2026-12-02): machine X runs along the paper feed (away from the
  // front), machine Y across the carriage (to the left of the laser cross). Without the swap every cut came
  // out turned 90 degrees and mirrored.
  swapAxes: true,
  invertX: false,
  invertY: false,
  overcutMm: 0.5, // like Daqin "Close Compensate 5" (0.1 mm units)
  // the owner's 12 x 18 cm sheet goes in with the 18 cm side across the carriage (like the Daqin app:
  // phones lie sideways, 18 Pro = W 164.6 x L 86.8)
  paperWidthMm: 180,
  paperHeightMm: 120,
  centerOnSheet: true, // automatic position at the laser cross (the checkbox keeps its old name)
  rollerMarginMm: 8, // uncut paper at the back end so the rollers never lose the sheet
  // printed laser mark: with the sheet pushed against the right-hand wall the laser cross cannot
  // get closer than 30 mm to the sheet's right edge (measured 2026-12-02), so the mark sits at 32 mm
  markRightMm: 32,
  markFrontMm: 6,
  // laser-to-knife correction, found by printing and cutting (mm; + = cut further left / further back)
  cutOffsetLeftMm: 0,
  cutOffsetBackMm: 0,
  frontMarginMm: 1, // automatic position: start this far back from the laser cross (the sheet's front edge)
  rightMarginMm: 1, // automatic position: start this far left of the laser cross (the sheet's right edge)
}

fs.mkdirSync(TEMPLATES, { recursive: true })

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

const getSettings = () => ({ ...DEFAULT_SETTINGS, ...readJson(SETTINGS, {}) })

// One long-running PowerShell helper (lib/agent.ps1) talks to the cutter. Commands are queued and
// answered line by line, so the arrow buttons start and stop the machine without delay.
const agentPath = path.join(ROOT, "lib", "agent.ps1").replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
let agent = null

const startAgent = () => {
  const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", agentPath], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  })
  const a = { proc, buf: "", waiting: [] }
  a.ready = new Promise((resolve, reject) => a.waiting.push({ resolve, reject }))
  proc.stdout.setEncoding("utf8")
  proc.stdout.on("data", (chunk) => {
    a.buf += chunk
    let i
    while ((i = a.buf.indexOf("\n")) >= 0) {
      const line = a.buf.slice(0, i).trim()
      a.buf = a.buf.slice(i + 1)
      if (!line) continue
      const w = a.waiting.shift()
      if (!w) continue
      if (line.startsWith("OK")) w.resolve(line.slice(3))
      else w.reject(new Error(line.replace(/^ERR /, "")))
    }
  })
  proc.on("exit", () => {
    for (const w of a.waiting) w.reject(new Error("agent_exited"))
    a.waiting = []
    if (agent === a) agent = null
  })
  return a
}

let queue = Promise.resolve()
const agentCmd = (cmd) => {
  const run = async () => {
    if (!agent) agent = startAgent()
    const a = agent
    await a.ready
    return new Promise((resolve, reject) => {
      a.waiting.push({ resolve, reject })
      a.proc.stdin.write(`${cmd}\n`)
    })
  }
  const p = queue.then(run, run)
  queue = p.catch(() => {})
  return p
}

process.on("exit", () => {
  if (agent) agent.proc.kill()
})
// The job is plain ASCII: IN U x,y D x,y ... U0,0 @;
const JOB_PATTERN = /^[IN UD0-9,@;\-]+$/

let sending = false
let jogGuard = null
let statusCache = { at: 0, value: null }

const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" })
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (c) => {
      size += c.length
      if (size > 20 * 1024 * 1024) {
        reject(new Error("too_large"))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {})
      } catch {
        reject(new Error("bad_json"))
      }
    })
    req.on("error", reject)
  })

const safeId = (id) => /^[a-z0-9-]{1,64}$/.test(id || "")

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
}

const api = async (req, res, url) => {
  const p = url.pathname

  if (p === "/api/status" && req.method === "GET") {
    if (Date.now() - statusCache.at > 3000) {
      try {
        statusCache = { at: Date.now(), value: (await agentCmd("STATUS")) === "found" }
      } catch {
        statusCache = { at: Date.now(), value: false }
      }
    }
    return send(res, 200, { connected: statusCache.value, busy: sending })
  }

  if (p === "/api/version" && req.method === "GET") {
    return send(res, 200, { version: readJson(path.join(ROOT, "package.json"), {}).version || "" })
  }

  if (p === "/api/settings") {
    if (req.method === "GET") return send(res, 200, getSettings())
    if (req.method === "POST") {
      const body = await readBody(req)
      const next = { ...getSettings() }
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (!(key in body)) continue
        const def = DEFAULT_SETTINGS[key]
        if (typeof def === "boolean") next[key] = Boolean(body[key])
        else {
          const n = Number(body[key])
          const min = key.startsWith("cutOffset") ? -20 : 0 // corrections may be negative
          if (Number.isFinite(n) && n >= min && n < 10000) next[key] = n
        }
      }
      fs.writeFileSync(SETTINGS, JSON.stringify(next, null, 2))
      return send(res, 200, next)
    }
  }

  // arrow buttons: start moving on press, stop on release; the server stops by itself after a few
  // seconds in case the release never arrives (window closed, mouse left the button ...)
  if (p === "/api/jog" && req.method === "POST") {
    if (sending) return send(res, 409, { error: "busy" })
    const { dir } = await readBody(req)
    if (![1, 2, 3, 4].includes(dir)) return send(res, 400, { error: "bad_direction" })
    try {
      await agentCmd(`JOG ${dir}`)
      clearTimeout(jogGuard)
      jogGuard = setTimeout(() => agentCmd("STOP").catch(() => {}), 6000)
      return send(res, 200, { ok: true })
    } catch (e) {
      const msg = String(e.message)
      return send(res, 500, { error: msg.includes("cutter_not_found") ? "not_connected" : "send_failed", detail: msg })
    }
  }
  if (p === "/api/jog/stop" && req.method === "POST") {
    clearTimeout(jogGuard)
    try {
      await agentCmd("STOP")
      return send(res, 200, { ok: true })
    } catch (e) {
      return send(res, 500, { error: "send_failed", detail: String(e.message) })
    }
  }

  if (p === "/api/reset" && req.method === "POST") {
    if (sending) return send(res, 409, { error: "busy" })
    try {
      await agentCmd("RESET")
      return send(res, 200, { ok: true })
    } catch (e) {
      const msg = String(e.message)
      return send(res, 500, { error: msg.includes("cutter_not_found") ? "not_connected" : "send_failed", detail: msg })
    }
  }

  if (p === "/api/cut" && req.method === "POST") {
    const { job } = await readBody(req)
    if (typeof job !== "string" || !JOB_PATTERN.test(job) || !job.startsWith("IN ") || !job.endsWith("@;")) {
      return send(res, 400, { error: "bad_job" })
    }
    if (sending) return send(res, 409, { error: "busy" })
    sending = true
    const tmp = path.join(os.tmpdir(), `skin-cutter-${crypto.randomUUID()}.txt`)
    try {
      fs.writeFileSync(tmp, job, "ascii")
      const out = await agentCmd(`SEND ${tmp}`)
      return send(res, 200, { ok: true, result: out, bytes: job.length })
    } catch (e) {
      const msg = String(e.message)
      return send(res, 500, { error: msg.includes("cutter_not_found") ? "not_connected" : "send_failed", detail: msg })
    } finally {
      sending = false
      fs.rm(tmp, () => {})
    }
  }

  // where the data lives and which template files fail to load
  if (p === "/api/diagnostics" && req.method === "GET") {
    let files = []
    let dirError = null
    try {
      files = fs.readdirSync(TEMPLATES).map((f) => {
        try {
          JSON.parse(fs.readFileSync(path.join(TEMPLATES, f), "utf8"))
          return [f, "ok"]
        } catch (e) {
          return [f, String(e.message).slice(0, 200)]
        }
      })
    } catch (e) {
      dirError = String(e.message)
    }
    return send(res, 200, { data: DATA, templates: TEMPLATES, dirError, files, agent: agentPath })
  }

  if (p === "/api/templates" && req.method === "GET") {
    const list = fs
      .readdirSync(TEMPLATES)
      .filter((f) => f.endsWith(".json"))
      .map((f) => readJson(path.join(TEMPLATES, f), null))
      .filter(Boolean)
      .sort((a, b) => `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`))
    return send(res, 200, list)
  }

  if (p === "/api/templates" && req.method === "POST") {
    const t = await readBody(req)
    if (!t.brand || !t.model || !Array.isArray(t.shapes) || !t.shapes.length) {
      return send(res, 400, { error: "brand_model_shapes_required" })
    }
    const id = safeId(t.id) ? t.id : crypto.randomUUID()
    // editing a template keeps its favorite mark
    const before = readJson(path.join(TEMPLATES, `${id}.json`), null)
    const record = {
      favorite: typeof t.favorite === "boolean" ? t.favorite : Boolean(before && before.favorite),
      id,
      brand: String(t.brand).slice(0, 60),
      model: String(t.model).slice(0, 120),
      series: t.series ? String(t.series).slice(0, 80) : undefined,
      device: t.device ? String(t.device).slice(0, 120) : undefined,
      variant: t.variant ? String(t.variant).slice(0, 120) : undefined,
      kind: ["phone", "tablet", "laptop", "watch", "other"].includes(t.kind) ? t.kind : "other",
      notes: String(t.notes || "").slice(0, 1000),
      params: t.params && typeof t.params === "object" ? t.params : null,
      shapes: t.shapes,
      updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(path.join(TEMPLATES, `${id}.json`), JSON.stringify(record))
    return send(res, 200, record)
  }

  // import a library exported from another computer: same id = overwrite
  if (p === "/api/templates/import" && req.method === "POST") {
    const { templates } = await readBody(req)
    if (!Array.isArray(templates)) return send(res, 400, { error: "bad_file" })
    let count = 0
    for (const t of templates) {
      if (!t || !safeId(t.id) || !t.brand || !t.model || !Array.isArray(t.shapes) || !t.shapes.length) continue
      const record = {
        favorite: t.favorite === true,
        id: t.id,
        brand: String(t.brand).slice(0, 60),
        model: String(t.model).slice(0, 120),
        series: t.series ? String(t.series).slice(0, 80) : undefined,
        device: t.device ? String(t.device).slice(0, 120) : undefined,
        variant: t.variant ? String(t.variant).slice(0, 120) : undefined,
        kind: ["phone", "tablet", "laptop", "watch", "other"].includes(t.kind) ? t.kind : "other",
        notes: String(t.notes || "").slice(0, 1000),
        params: t.params && typeof t.params === "object" ? t.params : null,
        shapes: t.shapes,
        updatedAt: t.updatedAt || new Date().toISOString(),
      }
      fs.writeFileSync(path.join(TEMPLATES, `${t.id}.json`), JSON.stringify(record))
      count++
    }
    return send(res, 200, { imported: count })
  }

  // mark / unmark a favorite: favorites are listed first everywhere in the library
  const fav = p.match(/^\/api\/templates\/([a-z0-9-]+)\/favorite$/)
  if (fav && req.method === "POST") {
    if (!safeId(fav[1])) return send(res, 400, { error: "bad_id" })
    const file = path.join(TEMPLATES, `${fav[1]}.json`)
    const t = readJson(file, null)
    if (!t) return send(res, 404, { error: "not_found" })
    const { favorite } = await readBody(req)
    t.favorite = favorite === true
    fs.writeFileSync(file, JSON.stringify(t))
    return send(res, 200, { id: t.id, favorite: t.favorite })
  }

  const m = p.match(/^\/api\/templates\/([a-z0-9-]+)$/)
  if (m && req.method === "DELETE") {
    if (!safeId(m[1])) return send(res, 400, { error: "bad_id" })
    fs.rmSync(path.join(TEMPLATES, `${m[1]}.json`), { force: true })
    return send(res, 200, { ok: true })
  }

  return send(res, 404, { error: "not_found" })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url)
    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "")
    const file = path.normalize(path.join(PUBLIC, rel))
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return send(res, 404, "Not found", "text/plain; charset=utf-8")
    }
    return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || "application/octet-stream")
  } catch (e) {
    return send(res, 500, { error: String(e.message || e) })
  }
})

// resolves with the port actually used (PORT=0 picks a free one)
module.exports = new Promise((resolve, reject) => {
  server.once("error", reject)
  server.listen(PORT, "127.0.0.1", () => {
    const port = server.address().port
    console.log(`Skin Cutter: http://localhost:${port}`)
    resolve(port)
  })
})
