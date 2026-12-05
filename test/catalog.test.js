// node --test test/  (npm test)
const test = require("node:test")
const assert = require("node:assert/strict")
const c = require("../lib/catalog")

const tpl = (id, over) => ({ id, brand: "Samsung", model: "Galaxy S24 Ultra — Full Wrap Back", kind: "phone", shapes: [[0, 0]], ...over })

test("templates of one model share ids; series comes from the name", () => {
  const catalog = c.emptyCatalog()
  const list = [tpl("a"), tpl("b", { model: "Galaxy S24 Ultra — Camera" }), tpl("c", { model: "Galaxy S24 — Back" })]
  assert.equal(c.assignModels(catalog, list).length, 3)
  assert.equal(list[0].modelId, list[1].modelId)
  assert.notEqual(list[0].modelId, list[2].modelId)
  assert.equal(catalog.brands.length, 1)
  assert.deepEqual(catalog.series.map((s) => s.name), ["Galaxy S24"])
  assert.deepEqual(catalog.models.map((m) => m.name), ["Galaxy S24 Ultra", "Galaxy S24"])
  // running again changes nothing (no new ids)
  assert.equal(c.assignModels(catalog, list).length, 0)
  assert.equal(catalog.models.length, 2)
})

test("same brand name under another device kind is another brand", () => {
  const catalog = c.emptyCatalog()
  c.assignModels(catalog, [tpl("a"), tpl("b", { kind: "tablet", model: "Galaxy Tab S9 — Back" })])
  assert.equal(catalog.brands.length, 2)
})

test("rename keeps the ids and rewrites the templates", () => {
  const catalog = c.emptyCatalog()
  const list = [tpl("a"), tpl("b", { model: "Galaxy S24 Ultra — Camera" })]
  c.assignModels(catalog, list)
  const modelId = list[0].modelId
  const changed = c.rename(catalog, list, "model", modelId, "Galaxy S24 Ultra 5G")
  assert.equal(changed.length, 2)
  assert.equal(list[0].model, "Galaxy S24 Ultra 5G — Full Wrap Back")
  assert.equal(list[0].device, "Galaxy S24 Ultra 5G")
  assert.equal(list[0].series, "Galaxy S24")
  // the names now lead to the same model id
  assert.equal(c.assignModels(catalog, list).length, 0)
  assert.equal(list[1].modelId, modelId)

  const brandId = catalog.brands[0].id
  c.rename(catalog, list, "brand", brandId, "SAMSUNG")
  assert.equal(list[0].brand, "SAMSUNG")
  assert.equal(c.assignModels(catalog, list).length, 0)
})

test("rename refuses a name a sibling has", () => {
  const catalog = c.emptyCatalog()
  const list = [tpl("a"), tpl("b", { model: "Galaxy S24 Plus — Back" })]
  c.assignModels(catalog, list)
  assert.throws(() => c.rename(catalog, list, "model", list[1].modelId, "galaxy s24 ultra"), /name_taken/)
  assert.throws(() => c.rename(catalog, list, "model", "nope", "X"), /not_found/)
})

test("snapshot: names and counts only, site kinds only", () => {
  const catalog = c.emptyCatalog()
  const list = [
    tpl("a", { notes: "secret", params: { w: 1 } }),
    tpl("b", { model: "Galaxy S24 Ultra — Camera" }),
    tpl("c", { kind: "other", brand: "Misc", model: "Sticker — A" }),
  ]
  c.assignModels(catalog, list)
  const snap = c.snapshot(catalog, list, "0.5.0")
  assert.equal(snap.app_version, "0.5.0")
  assert.equal(snap.models.length, 1)
  const m = snap.models[0]
  assert.deepEqual(Object.keys(m).sort(), ["brand", "id", "kind", "name", "series", "templates"])
  assert.equal(m.templates, 2)
  assert.equal(m.name, "Galaxy S24 Ultra")
  assert.equal(m.series.name, "Galaxy S24")
  assert.match(m.id, /^[a-z0-9-]{1,64}$/)
  assert.ok(!JSON.stringify(snap).includes("secret"))
  assert.ok(!JSON.stringify(snap).includes("shapes"))
})

test("merge: another computer's ids are kept for new names, local ones win", () => {
  const other = c.emptyCatalog()
  c.assignModels(other, [tpl("a"), tpl("b", { brand: "Apple", model: "iPhone 17 Pro — Back" })])
  const here = c.emptyCatalog()
  const local = [tpl("x")]
  c.assignModels(here, local)
  c.mergeCatalog(here, other)
  const imported = [tpl("a"), tpl("b", { brand: "Apple", model: "iPhone 17 Pro — Back" })]
  c.assignModels(here, imported)
  assert.equal(imported[0].modelId, local[0].modelId) // Samsung S24 Ultra: the local id
  const otherApple = other.models.find((m) => m.name === "iPhone 17 Pro")
  assert.equal(imported[1].modelId, otherApple.id) // Apple: the other computer's id
})
