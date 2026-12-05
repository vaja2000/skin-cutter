// The b2skin server, where the cut templates live (they are paid for, so they are never stored
// on this computer): staff sign-in (email, password, authenticator code) and the requests the app
// makes with that sign-in. The session token stays in this process's memory only; the window
// never sees it, and never sees a template's outline either (pictures + the server-made cut job).
const DEFAULT_SERVER = "https://api.b2skin.ge"

const cleanServer = (value) => {
  const url = String(value || "").trim().replace(/\/+$/, "")
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url)) return url
  // a server on this computer (development)
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) return url
  return null
}

class RemoteError extends Error {
  constructor(code, status = 500) {
    super(code)
    this.code = code
    this.status = status
  }
}

const jwtExpiry = (token) => {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"))
    return typeof payload.exp === "number" ? payload.exp * 1000 : null
  } catch {
    return null
  }
}

const createRemote = ({ fetchImpl = fetch, now = () => Date.now() } = {}) => {
  let session = null // { server, token, email, canUse, canManage, expiresAt }
  let pending = null // { server, token, challengeId, methods, at }

  const call = async (server, method, path, { token, body, raw } = {}) => {
    let res
    try {
      res = await fetchImpl(`${server}${path}`, {
        method,
        headers: {
          Accept: raw ? "image/png" : "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60000),
      })
    } catch {
      throw new RemoteError("server_unreachable", 502)
    }
    if (raw && res.ok) return Buffer.from(await res.arrayBuffer())
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const msg = String(data.message || data.code || `http_${res.status}`)
      if (res.status === 401) throw new RemoteError(path.startsWith("/auth/") ? "bad_credentials" : "signed_out", 401)
      if (data.code === "mfa_setup_required") throw new RemoteError("mfa_setup_required", 403)
      if (res.status === 403) throw new RemoteError("no_access", 403)
      if (res.status === 429) throw new RemoteError(msg.startsWith("cutter:too_many") || msg.startsWith("too_many") ? msg : "too_many", 429)
      if (res.status === 404) throw new RemoteError("not_found", 404)
      throw new RemoteError(msg.slice(0, 200), res.status >= 500 ? 502 : 400)
    }
    return data
  }

  const finish = async (server, token) => {
    const me = await call(server, "GET", "/admin/cutter/me", { token })
    if (!me.can_use && !me.can_manage) throw new RemoteError("no_access", 403)
    session = {
      server,
      token,
      email: me.email,
      canUse: !!me.can_use,
      canManage: !!me.can_manage,
      expiresAt: jwtExpiry(token),
    }
    pending = null
    return status()
  }

  const status = () => {
    if (session && session.expiresAt && session.expiresAt <= now()) session = null
    return session
      ? { signedIn: true, email: session.email, canUse: session.canUse, canManage: session.canManage, server: session.server }
      : { signedIn: false, mfa: !!pending }
  }

  // step 1: email + password
  const signIn = async ({ server, email, password }) => {
    const base = cleanServer(server || DEFAULT_SERVER)
    if (!base) throw new RemoteError("bad_server", 400)
    if (!email || !password) throw new RemoteError("bad_credentials", 400)
    session = null
    pending = null
    const r = await call(base, "POST", "/auth/user/emailpass", { body: { email: String(email).trim(), password: String(password) } })
    if (r.location) throw new RemoteError("bad_credentials", 400)
    if (r.mfa_required) {
      const ch = r.mfa_challenge || {}
      pending = { server: base, token: r.token, challengeId: ch.id, methods: ch.methods || ["totp"], at: now() }
      return { signedIn: false, mfa: true }
    }
    if (!r.token) throw new RemoteError("bad_credentials", 401)
    return finish(base, r.token)
  }

  // step 2: the code from the authenticator app (6 digits) or a recovery code
  const verifyCode = async ({ code }) => {
    if (!pending || now() - pending.at > 10 * 60 * 1000) {
      pending = null
      throw new RemoteError("signed_out", 401)
    }
    const clean = String(code || "").trim().replace(/\s+/g, "")
    if (!clean) throw new RemoteError("bad_code", 400)
    const method = /^\d{6,8}$/.test(clean) ? "totp" : "recovery_code"
    let r
    try {
      r = await call(pending.server, "POST", `/auth/mfa/challenges/${encodeURIComponent(pending.challengeId)}/verify`, {
        token: pending.token,
        body: { method, code: clean },
      })
    } catch (e) {
      if (e.code === "bad_credentials" || e.status === 400) throw new RemoteError("bad_code", 400)
      throw e
    }
    return finish(pending.server, r.token)
  }

  const signOut = () => {
    session = null
    pending = null
    return status()
  }

  // a request with the staff member's sign-in; a refused sign-in ends the session here too
  const request = async (method, path, body, opts = {}) => {
    status()
    if (!session) throw new RemoteError("signed_out", 401)
    try {
      return await call(session.server, method, path, { token: session.token, body, raw: opts.raw })
    } catch (e) {
      if (e.code === "signed_out") session = null
      throw e
    }
  }

  return { signIn, verifyCode, signOut, status, request, RemoteError }
}

module.exports = { createRemote, cleanServer, RemoteError, DEFAULT_SERVER }
