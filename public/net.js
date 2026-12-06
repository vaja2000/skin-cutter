// Requests to the local server. Only this window knows the key (the desktop shell passes it in
// the address's #hash once); other programs and web pages on the computer can't use the server.
const KEY_NAME = "skin-cutter-key"
const fromHash = new URLSearchParams(location.hash.slice(1)).get("k")
if (fromHash) {
  sessionStorage.setItem(KEY_NAME, fromHash)
  history.replaceState(null, "", location.pathname)
}
const appKey = () => sessionStorage.getItem(KEY_NAME) || ""

// the sign-in ended (expired, signed out elsewhere): app.js shows the sign-in form
export const SIGNED_OUT_EVENT = "skin-cutter:signed-out"

const request = async (url, opts = {}) => {
  const res = await fetch(url, {
    method: opts.method,
    headers: { "x-app-key": appKey(), ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    if (data.error === "signed_out") window.dispatchEvent(new Event(SIGNED_OUT_EVENT))
    const err = new Error(data.error || "error")
    err.status = res.status
    throw err
  }
  return res
}

export const api = async (url, opts = {}) => (await request(url, opts)).json()

// a picture (library thumbnail) as an object URL
export const apiBlob = async (url) => URL.createObjectURL(await (await request(url)).blob())

// a file's bytes (an order's print file)
export const apiBytes = async (url) => (await request(url)).arrayBuffer()
