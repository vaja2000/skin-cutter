// Print tab: sheet size -> scheme -> photo -> print with a laser mark -> cut from that mark.
// Page coordinates are millimetres on the sheet as it lies in the cutter, seen from above:
// x to the right, y towards the front. The laser mark sits near the front-right corner and is
// the origin of the cut, so printer feed offsets do not matter.
// The schemes are templates on the b2skin server: this tab shows the server's picture of the scheme,
// the printed page gets its outline in the desktop shell (main.js) and the cut job goes from the
// local server straight to the cutter, so the outline never comes into this window.
import { mountJog } from "/jog.js"
import { api } from "/net.js"

const $ = (id) => document.getElementById(id)
const NS = "http://www.w3.org/2000/svg"
const fmt = (n) => (Math.round(n * 10) / 10).toString()

const SHEETS = {
  s1218: { label: "12 × 18 სმ", short: 120, long: 180 },
  a5: { label: "A5 — A4-ის ნახევარი (14.8 × 21 სმ)", short: 148, long: 210 },
  a4: { label: "A4 (21 × 29.7 სმ)", short: 210, long: 297 },
  a3: { label: "A3 (29.7 × 42 სმ)", short: 297, long: 420 },
}
const MARK_FROM_EDGE = 6 // mm from the right and the front edge, inside every printer's margin
const GAP = 2 // mm between the mark and the scheme
const PRINTER_MARGIN = 3 // warn when something is printed closer than this to an edge

const st = {
  templates: [],
  template: null,
  settings: {},
  image: null, // { url, file, natW, natH, ext, cx, cy, w, rot }
  drag: null,
  pic: null, // the server's picture of the scheme: { key, mask, outline, image: { x, y, w, h } }
}

const say = (text, kind = "") => {
  const el = $("pr-message")
  el.textContent = text
  el.className = `message ${kind}`
}

// ---------- sheet and scheme geometry ----------

const sheet = () => {
  const s = SHEETS[$("pr-sheet").value] || SHEETS.s1218
  // "wide": the long side goes across the cutter (like the Daqin app with 12 x 18 sheets)
  return $("pr-orient").value === "wide" ? { w: s.long, h: s.short } : { w: s.short, h: s.long }
}

// the laser cannot reach the sheet's right edge when the sheet lies against the right-hand wall,
// so the mark's distance from the right edge comes from the settings (B158: 32 mm)
const markRight = () => Math.max(3, +(st.settings.markRightMm ?? 32) || 32)
const markFront = () => Math.max(3, +(st.settings.markFrontMm ?? MARK_FROM_EDGE) || MARK_FROM_EDGE)

const mark = () => {
  const s = sheet()
  return { x: s.w - markRight(), y: s.h - markFront() }
}

const rollerMargin = () => Math.max(0, +(st.settings.rollerMarginMm ?? 8) || 0)

const room = (s) => ({ w: s.w - markRight() - GAP - PRINTER_MARGIN, h: s.h - markFront() - GAP - rollerMargin() })

// size of the scheme as turned (the template's own size comes with the library)
const turnedSize = (t, rot) => (+rot % 180 ? { w: t.h, h: t.w } : { w: t.w, h: t.h })

// where the scheme goes on the server ("print" placement): right and front edges next to the mark
const placement = () => {
  const m = mark()
  return { mode: "print", rotate: +$("pr-rotate").value, mark_x: m.x, mark_y: m.y, gap: GAP }
}

// the scheme's box in page coordinates
const schemeOnPage = () => {
  if (!st.template) return null
  const b = turnedSize(st.template, $("pr-rotate").value)
  const m = mark()
  return { box: { x0: m.x - GAP - b.w, y0: m.y - GAP - b.h, w: b.w, h: b.h } }
}

// the server's picture (mask + cut line) for the current scheme, sheet, mark and bleed
let picTimer = null
const loadPic = () => {
  clearTimeout(picTimer)
  if (!st.template) return
  const bleed = Math.max(0, +$("pr-bleed").value || 0)
  const body = { placement: placement(), bleed }
  const key = JSON.stringify([st.template.id, body])
  if (st.pic && st.pic.key === key) return
  picTimer = setTimeout(async () => {
    try {
      const r = await api(`/api/templates/${st.template.id}/render`, { method: "POST", body })
      if (JSON.stringify([st.template && st.template.id, { placement: placement(), bleed: Math.max(0, +$("pr-bleed").value || 0) }]) !== key) return
      st.pic = { key, mask: r.mask, outline: r.outline, image: r.image }
      draw()
    } catch (err) {
      say(err.message === "signed_out" ? "სესია დასრულდა — შედით ხელახლა." : "სქემის სურათი ვერ ჩაიტვირთა.", "error")
    }
  }, 150)
}

// pick how the sheet goes in and how the scheme is turned so that it fits:
// the sheet's usual direction first (A4 / A3 upright, 12 x 18 wide), the scheme upright first,
// then sideways (top to the left), then the other sheet direction
const autoRotate = (keepOrient = false) => {
  if (!st.template) return
  const b = st.template
  const key = $("pr-sheet").value
  const s = SHEETS[key] || SHEETS.s1218
  const preferred = keepOrient ? $("pr-orient").value : DEFAULT_ORIENT[key] || "wide"
  const orients = keepOrient ? [preferred] : [preferred, preferred === "wide" ? "tall" : "wide"]
  for (const o of orients) {
    const r = room(o === "wide" ? { w: s.long, h: s.short } : { w: s.short, h: s.long })
    for (const [rot, w, h] of [["0", b.w, b.h], ["270", b.h, b.w]]) {
      if (w <= r.w && h <= r.h) {
        $("pr-orient").value = o
        $("pr-rotate").value = rot
        return
      }
    }
  }
  $("pr-orient").value = preferred
  $("pr-rotate").value = "0"
}

const problems = (sc) => {
  if (!sc) return []
  const out = []
  if (sc.box.x0 < PRINTER_MARGIN) out.push("ფურცლის სიგანეში არ ეტევა (პრინტერი კიდემდე ვერ ბეჭდავს)")
  if (sc.box.y0 < rollerMargin()) out.push(`ფურცლის სიგრძეში არ ეტევა (უკანა ბოლოში გორგოლაჭებს ${fmt(rollerMargin())} მმ უნდა დარჩეს)`)
  if (out.length) out.push("სცადე სხვა შემობრუნება ან უფრო დიდი ქაღალდი (A4)")
  return out
}

// ---------- drawing ----------

const imageMarkup = (href) => {
  const im = st.image
  if (!im) return ""
  const h = (im.w * im.natH) / im.natW
  return `<image href="${href}" x="${(-im.w / 2).toFixed(3)}" y="${(-h / 2).toFixed(3)}" width="${im.w.toFixed(3)}" height="${h.toFixed(3)}" preserveAspectRatio="none" transform="translate(${im.cx.toFixed(3)} ${im.cy.toFixed(3)}) rotate(${im.rot})"/>`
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

// the whole sheet as SVG in millimetres; for printing the photo href and the scheme's outline are
// placeholders (main.js fills them in), on screen the server's pictures stand in for the outline
const picImage = (png) => {
  const i = st.pic.image
  return `<image href="data:image/png;base64,${png}" x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" preserveAspectRatio="none"/>`
}
const sheetSvg = ({ forPrint }) => {
  const s = sheet()
  const sc = schemeOnPage()
  const bleed = Math.max(0, +$("pr-bleed").value || 0)
  const outlineLine = $("pr-outline").checked
  const href = forPrint ? "__PHOTO__" : st.image ? st.image.url : ""
  const pic = !forPrint && st.pic ? st.pic : null
  let body = ""
  if (sc && st.image && (forPrint || pic)) {
    const maskShape = forPrint
      ? `<path d="__SCHEME__" fill="#fff" fill-rule="evenodd" stroke="#fff" stroke-width="${2 * bleed}" stroke-linejoin="round"/>`
      : picImage(pic.mask)
    body += `<defs><mask id="skin" maskUnits="userSpaceOnUse" x="0" y="0" width="${s.w}" height="${s.h}">${maskShape}</mask></defs><g mask="url(#skin)">${imageMarkup(href)}</g>`
  }
  if (sc && forPrint && outlineLine) {
    body += `<path d="__SCHEME__" fill="none" stroke="#999" stroke-width="0.1"/>`
  }
  if (sc && pic) body += picImage(pic.outline)
  body += markMarkup()
  if (forPrint) {
    body += `<text x="${s.w / 2}" y="5" font-size="2.5" fill="#999" text-anchor="middle" font-family="sans-serif">↑ ეს კიდე შედის აპარატში პირველი · ლაზერის ჯვარი — ნიშნულზე (წინა მარჯვენა კუთხე)</text>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}" width="${s.w}mm" height="${s.h}mm">${body}</svg>`
}

const draw = () => {
  const s = sheet()
  const host = $("pr-preview")
  const pad = 6
  host.innerHTML = `<svg xmlns="${NS}" id="pr-svg" viewBox="${-pad} ${-pad} ${s.w + 2 * pad} ${s.h + 2 * pad + 6}">
    <rect x="0" y="0" width="${s.w}" height="${s.h}" fill="#fff" stroke="#bbb" stroke-width="0.4"/>
    <rect x="0" y="0" width="${s.w}" height="${rollerMargin()}" fill="rgba(0,0,0,.04)"/>
    <rect x="${s.w - Math.max(0, markRight() - 2)}" y="0" width="${Math.max(0, markRight() - 2)}" height="${s.h}" fill="rgba(229,57,53,.06)"/>
    ${sheetSvg({ forPrint: false }).replace(/^<svg[^>]*>|<\/svg>$/g, "")}
    <text x="${s.w / 2}" y="${s.h + 5}" font-size="3.5" fill="#888" text-anchor="middle">წინა მხარე (ლაზერი)</text>
  </svg>`
  const sc = schemeOnPage()
  const info = []
  if (sc) info.push(`სქემა ${fmt(sc.box.w)} × ${fmt(sc.box.h)} მმ`)
  if (st.image) {
    const dpi = (st.image.natW / st.image.w) * 25.4
    const cls = dpi >= 250 ? "ok-text" : dpi >= 150 ? "mid-text" : "warn"
    info.push(`ფოტო ${st.image.natW} × ${st.image.natH} px · <b class="${cls}">${Math.round(dpi)} dpi</b>`)
  }
  const prob = problems(sc)
  $("pr-info").innerHTML = info.join(" · ") + (prob.length ? ` · <b class="warn">${prob.join("; ")}</b>` : "")
  $("pr-print").disabled = !sc || !st.image || prob.length > 0
  $("pr-cut").disabled = !sc || prob.length > 0
  loadPic()
}

// ---------- photo ----------

const coverScheme = () => {
  const sc = schemeOnPage()
  const im = st.image
  if (!sc || !im) return
  const bleed = Math.max(0, +$("pr-bleed").value || 0)
  const needW = sc.box.w + 2 * bleed + 1
  const needH = sc.box.h + 2 * bleed + 1
  const turned = im.rot % 180 !== 0
  const ratio = im.natH / im.natW
  // width of the photo (before rotation) that covers the scheme box
  im.w = turned ? Math.max(needH, needW / ratio) : Math.max(needW, needH / ratio)
  im.cx = sc.box.x0 + sc.box.w / 2
  im.cy = sc.box.y0 + sc.box.h / 2
  $("pr-size").value = fmt(im.w)
}

$("pr-file").addEventListener("change", (e) => {
  const file = e.target.files[0]
  e.target.value = ""
  if (!file) return
  const url = URL.createObjectURL(file)
  const img = new Image()
  img.onload = () => {
    if (st.image) URL.revokeObjectURL(st.image.url)
    st.image = { url, file, natW: img.naturalWidth, natH: img.naturalHeight, ext: (file.name.split(".").pop() || "png").toLowerCase(), cx: 0, cy: 0, w: 50, rot: 0 }
    $("pr-file-info").textContent = `${file.name} — ${img.naturalWidth} × ${img.naturalHeight} px (ორიგინალი იბეჭდება, შეკუმშვის გარეშე)`
    coverScheme()
    draw()
  }
  img.onerror = () => say("ფოტო ვერ გაიხსნა.", "error")
  img.src = url
})

$("pr-size").addEventListener("input", () => {
  if (!st.image) return
  const v = +$("pr-size").value
  if (v > 1) st.image.w = v
  draw()
})
$("pr-cover").addEventListener("click", () => {
  coverScheme()
  draw()
})
$("pr-turn").addEventListener("click", () => {
  if (!st.image) return
  st.image.rot = (st.image.rot + 90) % 360
  coverScheme()
  draw()
})
for (const [id, factor] of [["pr-zoom-in", 1.05], ["pr-zoom-out", 1 / 1.05]]) {
  $(id).addEventListener("click", () => {
    if (!st.image) return
    st.image.w *= factor
    $("pr-size").value = fmt(st.image.w)
    draw()
  })
}

// drag the photo on the preview
const toSheet = (evt) => {
  const svg = $("pr-svg")
  const p = svg.createSVGPoint()
  p.x = evt.clientX
  p.y = evt.clientY
  return p.matrixTransform(svg.getScreenCTM().inverse())
}
$("pr-preview").addEventListener("pointerdown", (e) => {
  if (!st.image || !$("pr-svg")) return
  const p = toSheet(e)
  st.drag = { x: p.x, y: p.y, cx: st.image.cx, cy: st.image.cy }
  $("pr-preview").setPointerCapture(e.pointerId)
})
$("pr-preview").addEventListener("pointermove", (e) => {
  if (!st.drag) return
  const p = toSheet(e)
  st.image.cx = st.drag.cx + (p.x - st.drag.x)
  st.image.cy = st.drag.cy + (p.y - st.drag.y)
  draw()
})
$("pr-preview").addEventListener("pointerup", () => (st.drag = null))
$("pr-preview").addEventListener("wheel", (e) => {
  if (!st.image) return
  e.preventDefault()
  st.image.w *= e.deltaY < 0 ? 1.02 : 1 / 1.02
  $("pr-size").value = fmt(st.image.w)
  draw()
}, { passive: false })

// ---------- sheet / scheme controls ----------

// 12 x 18 goes in with the long side across (phones lie sideways, as in the Daqin app);
// A4 and A3 go in upright (short side across) and phones are printed and cut upright
const DEFAULT_ORIENT = { s1218: "wide", a5: "tall", a4: "tall", a3: "tall" }

const fillOrient = () => {
  const key = $("pr-sheet").value
  const s = SHEETS[key]
  $("pr-orient").innerHTML = `<option value="wide">${s.long / 10} სმ მხარე განივად</option><option value="tall">${s.short / 10} სმ მხარე განივად (ვერტიკალურად)</option>`
  $("pr-orient").value = DEFAULT_ORIENT[key] || "wide"
}

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const fillTemplates = () => {
  const q = $("pr-search").value.trim().toLowerCase()
  const list = st.templates.filter((t) => `${t.brand} ${t.model}`.toLowerCase().includes(q))
  $("pr-template").innerHTML = list.length
    ? list.map((t) => `<option value="${t.id}">${escHtml(t.brand)} ${escHtml(t.model)}</option>`).join("")
    : `<option value="">— ვერაფერი მოიძებნა —</option>`
  if (!st.template || !list.some((t) => t.id === st.template.id)) chooseTemplate(list[0] ? list[0].id : "")
  else $("pr-template").value = st.template.id
}

const chooseTemplate = (id) => {
  st.template = st.templates.find((t) => t.id === id) || null
  st.pic = null
  autoRotate()
  if (st.image) coverScheme()
  draw()
}

$("pr-sheet").addEventListener("change", () => {
  fillOrient()
  autoRotate()
  if (st.image) coverScheme()
  draw()
})
$("pr-orient").addEventListener("change", () => {
  autoRotate(true)
  if (st.image) coverScheme()
  draw()
})
$("pr-search").addEventListener("input", fillTemplates)
$("pr-template").addEventListener("change", (e) => chooseTemplate(e.target.value))
$("pr-rotate").addEventListener("change", () => {
  if (st.image) coverScheme()
  draw()
})
$("pr-bleed").addEventListener("input", draw)
for (const [id, key] of [["pr-mark-right", "markRightMm"], ["pr-mark-front", "markFrontMm"]]) {
  $(id).addEventListener("change", async (e) => {
    const v = +e.target.value
    if (!(v >= 3)) return
    st.settings = await api("/api/settings", { method: "POST", body: { [key]: v } })
    autoRotate()
    if (st.image) coverScheme()
    draw()
  })
}
$("pr-outline").addEventListener("change", draw)

// ---------- print / pdf / cut ----------

const printJob = async () => {
  const s = sheet()
  return {
    svg: sheetSvg({ forPrint: true }),
    // which template's outline main.js puts into the page (from the server, for this print only)
    scheme: st.template ? { id: st.template.id, placement: placement() } : null,
    widthMm: s.w,
    heightMm: s.h,
    image: st.image ? { bytes: await st.image.file.arrayBuffer(), ext: st.image.ext } : null,
    deviceName: $("pr-printer").value || "",
    copies: +$("pr-copies").value || 1,
    // the Windows dialog could send the sheet to "Microsoft Print to PDF": not with a template
    showDialog: false,
  }
}

// printer choice is remembered on this computer
const PRINTER_KEY = "skin-cutter-printer"

const loadPrinters = async () => {
  const sel = $("pr-printer")
  if (!window.skinCutter) {
    sel.innerHTML = `<option value="">მხოლოდ დესკტოპ აპში</option>`
    sel.disabled = true
    $("pr-prefs").disabled = true
    return
  }
  const list = await window.skinCutter.printers().catch(() => [])
  const saved = localStorage.getItem(PRINTER_KEY)
  const pick = list.find((p) => p.name === saved) || list.find((p) => /L18050|epson/i.test(p.name)) || list.find((p) => p.isDefault) || list[0]
  sel.innerHTML = list.map((p) => `<option value="${p.name.replace(/"/g, "&quot;")}">${p.displayName}${p.isDefault ? " (ნაგულისხმევი)" : ""}</option>`).join("")
  if (pick) sel.value = pick.name
}

$("pr-printer").addEventListener("change", (e) => localStorage.setItem(PRINTER_KEY, e.target.value))

$("pr-prefs").addEventListener("click", async () => {
  const name = $("pr-printer").value
  if (!name || !window.skinCutter) return
  const r = await window.skinCutter.printerPreferences(name)
  say(r.ok ? "გაიხსნა პრინტერის პარამეტრები (Epson-ის ფანჯარა). შეინახე „OK“-ით — შემდეგი ბეჭდვები ამ პარამეტრებით წავა." : "პრინტერის პარამეტრები ვერ გაიხსნა.", r.ok ? "ok" : "error")
})

$("pr-print").addEventListener("click", async () => {
  if (!window.skinCutter) return say("ბეჭდვა მუშაობს მხოლოდ დესკტოპ აპში (Skin Cutter).", "error")
  const job = await printJob()
  if (!job.deviceName) return say("აირჩიე პრინტერი.", "error")
  say(`იბეჭდება: ${job.deviceName}…`)
  try {
    const r = await window.skinCutter.printSheet(job)
    const why = { virtual_printer: "თარგით ფაილში ბეჭდვა (PDF / XPS) არ შეიძლება — აირჩიე ნამდვილი პრინტერი", choose_printer: "აირჩიე პრინტერი" }[r.reason] || r.reason
    say(r.ok ? "გაიგზავნა პრინტერზე. ფურცელი ჩადე ჭრის აპარატში, ლაზერის ჯვარი — ნიშნულზე, მერე „ჭრა ნიშნულიდან“." : `ბეჭდვა არ შედგა${why ? ` (${why})` : ""}.`, r.ok ? "ok" : "error")
  } catch (err) {
    say(`ბეჭდვა ვერ მოხერხდა: ${err.message}`, "error")
  }
})

$("pr-cut").addEventListener("click", async () => {
  const sc = schemeOnPage()
  if (!sc) return
  if (!confirm("ლაზერის ჯვარი ზუსტად ნიშნულზეა? დანა ჩაეშვება და დაბეჭდილ კონტურზე ამოჭრის.")) return
  try {
    say("ჭრა: იგზავნება…")
    // the server makes the job for this sheet's mark; it goes from the local server to the cutter
    const r = await api(`/api/templates/${st.template.id}/cut`, { method: "POST", body: { placement: placement() } })
    say(`ჭრა: გაიგზავნა (${r.bytes} ბაიტი).`, "ok")
  } catch (err) {
    say(`ჭრა ვერ მოხერხდა: ${err.message}`, "error")
  }
})

// ---------- start ----------

mountJog($("jog-print"), (text, kind = "error") => say(text, kind))

export const openPrintTab = async () => {
  try {
    st.settings = await api("/api/settings")
    st.templates = (await api("/api/library")).templates
  } catch {
    say("სერვერთან კავშირი ვერ მოხერხდა.", "error")
  }
  $("pr-pdf").hidden = true
  $("pr-dialog").checked = false
  $("pr-dialog").disabled = true
  $("pr-mark-right").value = markRight()
  $("pr-mark-front").value = markFront()
  if (!$("pr-orient").options.length) fillOrient()
  if (!$("pr-printer").options.length) loadPrinters()
  if (st.pendingId) {
    $("pr-search").value = ""
    fillTemplates()
    $("pr-template").value = st.pendingId
    chooseTemplate(st.pendingId)
    st.pendingId = null
  } else fillTemplates()
  draw()
}

// opened from the library's "print" button: the tab loads its data, then picks this scheme
export const selectForPrint = (id) => {
  st.pendingId = id
  if (st.templates.some((t) => t.id === id)) {
    $("pr-search").value = ""
    fillTemplates()
    $("pr-template").value = id
    chooseTemplate(id)
    st.pendingId = null
  }
}
