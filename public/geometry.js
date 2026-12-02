// Geometry helpers: SVG / DXF import, transforms, template generator, cutter job.
// All shapes are { points: [[x, y], ...], closed: boolean } in millimetres,
// x to the right and y downwards, as seen from the front of the machine.

const SAMPLE_MM = 0.2
const SIMPLIFY_MM = 0.02
const CLOSE_MM = 0.35 // a bit more than one sample step

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// Ramer-Douglas-Peucker
const simplify = (pts, tol = SIMPLIFY_MM) => {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()
    const [ax, ay] = pts[s]
    const [bx, by] = pts[e]
    const len = Math.hypot(bx - ax, by - ay) || 1e-9
    let best = -1
    let bestD = tol
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len
      if (d > bestD) {
        bestD = d
        best = i
      }
    }
    if (best > 0) {
      keep[best] = 1
      stack.push([s, best], [best, e])
    }
  }
  return pts.filter((_, i) => keep[i])
}

// closed ring without the repeated first point: split at the point farthest from the start,
// because RDP cannot measure distances against a zero-length chord
const simplifyClosed = (pts, tol = SIMPLIFY_MM) => {
  if (pts.length < 4) return pts
  let far = 1
  for (let i = 1; i < pts.length; i++) if (dist(pts[0], pts[i]) > dist(pts[0], pts[far])) far = i
  const a = simplify(pts.slice(0, far + 1), tol)
  const b = simplify([...pts.slice(far), pts[0]], tol)
  return [...a, ...b.slice(1, -1)]
}

const finishShape = (pts, forceClosed = false) => {
  if (pts.length < 2) return null
  let closed = forceClosed
  if (!closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < CLOSE_MM) closed = true
  if (closed && dist(pts[0], pts[pts.length - 1]) < CLOSE_MM) pts = pts.slice(0, -1)
  return { points: closed ? simplifyClosed(pts) : simplify(pts), closed }
}

export const bbox = (shapes) => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const s of shapes)
    for (const [x, y] of s.points) {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY }
}

export const mapShapes = (shapes, fn) =>
  shapes.map((s) => ({ ...s, points: s.points.map(fn) }))

export const normalize = (shapes) => {
  const b = bbox(shapes)
  return mapShapes(shapes, ([x, y]) => [x - b.minX, y - b.minY])
}

// rotation in 90 degree steps (clockwise as seen on screen), optional mirror, scale
export const transform = (shapes, { rotate = 0, mirror = false, sx = 1, sy = 1 }) => {
  let out = mapShapes(shapes, ([x, y]) => [x * sx, y * sy])
  if (mirror) out = mapShapes(out, ([x, y]) => [-x, y])
  const r = ((rotate % 360) + 360) % 360
  if (r === 90) out = mapShapes(out, ([x, y]) => [-y, x])
  if (r === 180) out = mapShapes(out, ([x, y]) => [-x, -y])
  if (r === 270) out = mapShapes(out, ([x, y]) => [y, -x])
  return normalize(out)
}

// ---------- SVG ----------

const UNIT_MM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, "": 25.4 / 96 }

const lengthMm = (value) => {
  const m = String(value || "").trim().match(/^([\d.]+)\s*(mm|cm|in|pt|pc|px)?$/)
  if (!m) return null
  return parseFloat(m[1]) * UNIT_MM[m[2] || ""]
}

export const importSvg = (text) => {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml")
  const src = doc.documentElement
  if (!src || src.nodeName.toLowerCase() !== "svg") throw new Error("svg_invalid")

  const host = document.createElement("div")
  host.style.cssText = "position:absolute;left:-100000px;top:0;visibility:hidden"
  const root = document.importNode(src, true)
  host.appendChild(root)
  document.body.appendChild(host)

  try {
    const vb = root.viewBox && root.viewBox.baseVal && root.viewBox.baseVal.width ? root.viewBox.baseVal : null
    const wMm = lengthMm(src.getAttribute("width"))
    // Illustrator / CorelDRAW write unit-less SVGs in points (1/72 in); browsers and Inkscape use 1/96 in
    const pointsBased = /Adobe Illustrator|CorelDRAW/i.test(text)
    let mmPerUnit = pointsBased ? 25.4 / 72 : 25.4 / 96
    if (vb && wMm) mmPerUnit = wMm / vb.width
    else if (!vb && wMm) {
      const m = String(src.getAttribute("width")).match(/(mm|cm|in|pt|pc|px)$/)
      mmPerUnit = m ? UNIT_MM[m[1]] : pointsBased ? 25.4 / 72 : UNIT_MM[""]
    }

    const rootInv = root.getScreenCTM().inverse()
    const shapes = []
    const skipped = []
    const els = root.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon")
    for (const el of els) {
      if (el.closest("defs,clipPath,mask,symbol,marker,pattern")) continue
      if (typeof el.getTotalLength !== "function") continue
      const total = el.getTotalLength()
      if (!total) continue
      const m = rootInv.multiply(el.getScreenCTM())
      const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1
      const step = SAMPLE_MM / (mmPerUnit * scale)
      const count = Math.min(40000, Math.max(2, Math.ceil(total / step)))
      const realStep = total / count
      let cur = []
      let prev = null
      for (let i = 0; i <= count; i++) {
        const p = el.getPointAtLength(i * realStep)
        const x = (m.a * p.x + m.c * p.y + m.e) * mmPerUnit
        const y = (m.b * p.x + m.d * p.y + m.f) * mmPerUnit
        const pt = [x, y]
        // a jump longer than the step means a new subpath started
        if (prev && dist(prev, pt) > realStep * scale * mmPerUnit * 1.5 + 0.01) {
          const s = finishShape(cur)
          if (s) shapes.push(s)
          cur = []
        }
        cur.push(pt)
        prev = pt
      }
      const s = finishShape(cur)
      if (s) shapes.push(s)
    }
    if (root.querySelector("use,text")) skipped.push("use/text")
    if (!shapes.length) throw new Error("svg_empty")
    return { shapes: normalize(shapes), skipped }
  } finally {
    host.remove()
  }
}

// ---------- DXF ----------

const arcPoints = (cx, cy, r, a0, sweep) => {
  const n = Math.max(4, Math.ceil((Math.abs(sweep) * r) / SAMPLE_MM))
  const out = []
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
  }
  return out
}

const bulgePoints = (p1, p2, b) => {
  if (!b) return [p1, p2]
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const c = Math.hypot(dx, dy)
  if (!c) return [p1]
  const s = (b * c) / 2
  const r = ((c / 2) ** 2 + s * s) / (2 * s)
  const mx = (p1[0] + p2[0]) / 2
  const my = (p1[1] + p2[1]) / 2
  const cx = mx + (-dy / c) * (r - s)
  const cy = my + (dx / c) * (r - s)
  const a0 = Math.atan2(p1[1] - cy, p1[0] - cx)
  return arcPoints(cx, cy, Math.abs(r), a0, 4 * Math.atan(b))
}

const polyWithBulges = (verts, closed) => {
  const out = []
  const n = verts.length
  const last = closed ? n : n - 1
  for (let i = 0; i < last; i++) {
    const a = verts[i]
    const b = verts[(i + 1) % n]
    const seg = bulgePoints([a.x, a.y], [b.x, b.y], a.bulge || 0)
    out.push(...(out.length ? seg.slice(1) : seg))
  }
  if (n === 1) out.push([verts[0].x, verts[0].y])
  return out
}

const deBoor = (deg, ctrl, knots, t) => {
  let k = deg
  while (k < knots.length - deg - 2 && t >= knots[k + 1]) k++
  const d = []
  for (let j = 0; j <= deg; j++) d.push([...ctrl[k - deg + j]])
  for (let r = 1; r <= deg; r++)
    for (let j = deg; j >= r; j--) {
      const i = k - deg + j
      const den = knots[i + deg - r + 1] - knots[i]
      const alpha = den ? (t - knots[i]) / den : 0
      d[j] = [(1 - alpha) * d[j - 1][0] + alpha * d[j][0], (1 - alpha) * d[j - 1][1] + alpha * d[j][1]]
    }
  return d[deg]
}

const DXF_UNITS = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 }

export const importDxf = (text) => {
  const lines = text.split(/\r?\n/)
  const pairs = []
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()])

  let unit = 1
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === 9 && pairs[i][1] === "$INSUNITS" && pairs[i + 1]) unit = DXF_UNITS[pairs[i + 1][1]] ?? 1
  }

  // group entity records inside ENTITIES (and BLOCKS are ignored)
  const records = []
  let inEntities = false
  let cur = null
  for (let i = 0; i < pairs.length; i++) {
    const [code, val] = pairs[i]
    if (code === 2 && pairs[i - 1] && pairs[i - 1][1] === "SECTION") inEntities = val === "ENTITIES"
    if (!inEntities) continue
    if (code === 0) {
      cur = { type: val, data: [] }
      records.push(cur)
    } else if (cur) cur.data.push([code, val])
  }

  const num = (rec, code, def = 0) => {
    const p = rec.data.find((d) => d[0] === code)
    return p ? parseFloat(p[1]) : def
  }

  const pieces = []
  const unsupported = new Set()
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    if (r.type === "LINE") {
      pieces.push({ points: [[num(r, 10), num(r, 20)], [num(r, 11), num(r, 21)]], closed: false })
    } else if (r.type === "CIRCLE") {
      const pts = arcPoints(num(r, 10), num(r, 20), num(r, 40), 0, Math.PI * 2)
      pieces.push({ points: pts.slice(0, -1), closed: true })
    } else if (r.type === "ARC") {
      const a0 = (num(r, 50) * Math.PI) / 180
      let a1 = (num(r, 51) * Math.PI) / 180
      if (a1 <= a0) a1 += Math.PI * 2
      pieces.push({ points: arcPoints(num(r, 10), num(r, 20), num(r, 40), a0, a1 - a0), closed: false })
    } else if (r.type === "ELLIPSE") {
      const cx = num(r, 10), cy = num(r, 20), mx = num(r, 11), my = num(r, 21)
      const ratio = num(r, 40, 1)
      const t0 = num(r, 41, 0)
      let t1 = num(r, 42, Math.PI * 2)
      if (t1 <= t0) t1 += Math.PI * 2
      const ma = Math.hypot(mx, my)
      const rot = Math.atan2(my, mx)
      const n = Math.max(16, Math.ceil(((t1 - t0) * ma) / SAMPLE_MM))
      const pts = []
      for (let k = 0; k <= n; k++) {
        const t = t0 + ((t1 - t0) * k) / n
        const x = ma * Math.cos(t)
        const y = ma * ratio * Math.sin(t)
        pts.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)])
      }
      pieces.push({ points: pts, closed: false })
    } else if (r.type === "LWPOLYLINE") {
      const verts = []
      for (const [c, v] of r.data) {
        if (c === 10) verts.push({ x: parseFloat(v), y: 0, bulge: 0 })
        else if (c === 20 && verts.length) verts[verts.length - 1].y = parseFloat(v)
        else if (c === 42 && verts.length) verts[verts.length - 1].bulge = parseFloat(v)
      }
      const closed = (num(r, 70) & 1) === 1
      pieces.push({ points: polyWithBulges(verts, closed), closed })
    } else if (r.type === "POLYLINE") {
      const closed = (num(r, 70) & 1) === 1
      const verts = []
      while (records[i + 1] && records[i + 1].type === "VERTEX") {
        i++
        verts.push({ x: num(records[i], 10), y: num(records[i], 20), bulge: num(records[i], 42) })
      }
      pieces.push({ points: polyWithBulges(verts, closed), closed })
    } else if (r.type === "SPLINE") {
      const deg = num(r, 71, 3)
      const knots = r.data.filter((d) => d[0] === 40).map((d) => parseFloat(d[1]))
      const ctrl = []
      const fit = []
      for (const [c, v] of r.data) {
        if (c === 10) ctrl.push([parseFloat(v), 0])
        else if (c === 20 && ctrl.length) ctrl[ctrl.length - 1][1] = parseFloat(v)
        else if (c === 11) fit.push([parseFloat(v), 0])
        else if (c === 21 && fit.length) fit[fit.length - 1][1] = parseFloat(v)
      }
      let pts = []
      if (ctrl.length > deg && knots.length === ctrl.length + deg + 1) {
        const t0 = knots[deg]
        const t1 = knots[knots.length - deg - 1]
        const n = Math.max(32, ctrl.length * 16)
        for (let k = 0; k <= n; k++) pts.push(deBoor(deg, ctrl, knots, t0 + ((t1 - t0) * k) / n))
      } else pts = fit.length ? fit : ctrl
      pieces.push({ points: pts, closed: (num(r, 70) & 1) === 1 })
    } else if (!["VERTEX", "SEQEND", "ENDSEC", "EOF"].includes(r.type)) {
      unsupported.add(r.type)
    }
  }

  // join open pieces whose ends touch
  const TOL = 0.02 / unit
  const open = pieces.filter((p) => !p.closed && p.points.length > 1).map((p) => p.points)
  const done = pieces.filter((p) => p.closed)
  while (open.length) {
    let chain = open.shift()
    let grew = true
    while (grew) {
      grew = false
      for (let k = 0; k < open.length; k++) {
        const p = open[k]
        const head = chain[0]
        const tail = chain[chain.length - 1]
        if (dist(tail, p[0]) < TOL) chain = chain.concat(p.slice(1))
        else if (dist(tail, p[p.length - 1]) < TOL) chain = chain.concat([...p].reverse().slice(1))
        else if (dist(head, p[p.length - 1]) < TOL) chain = p.concat(chain.slice(1))
        else if (dist(head, p[0]) < TOL) chain = [...p].reverse().concat(chain.slice(1))
        else continue
        open.splice(k, 1)
        grew = true
        break
      }
    }
    done.push({ points: chain, closed: false })
  }

  const shapes = done
    .map((s) => finishShape(s.points.map(([x, y]) => [x * unit, y * unit]), s.closed))
    .filter(Boolean)
    .map((s) => ({ ...s, points: s.points.map(([x, y]) => [x, -y]) }))
  if (!shapes.length) throw new Error("dxf_empty")
  return { shapes: normalize(shapes), skipped: [...unsupported] }
}

// ---------- template generator ----------

const roundedRect = (x, y, w, h, r) => {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  if (!r) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
  const q = Math.PI / 2
  return [
    ...arcPoints(x + w - r, y + r, r, -q, q),
    ...arcPoints(x + w - r, y + h - r, r, 0, q),
    ...arcPoints(x + r, y + h - r, r, q, q),
    ...arcPoints(x + r, y + r, r, 2 * q, q),
  ]
}

const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d)

// Back outline (rounded rectangle) with optional side flaps for "all inclusive" skins.
// Flaps run along the straight part of each edge; the rounded corners stay as relief
// so the flaps can fold around the sides. All coordinates in mm, clockwise from the top-left.
const outline = (p) => {
  const m = num(p.margin)
  const W = num(p.width) - 2 * m
  const H = num(p.height) - 2 * m
  const r = Math.max(0, Math.min(num(p.radius) - m, W / 2, H / 2))
  const wrap = p.wrap && p.wrap.enabled ? p.wrap : null
  const t = wrap ? num(wrap.thickness) : 0
  const e = wrap ? num(wrap.relief) : 0
  const x0 = m
  const y0 = m
  const q = Math.PI / 2
  const on = (side) => wrap && t > 0 && wrap[side] !== false
  const pts = []
  const arc = (cx, cy, a0) => (r > 0 ? pts.push(...arcPoints(cx, cy, r, a0, q)) : pts.push([cx, cy]))
  // flap ends; never closer than the corner arc
  const a = r + e
  if (on("top")) pts.push([x0 + a, y0], [x0 + a, y0 - t], [x0 + W - a, y0 - t], [x0 + W - a, y0])
  arc(x0 + W - r, y0 + r, -q)
  if (on("right")) pts.push([x0 + W, y0 + a], [x0 + W + t, y0 + a], [x0 + W + t, y0 + H - a], [x0 + W, y0 + H - a])
  arc(x0 + W - r, y0 + H - r, 0)
  if (on("bottom")) pts.push([x0 + W - a, y0 + H], [x0 + W - a, y0 + H + t], [x0 + a, y0 + H + t], [x0 + a, y0 + H])
  arc(x0 + r, y0 + H - r, q)
  if (on("left")) pts.push([x0, y0 + H - a], [x0 - t, y0 + H - a], [x0 - t, y0 + a], [x0, y0 + a])
  arc(x0 + r, y0 + r, 2 * q)
  // drop consecutive duplicates
  return pts.filter((pt, i) => !i || dist(pt, pts[i - 1]) > 1e-6)
}

// Hole centre: back holes use x / y from the device's top-left corner (+ the global shift);
// side holes (on a flap) use the position along that side, centred across the flap.
const holeShape = (h, p) => {
  const m = num(p.margin)
  const t = p.wrap && p.wrap.enabled ? num(p.wrap.thickness) : 0
  const side = h.side || "back"
  let cx = num(h.x)
  let cy = num(h.y)
  let w = num(h.w)
  let hh = num(h.h)
  if (side === "back") {
    cx += num(p.shift && p.shift.dx)
    cy += num(p.shift && p.shift.dy)
  } else {
    const pos = num(h.pos)
    const W = num(p.width)
    const H = num(p.height)
    if (side === "left") [cx, cy] = [m - t / 2, pos]
    if (side === "right") [cx, cy] = [W - m + t / 2, pos]
    if (side === "top") [cx, cy] = [pos, m - t / 2]
    if (side === "bottom") [cx, cy] = [pos, H - m + t / 2]
    // w = length along the side, h = width across the flap
    if (side === "left" || side === "right") [w, hh] = [hh, w]
  }
  if (h.type === "circle") return arcPoints(cx, cy, w / 2, 0, Math.PI * 2).slice(0, -1)
  return roundedRect(cx - w / 2, cy - hh / 2, w, hh, Math.min(num(h.r), w / 2, hh / 2))
}

// params: {
//   width, height, radius,              device back, mm
//   margin,                             skin smaller than the device on every edge, mm
//   wrap: { enabled, thickness, relief, top, right, bottom, left },
//   shift: { dx, dy },                  moves all back holes (fit correction after a test cut)
//   holes: [{ type: "circle"|"rect", side: "back"|"left"|"right"|"top"|"bottom", x, y, pos, w, h, r }]
// }
export const buildTemplate = (params) => {
  const shapes = [{ points: outline(params), closed: true }]
  for (const h of params.holes || []) {
    if (num(h.w) <= 0 || (h.type !== "circle" && num(h.h) <= 0)) continue
    shapes.push({ points: holeShape(h, params), closed: true })
  }
  return shapes.map((s) => ({ ...s, points: simplifyClosed(s.points) }))
}

// preview only (not cut): where the flaps fold, i.e. the back outline
export const templateFoldLines = (params) => {
  if (!(params.wrap && params.wrap.enabled && num(params.wrap.thickness) > 0)) return []
  const m = num(params.margin)
  return [{ points: roundedRect(m, m, num(params.width) - 2 * m, num(params.height) - 2 * m, Math.max(0, num(params.radius) - m)), closed: true }]
}

// ---------- pieces and nesting ----------

const pointInPolygon = ([x, y], pts) => {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]
    const [xj, yj] = pts[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// Groups shapes into separate pieces: every closed shape that is not inside another one
// starts a piece; holes, lens rings etc. go with the piece that contains them.
export const splitPieces = (shapes) => {
  const items = shapes.map((s) => ({ s, b: bbox([s]) })).sort((a, b) => b.b.w * b.b.h - a.b.w * a.b.h)
  const pieces = []
  for (const it of items) {
    const owner = pieces.find(
      (p) =>
        p.outer.closed &&
        it.b.minX >= p.box.minX - 0.01 && it.b.maxX <= p.box.maxX + 0.01 &&
        it.b.minY >= p.box.minY - 0.01 && it.b.maxY <= p.box.maxY + 0.01 &&
        pointInPolygon(it.s.points[0], p.outer.points)
    )
    if (owner) owner.shapes.push(it.s)
    else pieces.push({ outer: it.s, box: it.b, shapes: [it.s] })
  }
  return pieces.map((p) => p.shapes)
}

// Lays the pieces out in columns that fit `maxLen` mm along the paper feed (y),
// turning a piece by 90 degrees when it is too long. Returns null if a piece cannot fit.
export const arrangePieces = (shapes, maxLen, gap = 2) => {
  const pieces = splitPieces(shapes).map((p) => {
    let n = normalize(p)
    let b = bbox(n)
    if (b.h > maxLen && b.w <= maxLen) {
      n = transform(n, { rotate: 90 })
      b = bbox(n)
    } else if (b.w > b.h && b.w <= maxLen) {
      // long thin strips stand upright so they share a column
      n = transform(n, { rotate: 90 })
      b = bbox(n)
    }
    return { shapes: n, w: b.w, h: b.h }
  })
  if (pieces.some((p) => p.h > maxLen + 0.01)) return null
  pieces.sort((a, b) => b.h - a.h || b.w - a.w)
  const columns = []
  for (const p of pieces) {
    const col = columns.find((c) => c.used + gap + p.h <= maxLen + 0.01 && p.w <= c.w + 0.01)
    if (col) {
      col.items.push({ p, y: col.used + gap })
      col.used += gap + p.h
    } else columns.push({ w: p.w, used: p.h, items: [{ p, y: 0 }] })
  }
  const out = []
  let x = 0
  for (const c of columns) {
    for (const { p, y } of c.items) out.push(...mapShapes(p.shapes, ([px, py]) => [px + x, py + y]))
    x += c.w + gap
  }
  return normalize(out)
}

// ---------- cutter job ----------

const pathLength = (pts) => pts.reduce((sum, p, i) => (i ? sum + dist(pts[i - 1], p) : 0), 0)

// Placement: the shape's right edge sits offsetX mm left of the origin, its front edge
// offsetY mm from the front (origin = front-right corner, at the laser cross).
export const placeShapes = (shapes, offsetX, offsetY) => {
  const b = bbox(shapes)
  return mapShapes(shapes, ([x, y]) => [offsetX + (b.maxX - x), offsetY + (b.maxY - y)])
}

// placed: shapes in (a = mm left of origin, b = mm back from the front edge)
export const buildJob = (placed, settings) => {
  const k = settings.unitsPerMm
  // fixed correction between the laser cross and where the knife really cuts (mm):
  // + moves the cut left / further back from the front edge
  const offA = +settings.cutOffsetLeftMm || 0
  const offB = +settings.cutOffsetBackMm || 0
  const toMachine = ([a0, b0]) => {
    const a = a0 + offA
    const b = b0 + offB
    let x = settings.swapAxes ? b : a
    let y = settings.swapAxes ? a : b
    if (settings.invertX) x = -x
    if (settings.invertY) y = -y
    return `${Math.round(x * k)},${Math.round(y * k)}`
  }
  // inner (smaller) contours first so the material does not shift before they are cut
  const ordered = [...placed].sort((s1, s2) => {
    const b1 = bbox([s1])
    const b2 = bbox([s2])
    return b1.w * b1.h - b2.w * b2.h
  })
  const parts = ["IN"]
  for (const s of ordered) {
    let pts = s.points
    if (pts.length < 2) continue
    if (s.closed) {
      pts = [...pts, pts[0]]
      let extra = settings.overcutMm || 0
      for (let i = 1; i < s.points.length && extra > 0; i++) {
        const seg = dist(s.points[i - 1], s.points[i])
        if (seg >= extra) {
          const t = extra / seg
          pts.push([
            s.points[i - 1][0] + (s.points[i][0] - s.points[i - 1][0]) * t,
            s.points[i - 1][1] + (s.points[i][1] - s.points[i - 1][1]) * t,
          ])
          extra = 0
        } else {
          pts.push(s.points[i])
          extra -= seg
        }
      }
    }
    parts.push(`U${toMachine(pts[0])}`)
    let last = null
    for (let i = 1; i < pts.length; i++) {
      const c = toMachine(pts[i])
      if (c !== last) parts.push(`D${c}`)
      last = c
    }
  }
  parts.push("U0,0 @;")
  return parts.join(" ")
}

export const cutLength = (shapes) => shapes.reduce((sum, s) => sum + pathLength(s.closed ? [...s.points, s.points[0]] : s.points), 0)
