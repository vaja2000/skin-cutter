// Orders tab: the b2skin site's production queue. Every skin a customer ordered (their own photo or
// a ready design) is one sheet: its print file comes from the server (300 dpi, the cut template's box
// + 2 mm, made to fit that template), it is printed with the laser mark like the print tab, cut from
// that mark with the same template, then marked "მზადაა". The template's outline never comes into
// this window: the server's pictures stand in for it, main.js puts it into the printed page.
import { mountJog } from "/jog.js"
import { api, apiBlob, apiBytes } from "/net.js"

const $ = (id) => document.getElementById(id)
const NS = "http://www.w3.org/2000/svg"
const fmt = (n) => (Math.round(n * 10) / 10).toString()
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const SHEETS = {
  s1218: { short: 120, long: 180 },
  a5: { short: 148, long: 210 },
  a4: { short: 210, long: 297 },
  a3: { short: 297, long: 420 },
}
const DEFAULT_ORIENT = { s1218: "wide", a5: "tall", a4: "tall", a3: "tall" }
const GAP = 2 // mm between the mark and the scheme
const PRINTER_MARGIN = 3
const BLEED = 2 // the print file has 2 mm around the template (server: PRINT_BLEED_MM)
const SHEET_KEY = "skin-cutter-orders-sheet"
const PRINTER_KEY = "skin-cutter-printer"

const KIND = { back_only: "მხოლოდ უკანა", full_wrap: "სრული შეფუთვა" }
const STATUS = { queued: "რიგში", printed: "დაბეჭდილი", cut: "გაჭრილი", done: "მზადაა" }
const PROBLEM = {
  no_mockup: "მოდელს ამ დაფარვის მოკაპი არ აქვს",
  no_cutter_model: "მოდელი საჭრელის აპში არ არის მიბმული",
  no_template: "მოდელს საჭირო თარგი არ აქვს",
  not_calibrated: "ჭრა დაკალიბრებული არ არის (საიტის ადმინი → მოწყობილობები → მოკაპები)",
}

const st = {
  view: "open",
  jobs: [],
  job: null,
  settings: {},
  preview: null, // { id, url } small picture of the print file
  pic: null, // the server's mask + outline for the current placement
}

const say = (text, kind = "") => {
  const el = $("or-message")
  el.textContent = text
  el.className = `message ${kind}`
}

// ---------- sheet geometry (as the print tab) ----------

const sheet = () => {
  const s = SHEETS[$("or-sheet").value] || SHEETS.s1218
  return $("or-orient").value === "wide" ? { w: s.long, h: s.short } : { w: s.short, h: s.long }
}
const markRight = () => Math.max(3, +(st.settings.markRightMm ?? 32) || 32)
const markFront = () => Math.max(3, +(st.settings.markFrontMm ?? 6) || 6)
const rollerMargin = () => Math.max(0, +(st.settings.rollerMarginMm ?? 8) || 0)
const mark = () => {
  const s = sheet()
  return { x: s.w - markRight(), y: s.h - markFront() }
}
const room = (s) => ({ w: s.w - markRight() - GAP - PRINTER_MARGIN, h: s.h - markFront() - GAP - rollerMargin() })
const tpl = () => (st.job && st.job.template) || null
const rotation = () => +$("or-rotate").value
const turned = (t) => (rotation() % 180 ? { w: t.height, h: t.width } : { w: t.width, h: t.height })

const placement = () => {
  const m = mark()
  return { mode: "print", rotate: rotation(), mark_x: m.x, mark_y: m.y, gap: GAP }
}

const box = () => {
  const t = tpl()
  if (!t) return null
  const b = turned(t)
  const m = mark()
  return { x0: m.x - GAP - b.w, y0: m.y - GAP - b.h, w: b.w, h: b.h }
}

const problems = (b) => {
  if (!b) return []
  const out = []
  if (b.x0 < PRINTER_MARGIN) out.push("ფურცლის სიგანეში არ ეტევა")
  if (b.y0 < rollerMargin()) out.push("ფურცლის სიგრძეში არ ეტევა")
  if (out.length) out.push("სცადე სხვა შემობრუნება ან უფრო დიდი ქაღალდი")
  return out
}

// the sheet's usual direction first, the scheme upright first, then sideways, then the other direction
const fitOn = (key, keepOrient) => {
  const t = tpl()
  const s = SHEETS[key]
  const preferred = keepOrient ? $("or-orient").value : DEFAULT_ORIENT[key] || "wide"
  const orients = keepOrient ? [preferred] : [preferred, preferred === "wide" ? "tall" : "wide"]
  for (const o of orients) {
    const r = room(o === "wide" ? { w: s.long, h: s.short } : { w: s.short, h: s.long })
    for (const [rot, w, h] of [["0", t.width, t.height], ["270", t.height, t.width]]) {
      if (w <= r.w && h <= r.h) return { orient: o, rot }
    }
  }
  return null
}

// a skin that does not fit the chosen paper goes on the next bigger size (a full wrap needs A5)
const autoRotate = (keepOrient = false) => {
  if (!tpl()) return
  const keys = Object.keys(SHEETS)
  // from the paper chosen by hand (the next skin may fit the smaller one again)
  const chosen = keepOrient ? $("or-sheet").value : localStorage.getItem(SHEET_KEY) || $("or-sheet").value
  const start = Math.max(0, keys.indexOf(chosen))
  if (!keepOrient && $("or-sheet").value !== keys[start]) {
    $("or-sheet").value = keys[start]
    fillOrient()
  }
  for (const key of keepOrient ? [keys[start]] : keys.slice(start)) {
    const fit = fitOn(key, keepOrient)
    if (!fit) continue
    if (key !== $("or-sheet").value) {
      $("or-sheet").value = key
      fillOrient()
      say(`ამ სკინს ${$("or-sheet").selectedOptions[0].textContent} სჭირდება — ქაღალდი შეიცვალა.`)
    }
    $("or-orient").value = fit.orient
    $("or-rotate").value = fit.rot
    return
  }
  $("or-rotate").value = "0"
}

const fillOrient = () => {
  const key = $("or-sheet").value
  const s = SHEETS[key]
  $("or-orient").innerHTML = `<option value="wide">${s.long / 10} სმ მხარე განივად</option><option value="tall">${s.short / 10} სმ მხარე განივად (ვერტიკალურად)</option>`
  $("or-orient").value = DEFAULT_ORIENT[key] || "wide"
}

// ---------- drawing ----------

// the print file, its own sides, turned with the template around the box centre
const photoMarkup = (href) => {
  const t = tpl()
  const b = box()
  const w = t.width + 2 * BLEED
  const h = t.height + 2 * BLEED
  return `<image href="${href}" x="${(-w / 2).toFixed(3)}" y="${(-h / 2).toFixed(3)}" width="${w.toFixed(3)}" height="${h.toFixed(3)}" preserveAspectRatio="none" transform="translate(${(b.x0 + b.w / 2).toFixed(3)} ${(b.y0 + b.h / 2).toFixed(3)}) rotate(${rotation()})"/>`
}

const markMarkup = () => {
  const m = mark()
  const a = 5
  return `<g stroke="#000" stroke-width="0.25" fill="none">
    <line x1="${m.x - a}" y1="${m.y}" x2="${m.x + a}" y2="${m.y}"/>
    <line x1="${m.x}" y1="${m.y - a}" x2="${m.x}" y2="${m.y + a}"/>
    <circle cx="${m.x}" cy="${m.y}" r="1.5"/>
  </g>`
}

const picImage = (png) => {
  const i = st.pic.image
  return `<image href="data:image/png;base64,${png}" x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" preserveAspectRatio="none"/>`
}

const label = (j) => `#${j.order_display_id} · ${j.model_name || j.title}${j.units > 1 ? ` (${j.unit}/${j.units})` : ""}`

const sheetSvg = ({ forPrint }) => {
  const s = sheet()
  let body = ""
  if (tpl()) {
    if (forPrint) {
      body += `<defs><mask id="skin" maskUnits="userSpaceOnUse" x="0" y="0" width="${s.w}" height="${s.h}"><path d="__SCHEME__" fill="#fff" fill-rule="evenodd" stroke="#fff" stroke-width="${2 * BLEED}" stroke-linejoin="round"/></mask></defs><g mask="url(#skin)">${photoMarkup("__PHOTO__")}</g>`
    } else if (st.pic && st.preview && st.preview.id === st.job.id) {
      body += `<defs><mask id="or-skin" maskUnits="userSpaceOnUse" x="0" y="0" width="${s.w}" height="${s.h}">${picImage(st.pic.mask)}</mask></defs><g mask="url(#or-skin)">${photoMarkup(st.preview.url)}</g>${picImage(st.pic.outline)}`
    }
  }
  body += markMarkup()
  if (forPrint) {
    body += `<text x="${s.w / 2}" y="5" font-size="2.5" fill="#999" text-anchor="middle" font-family="sans-serif">${esc(label(st.job))} · ↑ ეს კიდე შედის აპარატში პირველი · ლაზერის ჯვარი — ნიშნულზე</text>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}" width="${s.w}mm" height="${s.h}mm">${body}</svg>`
}

const draw = () => {
  const s = sheet()
  const pad = 6
  $("or-preview").innerHTML = st.job
    ? `<svg xmlns="${NS}" viewBox="${-pad} ${-pad} ${s.w + 2 * pad} ${s.h + 2 * pad + 6}">
    <rect x="0" y="0" width="${s.w}" height="${s.h}" fill="#fff" stroke="#bbb" stroke-width="0.4"/>
    <rect x="0" y="0" width="${s.w}" height="${rollerMargin()}" fill="rgba(0,0,0,.04)"/>
    ${sheetSvg({ forPrint: false }).replace(/^<svg[^>]*>|<\/svg>$/g, "")}
    <text x="${s.w / 2}" y="${s.h + 5}" font-size="3.5" fill="#888" text-anchor="middle">წინა მხარე (ლაზერი)</text>
  </svg>`
    : `<p class="empty">აირჩიე შეკვეთა სიიდან.</p>`
  const j = st.job
  const b = box()
  const prob = problems(b)
  const info = []
  if (j) {
    info.push(`<b>${esc(label(j))}</b>`, KIND[j.kind] || j.kind)
    if (j.material) info.push(`მასალა: <b>${esc(j.material)}</b>`)
    info.push(STATUS[j.status] || j.status)
    if (b) info.push(`სქემა ${fmt(b.w)} × ${fmt(b.h)} მმ`)
    if (j.problem) info.push(`<b class="warn">${esc(PROBLEM[j.problem] || j.problem)}</b>`)
  }
  if (prob.length) info.push(`<b class="warn">${prob.join("; ")}</b>`)
  $("or-info").innerHTML = info.join(" · ")
  const open = st.view === "open"
  $("or-print").disabled = !open || !b || prob.length > 0
  $("or-cut").disabled = !open || !b || prob.length > 0
  $("or-ready").disabled = !j
  $("or-ready").lastChild.textContent = open ? "მზადაა" : "რიგში დაბრუნება"
  loadPic()
}

// the server's picture (mask + cut line) for this template, sheet and mark
let picTimer = null
const loadPic = () => {
  clearTimeout(picTimer)
  const t = tpl()
  if (!t) return
  const body = { placement: placement(), bleed: BLEED }
  const key = JSON.stringify([t.id, body])
  if (st.pic && st.pic.key === key) return
  picTimer = setTimeout(async () => {
    try {
      const r = await api(`/api/templates/${t.id}/render`, { method: "POST", body })
      const now = tpl()
      if (!now || JSON.stringify([now.id, { placement: placement(), bleed: BLEED }]) !== key) return
      st.pic = { key, mask: r.mask, outline: r.outline, image: r.image }
      draw()
    } catch (err) {
      say(err.message === "signed_out" ? "სესია დასრულდა — შედით ხელახლა." : "სქემის სურათი ვერ ჩაიტვირთა.", "error")
    }
  }, 150)
}

const loadPreview = async (job) => {
  if (!job.template || (st.preview && st.preview.id === job.id)) return
  try {
    const url = await apiBlob(`/api/orders/${job.id}/print?preview=1`)
    if (!st.job || st.job.id !== job.id) return URL.revokeObjectURL(url)
    if (st.preview) URL.revokeObjectURL(st.preview.url)
    st.preview = { id: job.id, url }
    draw()
  } catch (err) {
    say(`დიზაინი ვერ ჩაიტვირთა (${err.message}).`, "error")
  }
}

// ---------- list ----------

const renderList = () => {
  const host = $("or-list")
  if (!st.jobs.length) {
    host.innerHTML = `<p class="muted small">${st.view === "open" ? "დასამზადებელი არაფერია." : "ჯერ არაფერი."}</p>`
    return
  }
  host.innerHTML = st.jobs
    .map(
      (j) => `<button class="or-item${st.job && st.job.id === j.id ? " on" : ""}${j.problem ? " bad" : ""}" data-id="${j.id}">
        <span class="or-title">${esc(label(j))}</span>
        <span class="or-meta"><span class="badge">${KIND[j.kind] || j.kind}</span>${j.material ? `<span class="badge">${esc(j.material)}</span>` : ""}<span class="badge st-${j.status}">${STATUS[j.status] || j.status}</span>${j.problem ? `<span class="warn small">ვერ იბეჭდება</span>` : ""}</span>
      </button>`
    )
    .join("")
}

const updateCount = (n) => {
  const el = $("or-count")
  el.hidden = !n
  el.textContent = n ? String(n) : ""
}

const loadList = async ({ quiet = false } = {}) => {
  try {
    const r = await api(`/api/orders?status=${st.view}`)
    st.jobs = r.jobs || []
    if (st.view === "open") updateCount(st.jobs.length)
    const keep = st.job && st.jobs.find((j) => j.id === st.job.id)
    choose(keep ? keep.id : st.jobs[0] ? st.jobs[0].id : null, { keepSheet: !!keep })
  } catch (err) {
    if (!quiet) say(err.message === "signed_out" ? "სესია დასრულდა — შედით ხელახლა." : "შეკვეთები ვერ ჩაიტვირთა.", "error")
  }
}

const choose = (id, { keepSheet = false } = {}) => {
  const prev = st.job && st.job.template && st.job.template.id
  st.job = st.jobs.find((j) => j.id === id) || null
  if (st.job && (!keepSheet || prev !== (st.job.template && st.job.template.id))) {
    st.pic = null
    autoRotate()
  }
  renderList()
  draw()
  if (st.job) loadPreview(st.job)
}

$("or-list").addEventListener("click", (e) => {
  const b = e.target.closest(".or-item")
  if (b) {
    say("")
    choose(b.dataset.id)
  }
})
for (const [id, view] of [["or-open", "open"], ["or-done", "done"]]) {
  $(id).addEventListener("click", () => {
    st.view = view
    $("or-open").classList.toggle("on", view === "open")
    $("or-done").classList.toggle("on", view === "done")
    st.job = null
    say("")
    loadList()
  })
}
$("or-refresh").addEventListener("click", () => loadList())

// ---------- controls ----------

$("or-sheet").addEventListener("change", () => {
  localStorage.setItem(SHEET_KEY, $("or-sheet").value)
  fillOrient()
  autoRotate()
  draw()
})
$("or-orient").addEventListener("change", () => {
  autoRotate(true)
  draw()
})
$("or-rotate").addEventListener("change", draw)
$("or-printer").addEventListener("change", (e) => localStorage.setItem(PRINTER_KEY, e.target.value))

const loadPrinters = async () => {
  const sel = $("or-printer")
  if (!window.skinCutter) {
    sel.innerHTML = `<option value="">მხოლოდ დესკტოპ აპში</option>`
    sel.disabled = true
    return
  }
  const list = await window.skinCutter.printers().catch(() => [])
  const saved = localStorage.getItem(PRINTER_KEY)
  const pick = list.find((p) => p.name === saved) || list.find((p) => /L18050|epson/i.test(p.name)) || list.find((p) => p.isDefault) || list[0]
  sel.innerHTML = list.map((p) => `<option value="${esc(p.name)}">${esc(p.displayName)}${p.isDefault ? " (ნაგულისხმევი)" : ""}</option>`).join("")
  if (pick) sel.value = pick.name
}

const setStatus = async (job, status) => {
  await api(`/api/orders/${job.id}/status`, { method: "POST", body: { status } })
  job.status = status
}

// ---------- print / cut / ready ----------

$("or-print").addEventListener("click", async () => {
  const job = st.job
  if (!job || !tpl()) return
  if (!window.skinCutter) return say("ბეჭდვა მუშაობს მხოლოდ დესკტოპ აპში (Skin Cutter).", "error")
  const deviceName = $("or-printer").value
  if (!deviceName) return say("აირჩიე პრინტერი.", "error")
  if (job.status !== "queued" && !confirm(`ეს სკინი უკვე „${STATUS[job.status]}“-ა. ხელახლა დაიბეჭდოს?`)) return
  $("or-print").disabled = true
  try {
    say("ბეჭდვის ფაილი იტვირთება…")
    const bytes = await apiBytes(`/api/orders/${job.id}/print`)
    if (st.job !== job) return
    const s = sheet()
    say(`იბეჭდება: ${deviceName}…`)
    const r = await window.skinCutter.printSheet({
      svg: sheetSvg({ forPrint: true }),
      scheme: { id: tpl().id, placement: placement() },
      widthMm: s.w,
      heightMm: s.h,
      image: { bytes, ext: "jpg" },
      deviceName,
      copies: 1,
      showDialog: false,
    })
    if (!r.ok) {
      const why = { virtual_printer: "ფაილში ბეჭდვა (PDF / XPS) არ შეიძლება — აირჩიე ნამდვილი პრინტერი", choose_printer: "აირჩიე პრინტერი" }[r.reason] || r.reason
      return say(`ბეჭდვა არ შედგა${why ? ` (${why})` : ""}.`, "error")
    }
    if (job.status === "queued") await setStatus(job, "printed")
    renderList()
    say("გაიგზავნა პრინტერზე. ფურცელი ჩადე ჭრის აპარატში, ლაზერის ჯვარი — ნიშნულზე, მერე „ჭრა ნიშნულიდან“.", "ok")
  } catch (err) {
    say(`ბეჭდვა ვერ მოხერხდა: ${err.message}`, "error")
  } finally {
    draw()
  }
})

$("or-cut").addEventListener("click", async () => {
  const job = st.job
  if (!job || !tpl()) return
  if (!confirm("ლაზერის ჯვარი ზუსტად ნიშნულზეა? დანა ჩაეშვება და დაბეჭდილ კონტურზე ამოჭრის.")) return
  try {
    say("ჭრა: იგზავნება…")
    const r = await api(`/api/templates/${tpl().id}/cut`, { method: "POST", body: { placement: placement() } })
    if (job.status === "queued" || job.status === "printed") await setStatus(job, "cut")
    renderList()
    draw()
    say(`ჭრა: გაიგზავნა (${r.bytes} ბაიტი). მზა სკინზე დააჭირე „მზადაა“.`, "ok")
  } catch (err) {
    say(`ჭრა ვერ მოხერხდა: ${err.message}`, "error")
  }
})

$("or-ready").addEventListener("click", async () => {
  const job = st.job
  if (!job) return
  const back = st.view !== "open"
  if (!confirm(back ? `${label(job)} — დაბრუნდეს რიგში (ხელახლა დასამზადებლად)?` : `${label(job)} — მზადაა?`)) return
  try {
    await setStatus(job, back ? "queued" : "done")
    say(back ? "დაბრუნდა რიგში." : `${label(job)} — მზადაა.`, "ok")
    st.job = null
    await loadList()
  } catch (err) {
    say(`ვერ შეიცვალა: ${err.message}`, "error")
  }
})

// ---------- start ----------

mountJog($("jog-orders"), (text, kind = "error") => say(text, kind))

export const openOrdersTab = async () => {
  try {
    st.settings = await api("/api/settings")
  } catch {
    say("სერვერთან კავშირი ვერ მოხერხდა.", "error")
  }
  if (!$("or-orient").options.length) {
    const saved = localStorage.getItem(SHEET_KEY)
    if (saved && SHEETS[saved]) $("or-sheet").value = saved
    fillOrient()
  }
  if (!$("or-printer").options.length) loadPrinters()
  await loadList()
}

// the number of skins to make on the tab, every few minutes while signed in
export const refreshOrdersCount = async () => {
  try {
    const r = await api("/api/orders?status=open")
    updateCount((r.jobs || []).length)
  } catch {
    updateCount(0)
  }
}
