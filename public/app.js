import { importSvg, importDxf, transform, mapShapes, bbox, placeShapes, buildJob, buildTemplate, templateFoldLines, cutLength, arrangePieces } from "/geometry.js"
import { openPrintTab, selectForPrint } from "/print.js"
import { openOrdersTab, refreshOrdersCount } from "/orders.js"
import { mountJog } from "/jog.js"
import { api, apiBlob, SIGNED_OUT_EVENT } from "/net.js"

// The cut templates live on the b2skin server (they are paid for): this window gets their names,
// sizes and pictures, never their outlines. A template is cut by the local server, which gets the
// machine job from the b2skin server and sends it straight to the cutter. SVG / DXF files opened
// from disk and the editor's own drawings are still handled here, as before.

const $ = (id) => document.getElementById(id)
const NS = "http://www.w3.org/2000/svg"
const KIND = { phone: "ტელეფონი", tablet: "პლანშეტი", laptop: "ლეპტოპი", watch: "საათი", other: "სხვა" }
const ERR = {
  not_connected: "აპარატი არ არის მიერთებული ან ჩართული.",
  busy: "აპარატი ჯერ წინა ჭრას ასრულებს.",
  bad_job: "ჭრის მონაცემები არასწორია.",
  send_failed: "აპარატზე გაგზავნა ვერ მოხერხდა.",
  svg_invalid: "SVG ფაილი ვერ წავიკითხე.",
  svg_empty: "SVG-ში კონტური ვერ ვიპოვე.",
  dxf_empty: "DXF-ში კონტური ვერ ვიპოვე.",
  signed_out: "სესია დასრულდა — შედით ხელახლა.",
  server_unreachable: "სერვერთან კავშირი ვერ დამყარდა (ინტერნეტი?).",
  no_access: "ამ ანგარიშს ამის უფლება არ აქვს.",
  not_found: "თარგი სერვერზე ვეღარ მოიძებნა.",
  arrange_too_long: "ერთი ნაჭერი ამ ფურცლისთვის ძალიან გრძელია.",
}
const errText = (err) => {
  const m = String(err && err.message)
  if (m.startsWith("cutter:too_many") || m.startsWith("too_many")) return "ძალიან ბევრი მოთხოვნა — სცადეთ ცოტა ხანში."
  return ERR[m] || m
}

let settings = {}
let session = { signedIn: false }
// what the cut tab has open: { name, shapes } (a file from disk / the editor) or
// { name, remote: <library template>, arranged: <max length mm> | null } (a template on the server)
let source = null
let library = []
// brands / series / models with their ids (server), for renaming
let catalog = { brands: [], series: [], models: [] }
let editingId = null

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
const fmt = (n) => (Math.round(n * 10) / 10).toString()

const say = (el, text, kind = "") => {
  el.textContent = text
  el.className = `message ${kind}`
}

// ---------- tabs ----------
document.querySelectorAll("nav button").forEach((b) =>
  b.addEventListener("click", () => showTab(b.dataset.tab))
)
const showTab = (name) => {
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x.dataset.tab === name))
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.id === `tab-${name}`))
  if (name === "library") loadLibrary()
  if (name === "editor") drawEditor()
  if (name === "print") openPrintTab()
  if (name === "orders") openOrdersTab()
}

// ---------- status ----------
const pollStatus = async () => {
  const el = $("status")
  try {
    const s = await api("/api/status")
    el.textContent = s.busy ? "ჭრის…" : s.connected ? "აპარატი მიერთებულია" : "აპარატი არ ჩანს"
    el.className = `pill ${s.connected ? "ok" : "bad"}`
  } catch {
    el.textContent = "სერვერი გამორთულია"
    el.className = "pill bad"
  }
}
setInterval(pollStatus, 4000)
pollStatus()

// ---------- sign-in ----------
const LOGIN_ERR = {
  bad_credentials: "ელფოსტა ან პაროლი არასწორია.",
  bad_code: "კოდი არასწორია. სცადეთ ახალი კოდი.",
  no_access: "ამ ანგარიშს საჭრელის აპის უფლება არ აქვს. მიმართეთ სუპერ ადმინს.",
  mfa_setup_required: "ჯერ ჩართეთ ორსაფეხურიანი ავტორიზაცია ადმინში: პარამეტრები → პროფილი.",
  server_unreachable: "სერვერთან კავშირი ვერ დამყარდა. შეამოწმეთ ინტერნეტი.",
  bad_server: "სერვერის მისამართი უნდა იწყებოდეს https://-ით.",
  bad_site_url: "სერვერის მისამართი უნდა იწყებოდეს https://-ით.",
  signed_out: "კოდის ვადა გავიდა — შედით თავიდან.",
}
const loginError = (err) => {
  const m = String(err.message)
  if (m.startsWith("too_many")) return "ძალიან ბევრი მცდელობა — სცადეთ 15 წუთში."
  return LOGIN_ERR[m] || "შესვლა ვერ მოხერხდა."
}

let loginStep = 1
const setLoginStep = (step) => {
  loginStep = step
  $("login-step-1").hidden = step !== 1
  $("login-step-2").hidden = step !== 2
  $("login-back").hidden = step !== 2
  // a hidden, empty "required" field would silently block the code step's submit
  $("login-email").required = step === 1
  $("login-password").required = step === 1
  $("login-code").required = step === 2
  $("login-submit").textContent = step === 1 ? "შესვლა" : "დადასტურება"
  $(step === 1 ? (settings.lastEmail ? "login-password" : "login-email") : "login-code").focus()
}

const showLogin = () => {
  session = { signedIn: false }
  $("login").hidden = false
  $("account").hidden = true
  $("login-email").value = settings.lastEmail || $("login-email").value
  $("login-server").value = settings.siteUrl || ""
  $("login-password").value = ""
  $("login-code").value = ""
  setLoginStep(1)
}

const signedIn = (s) => {
  session = s
  $("login").hidden = true
  $("account").hidden = false
  $("account-email").textContent = s.email || ""
  $("set-account").textContent = `შესულია: ${s.email || "—"} · ${s.server || ""}${s.canManage ? " · თარგების მართვა" : ""}`
  // adding / changing templates only with "cutter.manage"
  for (const id of ["save", "ed-save"]) $(id).disabled = !s.canManage
  say($("login-message"), "")
  // skins to make (the site's production queue): the number on the tab
  refreshOrdersCount()
  clearInterval(ordersTimer)
  ordersTimer = setInterval(refreshOrdersCount, 3 * 60 * 1000)
}
let ordersTimer = null

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault()
  const msg = $("login-message")
  const btn = $("login-submit")
  btn.disabled = true
  say(msg, "")
  try {
    if (loginStep === 1) {
      const server = $("login-server").value.trim()
      if (server && server !== settings.siteUrl) settings = await api("/api/settings", { method: "POST", body: { siteUrl: server } })
      const r = await api("/api/session", { method: "POST", body: { email: $("login-email").value.trim(), password: $("login-password").value } })
      $("login-password").value = ""
      if (r.mfa) setLoginStep(2)
      else signedIn(r)
    } else {
      const r = await api("/api/session/code", { method: "POST", body: { code: $("login-code").value } })
      signedIn(r)
    }
  } catch (err) {
    if (loginStep === 2 && err.message === "signed_out") setLoginStep(1)
    say(msg, loginError(err), "error")
  } finally {
    btn.disabled = false
  }
})
$("login-back").addEventListener("click", () => setLoginStep(1))

// signing out forgets everything the window had (library, pictures, open template)
$("sign-out").addEventListener("click", async () => {
  await api("/api/session", { method: "DELETE" }).catch(() => {})
  location.reload()
})
window.addEventListener(SIGNED_OUT_EVENT, () => {
  if (session.signedIn) location.reload()
})

// ---------- drawing ----------
const pathD = (shapes, fx = (p) => p) =>
  shapes
    .map((s) => s.points.map((p, i) => `${i ? "L" : "M"}${fx(p).map((v) => v.toFixed(2)).join(" ")}`).join("") + (s.closed ? "Z" : ""))
    .join("")

const el = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (parent) parent.appendChild(e)
  return e
}

// ---------- cut tab ----------
// a file's shapes as turned, mirrored and sized (local sources only)
const currentShapes = () => {
  if (!source || source.remote) return null
  const base = transform(source.shapes, { rotate: +$("rotate").value, mirror: $("mirror").checked })
  const b = bbox(base)
  const w = +$("width").value || b.w
  const h = +$("height").value || b.h
  return mapShapes(base, ([x, y]) => [x * (b.w ? w / b.w : 1), y * (b.h ? h / b.h : 1)])
}

// size as turned, before scaling
const baseSize = () => {
  if (source.remote) {
    const t = source.remote
    return +$("rotate").value % 180 ? { w: t.h, h: t.w } : { w: t.w, h: t.h }
  }
  return bbox(transform(source.shapes, { rotate: +$("rotate").value, mirror: $("mirror").checked }))
}

const setOriginalSize = () => {
  if (!source) return
  if (source.remote) source.arranged = null
  const b = baseSize()
  $("width").value = fmt(b.w)
  $("height").value = fmt(b.h)
  drawCut()
}

const usableLength = () => (+$("paperh").value || 0) - rollerMargin() - (+(settings.frontMarginMm ?? 1) || 0)

// a phone that is too long for the feed direction is laid sideways, top to the left (as the Daqin app does)
const autoTurn = (b) => {
  const usableWid = +$("paperw").value || 0
  const fitsUpright = b.h <= usableLength() && b.w <= usableWid
  const fitsSideways = b.w <= usableLength() && b.h <= usableWid
  $("rotate").value = !fitsUpright && fitsSideways ? "270" : "0"
}

const loadShapes = (name, shapes, info = "") => {
  source = { name, shapes }
  $("mirror").checked = false
  const b = bbox(shapes)
  autoTurn(b)
  $("file-info").textContent = `${name} — ${shapes.length} კონტური, ${fmt(b.w)} × ${fmt(b.h)} მმ${info}`
  $("save").hidden = false
  setOriginalSize()
}

// a template from the server: only its size here; the picture and the job come from the server
const loadRemote = (t) => {
  source = { name: `${t.brand} ${t.model}`, remote: t, arranged: null }
  lastRender = null
  $("mirror").checked = false
  autoTurn({ w: t.w, h: t.h })
  $("file-info").textContent = `${t.brand} ${t.model} — ${fmt(t.w)} × ${fmt(t.h)} მმ (სერვერიდან)`
  // already in the library
  $("save").hidden = true
  setOriginalSize()
}

$("file").addEventListener("change", async (e) => {
  const f = e.target.files[0]
  if (!f) return
  const msg = $("message")
  try {
    const text = await f.text()
    const r = f.name.toLowerCase().endsWith(".dxf") ? importDxf(text) : importSvg(text)
    loadShapes(f.name, r.shapes, r.skipped.length ? ` (გამოტოვდა: ${r.skipped.join(", ")})` : "")
    const [brand, ...rest] = f.name.replace(/\.(svg|dxf)$/i, "").split(/[\s_-]+/)
    if (!$("save-brand").value) $("save-brand").value = brand || ""
    if (!$("save-model").value) $("save-model").value = rest.join(" ")
    say(msg, "")
  } catch (err) {
    say(msg, ERR[err.message] || `ფაილი ვერ გაიხსნა: ${err.message}`, "error")
  }
  e.target.value = ""
})

const sizeChanged = () => {
  if (source && source.remote) source.arranged = null
  drawCut()
}
$("width").addEventListener("input", () => {
  if (source && $("lock").checked) {
    const b = baseSize()
    $("height").value = fmt((+$("width").value * b.h) / b.w)
  }
  sizeChanged()
})
$("height").addEventListener("input", () => {
  if (source && $("lock").checked) {
    const b = baseSize()
    $("width").value = fmt((+$("height").value * b.w) / b.h)
  }
  sizeChanged()
})
$("original").addEventListener("click", setOriginalSize)
$("rotate").addEventListener("change", setOriginalSize)
$("mirror").addEventListener("change", sizeChanged)
for (const id of ["offx", "offy", "paperw", "paperh"]) $(id).addEventListener("input", drawCut)
const saveSheet = () =>
  api("/api/settings", {
    method: "POST",
    body: { paperWidthMm: +$("paperw").value, paperHeightMm: +$("paperh").value, centerOnSheet: $("center").checked },
  }).then((s) => (settings = s))
for (const id of ["paperw", "paperh"]) $(id).addEventListener("change", saveSheet)
$("center").addEventListener("change", () => {
  saveSheet()
  drawCut()
})

// automatic position (the "center" checkbox keeps its old id)
const updateCentering = (has) => {
  const on = $("center").checked
  $("offx").disabled = on
  $("offy").disabled = on
  if (!on || !has) return
  // start at the laser cross like the Daqin app: right edge and front edge of the sheet,
  // so the rest of the sheet stays free and the back end stays under the rollers
  $("offx").value = Math.max(0, +(settings.rightMarginMm ?? 1) || 0)
  $("offy").value = Math.max(0, +(settings.frontMarginMm ?? 1) || 0)
}

function placedShapes() {
  const shapes = currentShapes()
  updateCentering(!!shapes)
  return shapes ? placeShapes(shapes, +$("offx").value || 0, +$("offy").value || 0) : null
}

// where a server template goes on the cut tab
const remotePlacement = () => {
  updateCentering(true)
  return {
    mode: "cut",
    rotate: +$("rotate").value,
    mirror: $("mirror").checked,
    width: +$("width").value || 0,
    height: +$("height").value || 0,
    arrange_max_len: source.arranged || null,
    offset_x: +$("offx").value || 0,
    offset_y: +$("offy").value || 0,
  }
}

// the server's picture of the placed template: { key, box, cut_length, image: { png, x, y, w, h } }
let lastRender = null
let renderTimer = null
const renderKey = (placement) => JSON.stringify([source.remote.id, placement])
const fetchRender = async (placement) => {
  const key = renderKey(placement)
  if (lastRender && lastRender.key === key) return lastRender
  const r = await api(`/api/templates/${source.remote.id}/render`, { method: "POST", body: { placement } })
  lastRender = { key, ...r }
  return lastRender
}

function drawSheet(svg, extentX, extentY) {
  const pw = +$("paperw").value || 80
  const ph = +$("paperh").value || 160
  const vw = Math.max(pw, extentX) + 20
  const vh = Math.max(ph, extentY) + 20
  svg.innerHTML = ""
  svg.setAttribute("viewBox", `${-vw + 10} ${-vh + 10} ${vw} ${vh}`)
  el("rect", { x: -pw, y: -ph, width: pw, height: ph, class: "paper" }, svg)
  el("line", { x1: -vw, y1: 0, x2: 10, y2: 0, class: "front" }, svg)
  const t = el("text", { x: -pw / 2, y: 7, class: "label", "text-anchor": "middle" }, svg)
  t.textContent = "წინა მხარე"
  el("path", { d: "M-4 0H4M0 -4V4", class: "origin" }, svg)
  const roller = rollerMargin()
  return () => {
    if (roller > 0) el("line", { x1: -pw, y1: -(ph - roller), x2: 0, y2: -(ph - roller), class: "fold" }, svg)
  }
}

const showInfo = (pb, length) => {
  const problem = sheetProblem(pb)
  $("preview-info").innerHTML =
    `ზომა ${fmt(pb.maxX - pb.minX)} × ${fmt(pb.maxY - pb.minY)} მმ · ჭრის სიგრძე ${fmt(length / 10)} სმ` +
    (problem ? ` · <b class="warn">${problem}</b>` : "")
}

function drawCut() {
  const svg = $("preview")
  if (source && source.remote) return drawRemote()
  const placed = placedShapes()
  const pb = placed ? bbox(placed) : { maxX: 0, maxY: 0 }
  const finish = drawSheet(svg, pb.maxX, pb.maxY)
  if (!placed) {
    $("preview-info").textContent = "გახსენი SVG / DXF ფაილი ან თარგი ბიბლიოთეკიდან."
    return
  }
  el("path", { d: pathD(placed, ([a, b]) => [-a, -b]), class: "shape" }, svg)
  finish()
  showInfo(pb, cutLength(placed))
}

function drawRemote() {
  const svg = $("preview")
  const placement = remotePlacement()
  const show = (r) => {
    const finish = drawSheet(svg, r ? r.box.maxX : 0, r ? r.box.maxY : 0)
    if (!r) return
    const img = el("image", { x: r.image.x, y: r.image.y, width: r.image.w, height: r.image.h, preserveAspectRatio: "none" }, svg)
    img.setAttribute("href", `data:image/png;base64,${r.image.png}`)
    finish()
    showInfo(r.box, r.cut_length)
  }
  // the old picture stays until the new one arrives
  show(lastRender && source && lastRender.key.startsWith(JSON.stringify([source.remote.id]).slice(0, -1)) ? lastRender : null)
  clearTimeout(renderTimer)
  renderTimer = setTimeout(async () => {
    try {
      const current = source
      const r = await fetchRender(placement)
      if (source === current && renderKey(remotePlacement()) === r.key) show(r)
    } catch (err) {
      if (err.message === "arrange_too_long" && source && source.remote) {
        source.arranged = null
        say($("message"), `ერთი ნაჭერი ${fmt(usableLength())} მმ-ზე გრძელია და ამ ფურცელზე ვერ ჩაეტევა.`, "error")
        return drawCut()
      }
      $("preview-info").textContent = `სურათი ვერ ჩაიტვირთა: ${errText(err)}`
    }
  }, 120)
}

const rollerMargin = () => Math.max(0, +(settings.rollerMarginMm ?? 8) || 0)

// placed bbox (a = mm left of the origin, b = mm back from the front edge) against the sheet
function sheetProblem(pb) {
  const pw = +$("paperw").value || 0
  const ph = +$("paperh").value || 0
  const roller = rollerMargin()
  if (pb.maxX > pw || pb.maxY > ph) return "ფურცელზე არ ეტევა"
  // only the back end matters: that is where the sheet leaves the rollers
  if (pb.maxY > ph - roller + 0.01) {
    return pb.maxY - pb.minY > ph - roller
      ? `ფურცლისთვის გრძელია: უკანა ბოლოში გორგოლაჭებს ${fmt(roller)} მმ უნდა დარჩეს (თუ ნაწილებიანია — „ნაწილების განლაგება“)`
      : `უკანა ბოლოსთან გორგოლაჭების ზოლში შედის — წინიდან ნაკლები დაშორება მიეცი`
  }
  return ""
}

$("arrange").addEventListener("click", async () => {
  const msg = $("message")
  if (!source) return say(msg, "ჯერ გახსენი ფაილი ან თარგი.", "error")
  const maxLen = usableLength()
  if (source.remote) {
    source.arranged = maxLen
    try {
      const r = await fetchRender(remotePlacement())
      const b = r.box
      if (b.w > (+$("paperw").value || 0)) say(msg, `განლაგებული ნაჭრები ${fmt(b.w)} მმ სიგანისაა — ფურცელზე არ ეტევა.`, "error")
      else say(msg, `ნაჭრები განლაგდა: ${fmt(b.w)} × ${fmt(b.h)} მმ. შეამოწმე გადახედვაზე და ჭერი.`, "ok")
    } catch (err) {
      source.arranged = null
      say(msg, err.message === "arrange_too_long" ? `ერთი ნაჭერი ${fmt(maxLen)} მმ-ზე გრძელია და ამ ფურცელზე ვერ ჩაეტევა.` : errText(err), "error")
    }
    return drawCut()
  }
  const shapes = currentShapes()
  const res = arrangePieces(shapes, maxLen)
  if (!res) return say(msg, `ერთი ნაჭერი ${fmt(maxLen)} მმ-ზე გრძელია და ამ ფურცელზე ვერ ჩაეტევა.`, "error")
  const b = bbox(res)
  if (b.w > (+$("paperw").value || 0)) return say(msg, `განლაგებული ნაჭრები ${fmt(b.w)} მმ სიგანისაა — ფურცელზე არ ეტევა.`, "error")
  loadShapes(`${source.name} — განლაგებული`, res)
  say(msg, `ნაჭრები განლაგდა: ${fmt(b.w)} × ${fmt(b.h)} მმ. შეამოწმე გადახედვაზე და ჭერი.`, "ok")
})

const sendJob = async (placed, label) => {
  const msg = $("message")
  try {
    say(msg, `${label}: იგზავნება…`)
    const r = await api("/api/cut", { method: "POST", body: { job: buildJob(placed, settings) } })
    say(msg, `${label}: გაიგზავნა (${r.bytes} ბაიტი).`, "ok")
  } catch (err) {
    say(msg, `${label}: ${errText(err)}`, "error")
  }
  pollStatus()
}

const cutRemote = async () => {
  const msg = $("message")
  const placement = remotePlacement()
  let r
  try {
    r = await fetchRender(placement)
  } catch (err) {
    return say(msg, errText(err), "error")
  }
  const b = r.box
  const problem = sheetProblem(b)
  const text = `ჭრა: ${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)} მმ.` + (problem ? `\n\nყურადღება: ${problem}!` : "") + "\n\nდანა ჩაეშვება. გავაგრძელო?"
  if (!confirm(text)) return
  try {
    say(msg, "ჭრა: იგზავნება…")
    // the job goes from the server through the local server to the cutter, not through this window
    const res = await api(`/api/templates/${source.remote.id}/cut`, { method: "POST", body: { placement } })
    say(msg, `ჭრა: გაიგზავნა (${res.bytes} ბაიტი).`, "ok")
  } catch (err) {
    say(msg, `ჭრა: ${errText(err)}`, "error")
  }
  pollStatus()
}

$("cut").addEventListener("click", () => {
  if (source && source.remote) return cutRemote()
  const placed = placedShapes()
  if (!placed) return say($("message"), "ჯერ გახსენი ფაილი ან თარგი.", "error")
  const b = bbox(placed)
  const problem = sheetProblem(b)
  const text = `ჭრა: ${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)} მმ.` + (problem ? `\n\nყურადღება: ${problem}!` : "") + "\n\nდანა ჩაეშვება. გავაგრძელო?"
  if (confirm(text)) sendJob(placed, "ჭრა")
})

const square = (a, b, size) => [{ points: [[a, b], [a + size, b], [a + size, b + size], [a, b + size]], closed: true }]

$("test").addEventListener("click", () => {
  const a = +$("offx").value || 0
  const b = +$("offy").value || 0
  if (confirm(`საცდელი კვადრატი 10×10 მმ, ლაზერის ჯვრიდან ${a} მმ მარცხნივ და ${b} მმ წინიდან. გავგზავნო?`))
    sendJob(square(a, b, 10), "საცდელი ჭრა")
})

$("feed").addEventListener("click", async () => {
  const msg = $("message")
  try {
    await api("/api/cut", { method: "POST", body: { job: "IN U0,0 @;" } })
    say(msg, "ფურცლის გამოგდება გაიგზავნა.", "ok")
  } catch (err) {
    say(msg, errText(err), "error")
  }
})

// a file from disk -> a new template on the server
$("save").addEventListener("click", async () => {
  const msg = $("message")
  const shapes = currentShapes()
  if (!shapes) return say(msg, "ჯერ გახსენი ფაილი.", "error")
  const brand = $("save-brand").value.trim()
  const model = $("save-model").value.trim()
  if (!brand || !model) return say(msg, "შეიყვანე ბრენდი და მოდელი.", "error")
  try {
    await api("/api/templates", { method: "POST", body: { brand, model, kind: $("save-kind").value, shapes } })
    say(msg, `შენახულია სერვერზე: ${brand} ${model}`, "ok")
  } catch (err) {
    say(msg, `შენახვა ვერ მოხერხდა: ${errText(err)}`, "error")
  }
})

// ---------- library ----------
// pictures come from the server, one request per template, kept for this session only
const thumbs = new Map()
const thumbKey = (t) => `${t.id}|${t.updatedAt || ""}`
const thumb = (t) => {
  const url = thumbs.get(thumbKey(t))
  return url ? `<img src="${url}" alt="">` : `<img data-thumb="${t.id}" alt="">`
}
let loadingThumbs = false
const loadThumbs = async () => {
  if (loadingThumbs) return
  loadingThumbs = true
  try {
    for (;;) {
      const imgs = [...document.querySelectorAll("img[data-thumb]")].slice(0, 6)
      if (!imgs.length) break
      await Promise.all(
        imgs.map(async (img) => {
          const id = img.dataset.thumb
          img.removeAttribute("data-thumb")
          const t = library.find((x) => x.id === id)
          if (!t) return
          try {
            const key = thumbKey(t)
            if (!thumbs.has(key)) thumbs.set(key, await apiBlob(`/api/templates/${id}/thumb`))
            for (const other of document.querySelectorAll(`img[data-thumb="${id}"]`)) other.removeAttribute("data-thumb")
            img.src = thumbs.get(key)
          } catch {}
        })
      )
    }
  } finally {
    loadingThumbs = false
  }
}

const loadLibrary = async () => {
  if (!session.signedIn) return
  try {
    const r = await api("/api/library")
    library = r.templates
    catalog = r.catalog
  } catch (err) {
    say($("lib-message"), `ბიბლიოთეკა ვერ ჩაიტვირთა: ${errText(err)}`, "error")
    library = []
  }
  renderLibrary()
  checkOldLibrary()
}

// ----- library levels: device type → brand → series → model → templates -----
// A template's model name is "<model> — <variant>"; the series is the model up to its first number
// ("Galaxy S24 Ultra" → "Galaxy S24", "iPhone 17 Pro" → "iPhone 17"). Saved fields win when present.
const naming = (t) => {
  const [head, ...rest] = String(t.model || "").split(" — ")
  const device = (t.device || head || "").trim()
  const variant = (t.variant || rest.join(" — ") || "თარგი").trim()
  let series = (t.series || "").trim()
  if (!series) {
    const words = device.split(/\s+/)
    const i = words.findIndex((w) => /\d/.test(w))
    series = i >= 0 ? words.slice(0, i + 1).join(" ") : device
  }
  return { kind: t.kind || "other", brand: (t.brand || "—").trim(), series, device, variant }
}

const KIND_ICON = {
  phone: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>',
  tablet: '<rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M11 18h2"/>',
  laptop: '<rect x="4" y="4" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  watch: '<rect x="6" y="6" width="12" height="12" rx="3"/><path d="M9 6V2h6v4M9 18v4h6v-4"/>',
  other: '<rect x="4" y="4" width="16" height="16" rx="3"/>',
}

const libNav = { kind: null, brand: null, series: null, device: null }
const LEVELS = ["kind", "brand", "series", "device"]
// which side of the device a template covers: a saved "side" wins, otherwise "Front" in the name
const sideOf = (t) => t.side || (/front/i.test(naming(t).variant) ? "front" : "back")
let libSide = "all"
// favorites first, the rest keep their order
const favFirst = (list) => [...list.filter((t) => t.favorite), ...list.filter((t) => !t.favorite)]

const templateCard = (t, showName) => {
  const n = naming(t)
  const manage = session.canManage
  return `<div class="card-t${t.favorite ? " fav" : ""}">
    <button type="button" class="fav-btn" data-fav="${t.id}" title="${t.favorite ? "რჩეულიდან ამოღება" : "რჩეულად მონიშვნა — ყოველთვის პირველი იქნება"}" aria-pressed="${t.favorite ? "true" : "false"}"><svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg></button>
    <div class="thumb">${thumb(t)}</div>
    <div class="body">
      <div class="title">${esc(showName ? `${n.device} — ${n.variant}` : n.variant)}</div>
      <div class="meta"><span class="badge">${fmt(t.w)} × ${fmt(t.h)} მმ</span></div>
      <div class="acts">
        <button data-act="use" data-id="${t.id}" class="primary" title="ჭრის ჩანართში გახსნა">ჭრა</button>
        <button data-act="print" data-id="${t.id}" title="ბეჭდვის ჩანართში გახსნა">ბეჭდვა</button>
        ${manage && t.editable ? `<button data-act="edit" data-id="${t.id}" title="რედაქტირება">✎</button>` : ""}
        ${manage ? `<button data-act="del" data-id="${t.id}" class="danger" title="წაშლა">✕</button>` : ""}
      </div>
    </div>
  </div>`
}

const groupTile = (level, value, label, list) => {
  const icon = level === "kind" ? `<svg viewBox="0 0 24 24" class="kind-icon">${KIND_ICON[value] || KIND_ICON.other}</svg>` : thumb(list[0])
  return `<button class="tile" data-level="${level}" data-value="${esc(value)}">
    <div class="tile-thumb">${icon}</div>
    <div class="tile-body"><div class="tile-title">${esc(label)}</div><div class="muted small">${list.length} თარგი</div></div>
  </button>`
}

const renderCrumbs = () => {
  const parts = [`<button data-crumb="-1" class="${libNav.kind ? "" : "on"}">ყველა</button>`]
  LEVELS.forEach((lv, i) => {
    const v = libNav[lv]
    if (!v) return
    const label = lv === "kind" ? KIND[v] || v : v
    parts.push(`<span class="sep">›</span><button data-crumb="${i}" class="${LEVELS.slice(i + 1).some((l) => libNav[l]) ? "" : "on"}">${esc(label)}</button>`)
  })
  // rename the deepest open brand / series / model (same id: the site keeps its page and URL)
  const deepest = [...LEVELS].reverse().find((lv) => libNav[lv])
  if (session.canManage && deepest && deepest !== "kind" && nodeOf(deepest)) parts.push(`<button data-rename="${deepest}" class="rename">გადარქმევა</button>`)
  $("lib-crumbs").innerHTML = parts.join("")
}

// the catalog node behind an open library level
const RENAME_LEVEL = { brand: "brand", series: "series", device: "model" }
const nodeOf = (lv) => {
  const t = library.find((x) => {
    const n = naming(x)
    return LEVELS.slice(0, LEVELS.indexOf(lv) + 1).every((l) => n[l] === libNav[l])
  })
  const model = t && catalog.models.find((m) => m.id === t.modelId)
  const series = model && catalog.series.find((x) => x.id === model.seriesId)
  const brand = series && catalog.brands.find((b) => b.id === series.brandId)
  return { brand, series, device: model }[lv] || null
}
let renaming = null
const closeRename = () => {
  renaming = null
  $("lib-rename").hidden = true
}
$("rename-cancel").addEventListener("click", closeRename)
const saveRename = async () => {
  if (!renaming) return
  const name = $("rename-input").value.trim()
  if (!name) return say($("lib-message"), "შეიყვანეთ სახელი.", "error")
  try {
    await api("/api/catalog/rename", { method: "POST", body: { level: RENAME_LEVEL[renaming.lv], id: renaming.id, name } })
    libNav[renaming.lv] = name
    closeRename()
    say($("lib-message"), "სახელი შეიცვალა. საიტზე თავისით გადავა (ბმული იგივე რჩება).", "ok")
    loadLibrary()
  } catch (err) {
    say($("lib-message"), err.message === "cutter:name_taken" ? "ამ სახელით აქ უკვე არის." : `ვერ შეინახა: ${errText(err)}`, "error")
  }
}
$("rename-save").addEventListener("click", saveRename)
$("rename-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveRename()
  if (e.key === "Escape") closeRename()
})

$("lib-crumbs").addEventListener("click", (e) => {
  const r = e.target.closest("button[data-rename]")
  if (r) {
    const node = nodeOf(r.dataset.rename)
    if (!node) return
    renaming = { lv: r.dataset.rename, id: node.id }
    $("lib-rename").hidden = false
    $("rename-input").value = node.name
    $("rename-input").focus()
    return
  }
  closeRename()
  const b = e.target.closest("button[data-crumb]")
  if (!b) return
  const i = +b.dataset.crumb
  LEVELS.forEach((lv, j) => {
    if (j > i) libNav[lv] = null
  })
  renderLibrary()
})

const renderLibrary = () => {
  renderLibraryHtml()
  loadThumbs()
}

const renderLibraryHtml = () => {
  const q = $("search").value.trim().toLowerCase()
  renderCrumbs()
  $("lib-crumbs").style.visibility = q ? "hidden" : ""
  if (!library.length) {
    $("library").innerHTML = `<p class="empty">ბიბლიოთეკა ცარიელია. თარგი შექმენი „ახალი თარგი“ ჩანართში ან შეინახე გახსნილი ფაილი.</p>`
    return
  }
  // search: every matching template at once
  if (q) {
    const hits = library.filter((t) => `${t.brand} ${t.model} ${t.series || ""}`.toLowerCase().includes(q))
    $("library").innerHTML = hits.length
      ? `<div class="grid">${hits.map((t) => templateCard(t, true)).join("")}</div>`
      : `<p class="empty">ვერაფერი მოიძებნა.</p>`
    return
  }
  const inScope = library.filter((t) => {
    const n = naming(t)
    return LEVELS.every((lv) => !libNav[lv] || n[lv] === libNav[lv])
  })
  const level = LEVELS.find((lv) => !libNav[lv])
  if (!level) {
    // inside a model: its templates, with a front / back filter when it has both
    const counts = { front: 0, back: 0 }
    inScope.forEach((t) => counts[sideOf(t)]++)
    const both = counts.front && counts.back
    if (!both) libSide = "all"
    const shown = favFirst(inScope.filter((t) => libSide === "all" || sideOf(t) === libSide))
    const chip = (v, label, n) => `<button data-side="${v}" class="${libSide === v ? "on" : ""}">${label} <span class="muted">${n}</span></button>`
    const filter = both
      ? `<div class="chips side-filter">${chip("all", "ყველა", inScope.length)}${chip("back", "უკანა (Back)", counts.back)}${chip("front", "წინა (Front)", counts.front)}</div>`
      : ""
    $("library").innerHTML = `${filter}<div class="grid">${shown.map((t) => templateCard(t, false)).join("")}</div>`
    return
  }
  const groups = new Map()
  for (const t of inScope) {
    const v = naming(t)[level]
    if (!groups.has(v)) groups.set(v, [])
    groups.get(v).push(t)
  }
  // brands A to Z; series and models newest first by the number in the name (iPhone 17 before 16, as on the site)
  // "S24+" counts as "S24 Plus": Ultra, then Plus, then the base model
  const byName = (a, b) => a.split("+").join(" Plus").localeCompare(b.split("+").join(" Plus"), "en", { numeric: true, sensitivity: "base" })
  const order =
    level === "kind"
      ? Object.keys(KIND)
      : [...groups.keys()].sort(level === "brand" ? byName : (a, b) => byName(b, a))
  // a level with a single choice is skipped (e.g. only one series of a brand)
  if (groups.size === 1 && level !== "kind") {
    libNav[level] = [...groups.keys()][0]
    return renderLibraryHtml()
  }
  $("library").innerHTML = `<div class="grid tiles">${order
    .filter((v) => groups.has(v))
    .map((v) => groupTile(level, v, level === "kind" ? KIND[v] || v : v, groups.get(v)))
    .join("")}</div>`
}

$("library").addEventListener("click", (e) => {
  const favBtn = e.target.closest("button[data-fav]")
  if (favBtn) {
    const t = library.find((x) => x.id === favBtn.dataset.fav)
    if (!t) return
    const favorite = !t.favorite
    t.favorite = favorite
    renderLibrary()
    api(`/api/templates/${t.id}/favorite`, { method: "POST", body: { favorite } }).catch(() => {
      t.favorite = !favorite
      renderLibrary()
      say($("lib-message"), "რჩეული ვერ შეინახა.", "error")
    })
    return
  }
  const side = e.target.closest("button[data-side]")
  if (side) {
    libSide = side.dataset.side
    return renderLibrary()
  }
  const tile = e.target.closest("button.tile")
  if (!tile) return
  libSide = "all"
  libNav[tile.dataset.level] = tile.dataset.value
  renderLibrary()
})

$("search").addEventListener("input", renderLibrary)
$("filter-kind").addEventListener("change", renderLibrary)

$("library").addEventListener("click", async (e) => {
  const btn = e.target.closest("button")
  if (!btn) return
  const t = library.find((x) => x.id === btn.dataset.id)
  if (!t) return
  if (btn.dataset.act === "use") {
    loadRemote(t)
    $("save-brand").value = t.brand
    $("save-model").value = t.model
    $("save-kind").value = t.kind
    showTab("cut")
  } else if (btn.dataset.act === "print") {
    showTab("print")
    selectForPrint(t.id)
  } else if (btn.dataset.act === "edit") {
    try {
      const data = await api(`/api/templates/${t.id}`)
      openEditor({ ...t, params: data.params, notes: data.notes })
      showTab("editor")
    } catch (err) {
      say($("lib-message"), errText(err), "error")
    }
  } else if (btn.dataset.act === "del" && confirm(`წავშალო „${t.brand} ${t.model}“? სერვერიდან წაიშლება, საიტზე მოდელი, თუ სხვა თარგი არ აქვს, დაიმალება.`)) {
    try {
      await api(`/api/templates/${t.id}`, { method: "DELETE" })
      if (source && source.remote && source.remote.id === t.id) {
        source = null
        drawCut()
      }
    } catch (err) {
      say($("lib-message"), errText(err), "error")
    }
    loadLibrary()
  }
})

// ----- templates an older version kept on this computer: upload, then they are deleted here -----
const checkOldLibrary = async () => {
  try {
    const { count } = await api("/api/old-library")
    $("old-lib").hidden = !count
    $("old-lib-count").textContent = count
    $("old-lib-upload").disabled = !session.canManage
    if (count && !session.canManage) say($("old-lib-message"), "ატვირთვას სჭირდება უფლება „თარგების მართვა“.", "error")
  } catch {}
}
$("old-lib-upload").addEventListener("click", async () => {
  const btn = $("old-lib-upload")
  const msg = $("old-lib-message")
  btn.disabled = true
  say(msg, "იტვირთება სერვერზე…")
  try {
    const r = await api("/api/old-library/upload", { method: "POST" })
    const failed = r.failed && r.failed.length ? ` ვერ აიტვირთა ${r.failed.length}: ${r.failed.map((f) => f.name).join(", ")} (ისინი ამ კომპიუტერზე დარჩა).` : ""
    say(msg, `სერვერზე აიტვირთა და აქედან წაიშალა ${r.deleted} თარგი.${failed}`, failed ? "error" : "ok")
  } catch (err) {
    say(msg, `ვერ აიტვირთა: ${errText(err)}. ამ კომპიუტერიდან არაფერი წაშლილა.`, "error")
  } finally {
    btn.disabled = false
    loadLibrary()
  }
})

// ---------- editor ----------
let holes = []
let activeHole = -1

const SIDE_LABEL = { back: "ზურგი", left: "მარცხენა გვერდი", right: "მარჯვენა გვერდი", top: "ზედა გვერდი", bottom: "ქვედა გვერდი" }
const n = (v) => (Number.isFinite(+v) ? +v : 0)
const field = (label, k, v) => `<label>${label} <input type="number" step="0.1" data-k="${k}" value="${v ?? 0}"></label>`

const renderHoles = () => {
  $("holes").innerHTML = holes
    .map((h, i) => {
      const side = h.side || "back"
      const onSide = side !== "back"
      const sideSelect = `<select data-k="side">${Object.entries(SIDE_LABEL)
        .map(([v, l]) => `<option value="${v}" ${v === side ? "selected" : ""}>${l}</option>`)
        .join("")}</select>`
      const pos = onSide
        ? field(side === "left" || side === "right" ? "პოზიცია ზემოდან" : "პოზიცია მარცხნიდან", "pos", h.pos)
        : field("X", "x", h.x) + field("Y", "y", h.y)
      const size =
        h.type === "circle"
          ? field("დიამეტრი", "w", h.w)
          : field(onSide ? "სიგრძე" : "სიგანე", "w", h.w) + field(onSide ? "სიგანე" : "სიმაღლე", "h", h.h) + field("რადიუსი", "r", h.r)
      return `<div class="hole ${i === activeHole ? "active" : ""}" data-i="${i}">
        <b>${i + 1}. ${h.type === "circle" ? "წრე" : "მართკუთხედი"}</b>
        ${sideSelect}${pos}${size}
        <button data-copy="${i}" title="დუბლირება">⧉</button>
        <button data-del="${i}" class="danger" title="წაშლა">×</button>
      </div>`
    })
    .join("")
}

const setActive = (i) => {
  activeHole = i
  document.querySelectorAll("#holes .hole").forEach((row) => row.classList.toggle("active", +row.dataset.i === i))
  drawEditor()
}

$("holes").addEventListener("input", (e) => {
  const row = e.target.closest(".hole")
  const k = e.target.dataset.k
  if (!row || !k) return
  const h = holes[+row.dataset.i]
  if (k === "side") {
    h.side = e.target.value
    if (h.side !== "back" && h.pos === undefined) h.pos = 30
    renderHoles()
  } else h[k] = n(e.target.value)
  drawEditor()
})
$("holes").addEventListener("focusin", (e) => {
  const row = e.target.closest(".hole")
  if (row && +row.dataset.i !== activeHole) setActive(+row.dataset.i)
})
$("holes").addEventListener("click", (e) => {
  if (e.target.dataset.del !== undefined) {
    holes.splice(+e.target.dataset.del, 1)
    activeHole = -1
  } else if (e.target.dataset.copy !== undefined) {
    const src = holes[+e.target.dataset.copy]
    holes.push({ ...src, x: n(src.x) + 5, y: n(src.y) + 5, pos: src.pos === undefined ? undefined : n(src.pos) + 10 })
    activeHole = holes.length - 1
  } else return
  renderHoles()
  drawEditor()
})
const addHole = (h) => {
  holes.push(h)
  activeHole = holes.length - 1
  renderHoles()
  drawEditor()
}
$("add-circle").addEventListener("click", () => addHole({ type: "circle", side: "back", x: 15, y: 15, w: 10 }))
$("add-rect").addEventListener("click", () => addHole({ type: "rect", side: "back", x: 20, y: 20, w: 30, h: 30, r: 8 }))
$("add-button").addEventListener("click", () => addHole({ type: "rect", side: "right", pos: 40, w: 20, h: 3, r: 1.5 }))

const ED_INPUTS = ["ed-width", "ed-height", "ed-radius", "ed-margin", "ed-thick", "ed-relief", "ed-dx", "ed-dy"]
for (const id of ED_INPUTS) $(id).addEventListener("input", () => drawEditor())
for (const id of ["ed-wrap", "ed-side-top", "ed-side-bottom", "ed-side-left", "ed-side-right"]) $(id).addEventListener("change", () => drawEditor())

const editorParams = () => ({
  width: n($("ed-width").value),
  height: n($("ed-height").value),
  radius: n($("ed-radius").value),
  margin: n($("ed-margin").value),
  wrap: {
    enabled: $("ed-wrap").checked,
    thickness: n($("ed-thick").value),
    relief: n($("ed-relief").value),
    top: $("ed-side-top").checked,
    bottom: $("ed-side-bottom").checked,
    left: $("ed-side-left").checked,
    right: $("ed-side-right").checked,
  },
  shift: { dx: n($("ed-dx").value), dy: n($("ed-dy").value) },
  holes: holes.map((h) => ({ ...h })),
})

function drawEditor() {
  const svg = $("ed-preview")
  const p = editorParams()
  $("wrap-fields").classList.toggle("off", !p.wrap.enabled)
  if (!(p.width > 0 && p.height > 0)) return
  const shapes = buildTemplate(p)
  const b = bbox(shapes)
  const pad = 8
  svg.setAttribute("viewBox", `${b.minX - pad} ${b.minY - pad} ${b.w + pad * 2} ${b.h + pad * 2}`)
  svg.innerHTML = ""
  el("path", { d: pathD(shapes), class: "shape", "fill-rule": "evenodd" }, svg)
  const fold = templateFoldLines(p)
  if (fold.length) el("path", { d: pathD(fold), class: "fold" }, svg)
  // clickable holes: shapes[1..] are the holes that were drawn, in the same order as `holes` (skipping empty ones)
  let k = 1
  holes.forEach((h, i) => {
    if (n(h.w) <= 0 || (h.type !== "circle" && n(h.h) <= 0)) return
    const s = shapes[k++]
    if (!s) return
    const node = el("path", { d: pathD([s]), class: i === activeHole ? "hole-active" : "hole-hit" }, svg)
    node.addEventListener("click", () => {
      setActive(i)
      const row = document.querySelector(`#holes .hole[data-i="${i}"]`)
      if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" })
    })
  })
  el("path", { d: "M-3 0H3M0 -3V3", class: "origin" }, svg)
  $("ed-info").textContent = `სკინის ზომა ${fmt(b.w)} × ${fmt(b.h)} მმ · ${shapes.length - 1} ხვრელი · ჭრის სიგრძე ${fmt(cutLength(shapes) / 10)} სმ`
}

const DEFAULT_PARAMS = { width: 71.5, height: 146.6, radius: 10, margin: 0, wrap: { enabled: false, thickness: 8, relief: 0 }, shift: { dx: 0, dy: 0 }, holes: [] }

const openEditor = (t) => {
  editingId = t ? t.id : null
  $("ed-brand").value = t ? t.brand : ""
  $("ed-model").value = t ? t.model : ""
  $("ed-kind").value = t ? t.kind : "phone"
  $("ed-notes").value = t ? t.notes || "" : ""
  const p = { ...DEFAULT_PARAMS, ...(t && t.params ? t.params : {}) }
  const wrap = { ...DEFAULT_PARAMS.wrap, ...(p.wrap || {}) }
  $("ed-width").value = p.width
  $("ed-height").value = p.height
  $("ed-radius").value = p.radius
  $("ed-margin").value = p.margin
  $("ed-wrap").checked = !!wrap.enabled
  $("ed-thick").value = wrap.thickness
  $("ed-relief").value = wrap.relief
  for (const side of ["top", "bottom", "left", "right"]) $(`ed-side-${side}`).checked = wrap[side] !== false
  $("ed-dx").value = (p.shift && p.shift.dx) || 0
  $("ed-dy").value = (p.shift && p.shift.dy) || 0
  holes = (p.holes || []).map((h) => ({ side: "back", ...h }))
  activeHole = -1
  renderHoles()
  drawEditor()
  say($("ed-message"), "")
}

$("ed-new").addEventListener("click", () => openEditor(null))
$("ed-use").addEventListener("click", () => {
  loadShapes(`${$("ed-brand").value} ${$("ed-model").value}`.trim() || "ახალი თარგი", buildTemplate(editorParams()))
  $("save-brand").value = $("ed-brand").value
  $("save-model").value = $("ed-model").value
  $("save-kind").value = $("ed-kind").value
  showTab("cut")
})
$("ed-save").addEventListener("click", async () => {
  const msg = $("ed-message")
  const brand = $("ed-brand").value.trim()
  const model = $("ed-model").value.trim()
  if (!brand || !model) return say(msg, "შეიყვანე ბრენდი და მოდელი.", "error")
  const params = editorParams()
  if (!(params.width > 0 && params.height > 0)) return say(msg, "შეიყვანე სიგანე და სიმაღლე.", "error")
  try {
    const t = await api("/api/templates", {
      method: "POST",
      body: { id: editingId, brand, model, kind: $("ed-kind").value, notes: $("ed-notes").value, params, shapes: buildTemplate(params) },
    })
    editingId = t.id
    say(msg, `შენახულია სერვერზე: ${brand} ${model}`, "ok")
  } catch (err) {
    say(msg, `შენახვა ვერ მოხერხდა: ${errText(err)}`, "error")
  }
})

// ---------- settings ----------
const fillSettings = () => {
  $("set-overcut").value = settings.overcutMm
  $("set-roller").value = settings.rollerMarginMm ?? 8
  $("set-right").value = settings.rightMarginMm ?? 1
  $("set-off-back").value = settings.cutOffsetBackMm ?? 0
  $("set-off-left").value = settings.cutOffsetLeftMm ?? 0
  $("set-front").value = settings.frontMarginMm ?? 1
  $("set-units").value = settings.unitsPerMm
  $("set-swap").checked = settings.swapAxes
  $("set-invx").checked = settings.invertX
  $("set-invy").checked = settings.invertY
  $("paperw").value = settings.paperWidthMm
  $("paperh").value = settings.paperHeightMm
  $("center").checked = settings.centerOnSheet !== false
}

const readSettingsForm = () => ({
  overcutMm: +$("set-overcut").value,
  rollerMarginMm: +$("set-roller").value,
  rightMarginMm: +$("set-right").value,
  cutOffsetBackMm: +$("set-off-back").value || 0,
  cutOffsetLeftMm: +$("set-off-left").value || 0,
  frontMarginMm: +$("set-front").value,
  unitsPerMm: +$("set-units").value,
  swapAxes: $("set-swap").checked,
  invertX: $("set-invx").checked,
  invertY: $("set-invy").checked,
})

$("set-save").addEventListener("click", async () => {
  try {
    settings = await api("/api/settings", { method: "POST", body: readSettingsForm() })
    fillSettings()
    say($("set-message"), "შენახულია.", "ok")
  } catch (err) {
    say($("set-message"), errText(err), "error")
  }
})

$("orient").addEventListener("click", async () => {
  settings = await api("/api/settings", { method: "POST", body: readSettingsForm() })
  if (!confirm("ორიენტაციის ტესტი: L ფორმა, 30 მმ მარცხნივ და 10 მმ უკან, ლაზერის ჯვართან. გავგზავნო?")) return
  const L = [{ points: [[5, 15], [5, 5], [35, 5]], closed: false }]
  const msg = $("set-message")
  try {
    await api("/api/cut", { method: "POST", body: { job: buildJob(L, settings) } })
    say(msg, "გაიგზავნა. გრძელი ხაზი უნდა იყოს წინა კიდის გასწვრივ, ჯვრიდან მარცხნივ; მოკლე — უკან.", "ok")
  } catch (err) {
    say(msg, errText(err), "error")
  }
})

// ---------- start ----------
mountJog($("jog-cut"), (text, kind = "error") => say($("message"), text, kind))
api("/api/version").then((v) => ($("version").textContent = v.version ? `v${v.version}` : "")).catch(() => {})
api("/api/settings").then(async (s) => {
  settings = s
  fillSettings()
  drawCut()
  const st = await api("/api/session").catch(() => ({ signedIn: false }))
  if (st.signedIn) signedIn(st)
  else showLogin()
})
openEditor(null)
