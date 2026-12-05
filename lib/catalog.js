// Library catalog: stable ids for brands, series and models, so the b2skin site can follow
// renames (same id = same page, same URL) instead of seeing a new model.
// catalog.json = { brands: [{ id, kind, name }], series: [{ id, brandId, name }], models: [{ id, seriesId, name }] }
// A template points at its model (modelId). The template's own text fields (brand, series,
// device, variant, model) stay the library's display names; the ids follow those names.
// Pure functions (no files), so they can be tested.
const crypto = require("crypto")

const KINDS = ["phone", "tablet", "laptop", "watch", "other"]
// what the site sells skins for ("other" stays in the app only)
const SITE_KINDS = ["phone", "tablet", "laptop", "watch"]

// A template's model name is "<model> — <variant>"; the series is the model up to its first
// number ("Galaxy S24 Ultra" → "Galaxy S24"). Saved fields win when present. Same rule as the
// library view (public/app.js).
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
  return { kind: KINDS.includes(t.kind) ? t.kind : "other", brand: (t.brand || "—").trim(), series, device, variant }
}

const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase()

const emptyCatalog = () => ({ brands: [], series: [], models: [] })

const fixCatalog = (c) => ({
  brands: Array.isArray(c && c.brands) ? c.brands : [],
  series: Array.isArray(c && c.series) ? c.series : [],
  models: Array.isArray(c && c.models) ? c.models : [],
})

const newId = () => crypto.randomUUID()

// the brand / series / model of these names, created when missing; returns the model id
const modelFor = (catalog, names) => {
  let brand = catalog.brands.find((b) => b.kind === names.kind && norm(b.name) === norm(names.brand))
  if (!brand) catalog.brands.push((brand = { id: newId(), kind: names.kind, name: names.brand }))
  let series = catalog.series.find((s) => s.brandId === brand.id && norm(s.name) === norm(names.series))
  if (!series) catalog.series.push((series = { id: newId(), brandId: brand.id, name: names.series }))
  let model = catalog.models.find((m) => m.seriesId === series.id && norm(m.name) === norm(names.device))
  if (!model) catalog.models.push((model = { id: newId(), seriesId: series.id, name: names.device }))
  return model.id
}

// Gives every template the id of its model (by its names). Returns the templates whose
// modelId changed (to be written back).
const assignModels = (catalog, templates) => {
  const changed = []
  for (const t of templates) {
    const id = modelFor(catalog, naming(t))
    if (t.modelId !== id) {
      t.modelId = id
      changed.push(t)
    }
  }
  return changed
}

// Brand, series and model of a model id.
const pathOf = (catalog, modelId) => {
  const model = catalog.models.find((m) => m.id === modelId)
  const series = model && catalog.series.find((s) => s.id === model.seriesId)
  const brand = series && catalog.brands.find((b) => b.id === series.brandId)
  return model && series && brand ? { brand, series, model } : null
}

// Renames a brand, series or model (same id) and rewrites its templates' names, so the
// library and the site keep it as one thing. Returns the changed templates.
const rename = (catalog, templates, level, id, name) => {
  const clean = String(name || "").trim().replace(/\s+/g, " ").slice(0, level === "brand" ? 60 : 120)
  if (!clean) throw new Error("name_required")
  const list = { brand: catalog.brands, series: catalog.series, model: catalog.models }[level]
  if (!list) throw new Error("bad_level")
  const node = list.find((n) => n.id === id)
  if (!node) throw new Error("not_found")
  const parentKey = { brand: "kind", series: "brandId", model: "seriesId" }[level]
  if (list.some((n) => n.id !== id && n[parentKey] === node[parentKey] && norm(n.name) === norm(clean))) {
    throw new Error("name_taken")
  }
  node.name = clean
  const changed = []
  for (const t of templates) {
    const p = pathOf(catalog, t.modelId)
    if (!p || p[level].id !== id) continue
    const n = naming(t)
    t.brand = p.brand.name
    t.series = p.series.name
    t.device = p.model.name
    t.variant = n.variant
    t.model = `${p.model.name} — ${n.variant}`
    changed.push(t)
  }
  return changed
}

// Adds the catalog of a library exported on another computer: a node whose names are new
// here keeps its id, so both computers send the same ids to the site.
const mergeCatalog = (catalog, incoming) => {
  const other = fixCatalog(incoming)
  const taken = new Set([...catalog.brands, ...catalog.series, ...catalog.models].map((n) => n.id))
  const brandMap = new Map()
  for (const b of other.brands) {
    const here = catalog.brands.find((x) => x.kind === b.kind && norm(x.name) === norm(b.name))
    if (here) brandMap.set(b.id, here.id)
    else if (b.id && !taken.has(b.id) && KINDS.includes(b.kind) && b.name) {
      catalog.brands.push({ id: b.id, kind: b.kind, name: String(b.name) })
      taken.add(b.id)
      brandMap.set(b.id, b.id)
    }
  }
  const seriesMap = new Map()
  for (const s of other.series) {
    const brandId = brandMap.get(s.brandId)
    if (!brandId) continue
    const here = catalog.series.find((x) => x.brandId === brandId && norm(x.name) === norm(s.name))
    if (here) seriesMap.set(s.id, here.id)
    else if (s.id && !taken.has(s.id) && s.name) {
      catalog.series.push({ id: s.id, brandId, name: String(s.name) })
      taken.add(s.id)
      seriesMap.set(s.id, s.id)
    }
  }
  for (const m of other.models) {
    const seriesId = seriesMap.get(m.seriesId)
    if (!seriesId) continue
    const here = catalog.models.find((x) => x.seriesId === seriesId && norm(x.name) === norm(m.name))
    if (!here && m.id && !taken.has(m.id) && m.name) {
      catalog.models.push({ id: m.id, seriesId, name: String(m.name) })
      taken.add(m.id)
    }
  }
}

// What goes to the site: names, ids and the number of templates of every model the site
// sells skins for. Never the cut geometry, the parameters or the notes.
const snapshot = (catalog, templates, appVersion) => {
  const counts = new Map()
  for (const t of templates) counts.set(t.modelId, (counts.get(t.modelId) || 0) + 1)
  const models = []
  for (const [modelId, n] of counts) {
    const p = pathOf(catalog, modelId)
    if (!p || !SITE_KINDS.includes(p.brand.kind)) continue
    models.push({
      id: p.model.id,
      name: p.model.name.slice(0, 120),
      kind: p.brand.kind,
      brand: { id: p.brand.id, name: p.brand.name.slice(0, 120) },
      series: { id: p.series.id, name: p.series.name.slice(0, 120) },
      templates: Math.min(n, 10000),
    })
  }
  const key = (m) => `${m.kind} ${m.brand.name} ${m.series.name} ${m.name}`
  models.sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true }))
  return { app_version: String(appVersion || "").slice(0, 40), models }
}

module.exports = {
  KINDS,
  SITE_KINDS,
  naming,
  emptyCatalog,
  fixCatalog,
  assignModels,
  pathOf,
  rename,
  mergeCatalog,
  snapshot,
}
