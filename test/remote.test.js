// sign-in to the b2skin server and requests with it (lib/remote.js), with a fake server
const test = require("node:test")
const assert = require("node:assert/strict")
const { createRemote, cleanServer } = require("../lib/remote")

const jwt = (exp) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`

// routes: { "POST /auth/user/emailpass": (body, headers) => [status, json] }
const fakeFetch = (routes, calls = []) => async (url, opts) => {
  const path = new URL(url).pathname
  const key = `${opts.method} ${path}`
  calls.push({ key, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : undefined })
  const handler = routes[key]
  const [status, json] = handler ? handler(opts.body ? JSON.parse(opts.body) : undefined, opts.headers) : [404, {}]
  return {
    ok: status < 400,
    status,
    json: async () => json,
    arrayBuffer: async () => Buffer.from(JSON.stringify(json)),
  }
}

const me = (canUse = true, canManage = false) => () => [200, { email: "staff@b2skin.ge", can_use: canUse, can_manage: canManage }]

test("server address: https only (or this computer)", () => {
  assert.equal(cleanServer("https://api.b2skin.ge/"), "https://api.b2skin.ge")
  assert.equal(cleanServer("http://localhost:9000"), "http://localhost:9000")
  assert.equal(cleanServer("http://api.b2skin.ge"), null)
  assert.equal(cleanServer("https://evil.example/path"), null)
})

test("sign-in with an authenticator code; the token is used, never returned", async () => {
  const token = jwt(Math.floor(Date.now() / 1000) + 3600)
  const calls = []
  const remote = createRemote({
    fetchImpl: fakeFetch(
      {
        "POST /auth/user/emailpass": () => [200, { mfa_required: true, mfa_challenge: { id: "ch_1", methods: ["totp"] }, token: "pre" }],
        "POST /auth/mfa/challenges/ch_1/verify": (body, headers) =>
          headers.Authorization === "Bearer pre" && body.code === "123456" && body.method === "totp" ? [200, { token }] : [401, {}],
        "GET /admin/cutter/me": me(true, true),
        "GET /admin/cutter/library": (_, headers) => (headers.Authorization === `Bearer ${token}` ? [200, { nodes: [], templates: [] }] : [401, {}]),
      },
      calls
    ),
  })
  const first = await remote.signIn({ server: "https://api.b2skin.ge", email: "staff@b2skin.ge", password: "pw" })
  assert.deepEqual(first, { signedIn: false, mfa: true })
  await assert.rejects(remote.verifyCode({ code: "000000" }), /bad_code/)
  const s = await remote.verifyCode({ code: "123 456" })
  assert.equal(s.signedIn, true)
  assert.equal(s.canManage, true)
  assert.ok(!JSON.stringify(s).includes(token))
  assert.deepEqual(await remote.request("GET", "/admin/cutter/library"), { nodes: [], templates: [] })
})

test("an account without the cutter permission can't sign in", async () => {
  const remote = createRemote({
    fetchImpl: fakeFetch({
      "POST /auth/user/emailpass": () => [200, { token: jwt(Math.floor(Date.now() / 1000) + 60) }],
      "GET /admin/cutter/me": me(false, false),
    }),
  })
  await assert.rejects(remote.signIn({ email: "a@b.ge", password: "x" }), /no_access/)
  assert.equal(remote.status().signedIn, false)
})

test("a refused or expired sign-in ends the session", async () => {
  let now = Date.now()
  const remote = createRemote({
    now: () => now,
    fetchImpl: fakeFetch({
      "POST /auth/user/emailpass": () => [200, { token: jwt(Math.floor(now / 1000) + 60) }],
      "GET /admin/cutter/me": me(),
      "GET /admin/cutter/library": () => [401, {}],
    }),
  })
  await remote.signIn({ email: "a@b.ge", password: "x" })
  await assert.rejects(remote.request("GET", "/admin/cutter/library"), /signed_out/)
  assert.equal(remote.status().signedIn, false)

  await remote.signIn({ email: "a@b.ge", password: "x" })
  now += 2 * 60 * 1000
  assert.equal(remote.status().signedIn, false)
  await assert.rejects(remote.request("GET", "/admin/cutter/me"), /signed_out/)
})

test("wrong password", async () => {
  const remote = createRemote({ fetchImpl: fakeFetch({ "POST /auth/user/emailpass": () => [401, { message: "Invalid email or password" }] }) })
  await assert.rejects(remote.signIn({ email: "a@b.ge", password: "x" }), /bad_credentials/)
})
