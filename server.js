// Skin Cutter: local server for the IDskin B158 cutter.
// Runs only on this laptop (127.0.0.1). Node built-ins only, no npm packages.
// The cut templates live on the b2skin server (lib/remote.js): this computer keeps none of them.
const http = require("http")
const fs = require("fs")
const path = require("path")
const os = require("os")
const crypto = require("crypto")
const { spawn } = require("child_process")
const { createRemote, cleanServer, DEFAULT_SERVER } = require("./lib/remote")
const catalogLib = require("./lib/catalog")

const PORT = Number(process.env.PORT ?? 4545)
const ROOT = __dirname
const PUBLIC = path.join(ROOT, "public")
// the desktop app passes its user-data folder; plain `node server.js` keeps data next to the code
const DATA = process.env.SKIN_CUTTER_DATA || path.join(ROOT, "data")
const SETTINGS = path.join(DATA, "settings.json")
// what older versions kept on this computer; moved to the server once ("ატვირთვა სერვერზე"), then deleted
const OLD_TEMPLATES = path.join(DATA, "templates")
const OLD_FILES = [path.join(DATA, "catalog.json"), path.join(DATA, "site-sync.json")]
// PowerShell cannot read inside app.asar, so lib/ is unpacked next to it in the installed app (see agentPath)

// Only the app's own window may use this server: it gets this key from the desktop shell (URL
// hash), other programs and web pages on this computer don't know it.
const APP_KEY = crypto.randomBytes(24).toString("hex")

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
  // the b2skin server: sign-in and templates
  siteUrl: DEFAULT_SERVER,
  lastEmail: "",
}

fs.mkdirSync(DATA, { recursive: true })

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

const getSettings = () => {
  const { siteKey, siteSync, ...saved } = readJson(SETTINGS, {})
  return { ...DEFAULT_SETTINGS, ...saved }
}
const saveSettings = (next) => {
  const { siteKey, siteSync, ...rest } = next
  fs.writeFileSync(SETTINGS, JSON.stringify(rest, null, 2))
}

const remote = createRemote()

// machine settings that go with a cut job (they belong to this cutter, not to the template)
const machineSettings = () => {
  const s = getSettings()
  return {
    unitsPerMm: s.unitsPerMm,
    overcutMm: s.overcutMm,
    cutOffsetLeftMm: s.cutOffsetLeftMm,
    cutOffsetBackMm: s.cutOffsetBackMm,
    swapAxes: !!s.swapAxes,
    invertX: !!s.invertX,
    invertY: !!s.invertY,
  }
}

// ----- the server's library -> what the window lists (names, sizes; no outlines) -----
const libraryView = (data) => {
  const nodes = new Map((data.nodes || []).map((n) => [n.id, n]))
  const catalog = { brands: [], series: [], models: [] }
  for (const n of nodes.values()) {
    if (n.level === "brand") catalog.brands.push({ id: n.id, kind: n.kind, name: n.name })
    if (n.level === "series") catalog.series.push({ id: n.id, brandId: n.parent_id, name: n.name })
    if (n.level === "model") catalog.models.push({ id: n.id, seriesId: n.parent_id, name: n.name })
  }
  const templates = []
  for (const t of data.templates || []) {
    const model = nodes.get(t.model_id)
    const series = model && nodes.get(model.parent_id)
    const brand = series && nodes.get(series.parent_id)
    if (!brand) continue
    templates.push({
      id: t.id,
      modelId: model.id,
      kind: brand.kind || "other",
      brand: brand.name,
      series: series.name,
      device: model.name,
      variant: t.variant,
      model: `${model.name} — ${t.variant}`,
      side: t.side || undefined,
      favorite: !!t.favorite,
      w: t.width,
      h: t.height,
      editable: !!t.editable,
      updatedAt: t.updated_at || "",
    })
  }
  templates.sort((a, b) => `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`, undefined, { numeric: true }))
  return { templates, catalog }
}

// ----- one-time move of an older version's local library to the server -----
const readOldTemplates = () => {
  if (!fs.existsSync(OLD_TEMPLATES)) return []
  return fs
    .readdirSync(OLD_TEMPLATES)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(path.join(OLD_TEMPLATES, f), null))
    .filter((t) => t && safeId(t.id) && t.brand && t.model && Array.isArray(t.shapes) && t.shapes.length)
}

const toUpload = (t) => ({
  id: t.id,
  kind: catalogLib.KINDS.includes(t.kind) ? t.kind : "other",
  brand: String(t.brand).slice(0, 60),
  model: String(t.model).slice(0, 200),
  ...(t.series ? { series: String(t.series).slice(0, 120) } : {}),
  ...(t.device ? { device: String(t.device).slice(0, 120) } : {}),
  ...(t.variant ? { variant: String(t.variant).slice(0, 120) } : {}),
  ...(t.side === "front" || t.side === "back" ? { side: t.side } : {}),
  notes: t.notes ? String(t.notes).slice(0, 2000) : null,
  params: t.params && typeof t.params === "object" ? t.params : null,
  shapes: t.shapes,
  favorite: t.favorite === true,
})

const BATCH = 20

const uploadOldLibrary = async () => {
  const templates = readOldTemplates()
  if (!templates.length) return { uploaded: 0, failed: [], deleted: 0 }
  // the same brand / series / model ids the site's catalog already knows
  const catalog = catalogLib.fixCatalog(readJson(OLD_FILES[0], null))
  catalogLib.assignModels(catalog, templates)
  const failed = []
  const sendBatch = (list) => remote.request("POST", "/admin/cutter/import", { catalog, templates: list.map(toUpload) })
  for (let i = 0; i < templates.length; i += BATCH) {
    const batch = templates.slice(i, i + BATCH)
    try {
      await sendBatch(batch)
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 502) throw e
      // one by one, to find the file the server refused
      for (const t of batch) {
        try {
          await sendBatch([t])
        } catch (err) {
          if (err.status === 401 || err.status === 403 || err.status === 502) throw err
          failed.push({ id: t.id, name: `${t.brand} ${t.model}`, error: err.code || String(err.message) })
        }
      }
    }
  }
  // delete only what the server really has now
  const onServer = new Set(((await remote.request("GET", "/admin/cutter/library")).templates || []).map((t) => t.id))
  let deleted = 0
  for (const t of templates) {
    if (!onServer.has(t.id)) continue
    fs.rmSync(path.join(OLD_TEMPLATES, `${t.id}.json`), { force: true })
    deleted++
  }
  if (!readOldTemplates().length) {
    for (const f of OLD_FILES) fs.rmSync(f, { force: true })
    try {
      if (!fs.readdirSync(OLD_TEMPLATES).length) fs.rmdirSync(OLD_TEMPLATES)
    } catch {}
  }
  // uploaded = this computer's templates that are now on the server (and were deleted here)
  return { uploaded: deleted, failed, deleted }
}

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

// the template's cut job comes from the server and goes straight to the cutter: the window
// never gets it
const sendToCutter = async (job) => {
  if (typeof job !== "string" || !JOB_PATTERN.test(job) || !job.startsWith("IN ") || !job.endsWith("@;")) {
    return [400, { error: "bad_job" }]
  }
  if (sending) return [409, { error: "busy" }]
  sending = true
  const tmp = path.join(os.tmpdir(), `skin-cutter-${crypto.randomUUID()}.txt`)
  try {
    fs.writeFileSync(tmp, job, "ascii")
    const out = await agentCmd(`SEND ${tmp}`)
    return [200, { ok: true, result: out, bytes: job.length }]
  } catch (e) {
    const msg = String(e.message)
    return [500, { error: msg.includes("cutter_not_found") ? "not_connected" : "send_failed", detail: msg }]
  } finally {
    sending = false
    fs.rm(tmp, () => {})
  }
}

const remoteError = (res, e) => {
  if (e && e.code) return send(res, e.status || 500, { error: e.code })
  throw e
}

const PLACEMENT_KEYS = {
  cut: ["mode", "rotate", "mirror", "width", "height", "arrange_max_len", "offset_x", "offset_y"],
  print: ["mode", "rotate", "mark_x", "mark_y", "gap"],
}
const cleanPlacement = (p) => {
  const keys = p && PLACEMENT_KEYS[p.mode]
  if (!keys) return null
  const out = {}
  for (const k of keys) if (p[k] !== undefined) out[k] = p[k]
  return out
}

const ORDER_PATH = /^\/api\/orders\/(pjob_[A-Za-z0-9]{1,64})\/(print|status)$/
const TEMPLATE_PATH =/^\/api\/templates\/([a-z0-9-]{1,64})(\/(favorite|thumb|render|cut))?$/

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
        if (key === "siteUrl") {
          const url = cleanServer(body.siteUrl)
          if (!url) return send(res, 400, { error: "bad_site_url" })
          next.siteUrl = url
        } else if (key === "lastEmail") next.lastEmail = String(body.lastEmail || "").trim().slice(0, 200)
        else if (typeof def === "boolean") next[key] = Boolean(body[key])
        else {
          const n = Number(body[key])
          const min = key.startsWith("cutOffset") ? -20 : 0 // corrections may be negative
          if (Number.isFinite(n) && n >= min && n < 10000) next[key] = n
        }
      }
      saveSettings(next)
      return send(res, 200, getSettings())
    }
  }

  // ----- sign-in to the b2skin server -----
  if (p === "/api/session") {
    try {
      if (req.method === "GET") return send(res, 200, remote.status())
      if (req.method === "DELETE") return send(res, 200, remote.signOut())
      if (req.method === "POST") {
        const { email, password } = await readBody(req)
        const s = getSettings()
        const r = await remote.signIn({ server: s.siteUrl, email, password })
        saveSettings({ ...s, lastEmail: String(email || "").trim().slice(0, 200) })
        return send(res, 200, r)
      }
    } catch (e) {
      return remoteError(res, e)
    }
  }
  if (p === "/api/session/code" && req.method === "POST") {
    try {
      const { code } = await readBody(req)
      return send(res, 200, await remote.verifyCode({ code }))
    } catch (e) {
      return remoteError(res, e)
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

  // a job made in the window: test square, feed, orientation test, an SVG / DXF file opened from disk
  if (p === "/api/cut" && req.method === "POST") {
    const { job } = await readBody(req)
    const [code, body] = await sendToCutter(job)
    return send(res, code, body)
  }

  // ----- the template library (on the server) -----
  try {
    if (p === "/api/library" && req.method === "GET") {
      return send(res, 200, libraryView(await remote.request("GET", "/admin/cutter/library")))
    }

    if (p === "/api/catalog/rename" && req.method === "POST") {
      const { level, id, name } = await readBody(req)
      return send(res, 200, await remote.request("POST", "/admin/cutter/rename", { level, id, name }))
    }

    if (p === "/api/templates" && req.method === "POST") {
      const t = await readBody(req)
      const body = toUpload({ ...t, id: safeId(t.id) ? t.id : crypto.randomUUID() })
      delete body.favorite
      if (!body.brand || !body.model || !Array.isArray(body.shapes) || !body.shapes.length) {
        return send(res, 400, { error: "brand_model_shapes_required" })
      }
      return send(res, 200, await remote.request("POST", "/admin/cutter/templates", body))
    }

    const m = p.match(TEMPLATE_PATH)
    if (m) {
      const [, id, , what] = m
      if (!what && req.method === "GET") return send(res, 200, await remote.request("GET", `/admin/cutter/templates/${id}`))
      if (!what && req.method === "DELETE") return send(res, 200, await remote.request("DELETE", `/admin/cutter/templates/${id}`))
      if (what === "favorite" && req.method === "POST") {
        const { favorite } = await readBody(req)
        return send(res, 200, await remote.request("POST", `/admin/cutter/templates/${id}/favorite`, { favorite: favorite === true }))
      }
      if (what === "thumb" && req.method === "GET") {
        return send(res, 200, await remote.request("GET", `/admin/cutter/templates/${id}/thumb`, undefined, { raw: true }), "image/png")
      }
      if (what === "render" && req.method === "POST") {
        const { placement, bleed } = await readBody(req)
        const clean = cleanPlacement(placement)
        if (!clean) return send(res, 400, { error: "bad_placement" })
        const body = bleed !== undefined ? { placement: clean, bleed } : { placement: clean }
        return send(res, 200, await remote.request("POST", `/admin/cutter/templates/${id}/render`, body))
      }
      if (what === "cut" && req.method === "POST") {
        const { placement } = await readBody(req)
        const clean = cleanPlacement(placement)
        if (!clean) return send(res, 400, { error: "bad_placement" })
        if (sending) return send(res, 409, { error: "busy" })
        const { job } = await remote.request("POST", `/admin/cutter/templates/${id}/job`, { placement: clean, machine: machineSettings() })
        const [code, body] = await sendToCutter(job)
        return send(res, code, body)
      }
    }

    // ----- orders: the site's production queue (one skin per sheet) -----
    if (p === "/api/orders" && req.method === "GET") {
      const status = url.searchParams.get("status") === "done" ? "done" : "open"
      return send(res, 200, await remote.request("GET", `/admin/cutter/orders?status=${status}`))
    }
    const o = p.match(ORDER_PATH)
    if (o) {
      const [, id, what] = o
      if (what === "print" && req.method === "GET") {
        // the skin's print file (the customer's design; no outline on it)
        const q = url.searchParams.get("preview") === "1" ? "?preview=1" : ""
        return send(res, 200, await remote.request("GET", `/admin/cutter/orders/${id}/print${q}`, undefined, { raw: true }), "image/jpeg")
      }
      if (what === "status" && req.method === "POST") {
        const { status } = await readBody(req)
        if (!["queued", "printed", "cut", "done"].includes(status)) return send(res, 400, { error: "bad_status" })
        return send(res, 200, await remote.request("POST", `/admin/cutter/orders/${id}/status`, { status }))
      }
    }

    // an older version's templates still on this computer: move them to the server
    if (p === "/api/old-library" && req.method === "GET") {
      return send(res, 200, { count: readOldTemplates().length })
    }
    if (p === "/api/old-library/upload" && req.method === "POST") {
      if (!remote.status().canManage) return send(res, 403, { error: "no_access" })
      return send(res, 200, await uploadOldLibrary())
    }
  } catch (e) {
    return remoteError(res, e)
  }

  return send(res, 404, { error: "not_found" })
}

// Printing (main.js): the scheme's outline for one print, straight from the server into the page
// that goes to the printer. Never to the window.
const printScheme = async ({ id, placement }) => {
  const clean = cleanPlacement(placement)
  if (!safeId(id) || !clean || clean.mode !== "print") throw new Error("bad_print_job")
  const { d } = await remote.request("POST", `/admin/cutter/templates/${id}/print`, { placement: clean })
  if (typeof d !== "string" || !/^[MLZ0-9 .\-]*$/.test(d)) throw new Error("bad_print_job")
  return d
}

let port = PORT
const ownHost = (host) => host === `127.0.0.1:${port}` || host === `localhost:${port}`

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`)
  try {
    // another web page can't reach this server through a made-up domain name (DNS rebinding)
    if (!ownHost(req.headers.host)) return send(res, 403, { error: "forbidden" })
    if (url.pathname.startsWith("/api/")) {
      const key = req.headers["x-app-key"]
      if (typeof key !== "string" || key.length !== APP_KEY.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(APP_KEY))) {
        return send(res, 403, { error: "forbidden" })
      }
      return await api(req, res, url)
    }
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
const ready = new Promise((resolve, reject) => {
  server.once("error", reject)
  server.listen(PORT, "127.0.0.1", () => {
    port = server.address().port
    console.log(`Skin Cutter: http://localhost:${port}/#k=${APP_KEY}`)
    resolve(port)
  })
})

module.exports = { ready, appKey: APP_KEY, printScheme }
