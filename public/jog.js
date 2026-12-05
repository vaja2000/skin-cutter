// Arrow pad like the Daqin "Cutter Panel": hold a button to move, release to stop.
// Directions as the laser moves over the sheet seen from above (front of the machine at the bottom):
// left / right move the head; down feeds the sheet in (code 4), up feeds it out (code 3).
const BUTTONS = [
  { dir: 3, label: "↑", title: "ფურცელი წინ (შენკენ)", area: "up" },
  { dir: 1, label: "←", title: "დანა მარცხნივ", area: "left" },
  { dir: 2, label: "→", title: "დანა მარჯვნივ", area: "right" },
  { dir: 4, label: "↓", title: "ფურცელი უკან (აპარატში)", area: "down" },
]

const KEYS = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 3, ArrowDown: 4 }

// keyboard arrows do the same while the cut or print tab is open and no text field has the focus;
// holding a key moves, releasing it stops (key repeat is ignored)
let keysInstalled = false
const installKeys = (onMessage) => {
  if (keysInstalled) return
  keysInstalled = true
  let held = null
  const tabOpen = () => document.querySelector("#tab-cut.active, #tab-print.active")
  const typing = (el) => el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
  const release = () => {
    if (held === null) return
    held = null
    document.querySelectorAll(".jog button.pressed").forEach((b) => b.classList.remove("pressed"))
    post("/api/jog/stop").catch(() => {})
  }
  window.addEventListener("keydown", async (e) => {
    const dir = KEYS[e.key]
    if (!dir || !tabOpen() || typing(document.activeElement) || e.ctrlKey || e.altKey || e.metaKey) return
    e.preventDefault()
    if (e.repeat || held !== null) return
    held = dir
    document.querySelectorAll(`.jog button[data-dir="${dir}"]`).forEach((b) => b.classList.add("pressed"))
    const r = await post("/api/jog", { dir }).catch(() => null)
    if (!r || !r.ok) {
      const data = r ? await r.json().catch(() => ({})) : {}
      onMessage(data.error === "not_connected" ? "აპარატი არ ჩანს." : data.error === "busy" ? "აპარატი ჭრის — დაელოდე." : "ისარი ვერ გაიგზავნა.")
      held = null
      document.querySelectorAll(".jog button.pressed").forEach((b) => b.classList.remove("pressed"))
    } else if (held !== dir) post("/api/jog/stop").catch(() => {}) // released before the reply came
  })
  window.addEventListener("keyup", (e) => {
    if (KEYS[e.key] && KEYS[e.key] === held) release()
  })
  window.addEventListener("blur", release)
}

const post = (url, body) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-app-key": sessionStorage.getItem("skin-cutter-key") || "" },
    body: JSON.stringify(body || {}),
  })

export const mountJog = (host, onMessage = () => {}) => {
  host.classList.add("jog")
  host.innerHTML = BUTTONS.map((b) => `<button type="button" data-dir="${b.dir}" title="${b.title}" style="grid-area:${b.area}">${b.label}</button>`).join("") +
    `<button type="button" class="jog-reset" title="რესეტი — იგივე, რაც Daqin-ის „Reset“; ჭრის წინ ავტომატურადაც კეთდება" style="grid-area:mid"><svg><use href="#i-reset"/></svg></button>` +
    `<span class="jog-hint">დააჭირე და გეჭიროს<br>ან კლავიატურის ისრები</span>`
  installKeys(onMessage)
  const resetBtn = host.querySelector(".jog-reset")
  resetBtn.addEventListener("click", async () => {
    resetBtn.disabled = true
    const r = await post("/api/reset").catch(() => null)
    resetBtn.disabled = false
    if (r && r.ok) return onMessage("რესეტი გაიგზავნა.", "ok")
    const data = r ? await r.json().catch(() => ({})) : {}
    onMessage(data.error === "not_connected" ? "აპარატი არ ჩანს." : data.error === "busy" ? "აპარატი ჭრის — დაელოდე." : "რესეტი ვერ გაიგზავნა.")
  })
  let moving = false
  const stop = () => {
    if (!moving) return
    moving = false
    post("/api/jog/stop").catch(() => {})
  }
  host.querySelectorAll("button[data-dir]").forEach((btn) => {
    btn.addEventListener("pointerdown", async (e) => {
      e.preventDefault()
      btn.setPointerCapture(e.pointerId)
      moving = true
      const r = await post("/api/jog", { dir: +btn.dataset.dir }).catch(() => null)
      if (!r || !r.ok) {
        moving = false
        const data = r ? await r.json().catch(() => ({})) : {}
        onMessage(data.error === "not_connected" ? "აპარატი არ ჩანს." : data.error === "busy" ? "აპარატი ჭრის — დაელოდე." : "ისარი ვერ გაიგზავნა.")
      } else if (!btn.hasPointerCapture(e.pointerId)) stop() // released before the reply came
    })
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) btn.addEventListener(ev, stop)
  })
  window.addEventListener("blur", stop)
}
