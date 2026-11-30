import { api, ApiError, authPaths, setAccessToken, USE_MOCK } from './api'
import { processAvatar } from '../utils/image'
import { read, write, remove, uid, randomToken, randomInt, setActiveUser } from './mockDb'
import { isEmail, normalizeEmail, passwordError } from '../utils/validation'

/*
 * Authentication service.
 *  - With VITE_API_BASE_URL set it talks to the FastAPI backend.
 *  - Without it, a local account store (localStorage) provides real
 *    sign-up / login / sessions / password change in the browser only.
 *    Passwords are salted + hashed (PBKDF2), but this is a demo store:
 *    it is NOT a substitute for server-side auth.
 */

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const RESET_TTL_MS = 10 * 60 * 1000
const RESET_MAX_ATTEMPTS = 5

export const DEMO_ACCOUNT = { email: 'demo@stocklens.app', password: 'Demo1234!' }

const publicUser = (u) => ({ id: u.id, name: u.name, full_name: u.name, email: u.email, avatar_url: u.avatar || null, provider: 'local' })
const fail = (message, status = 400) => { throw new ApiError(message, status) }
/** Backend mode: remember who is signed in so local per-user data (sales draft) is keyed correctly. */
const remember = (user) => { if (user?.id) setActiveUser(user.id); return user }

/* ---------- hashing ---------- */

const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')

async function hashPassword(password, salt) {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const key = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 120000, hash: 'SHA-256' },
      key,
      256,
    )
    return toHex(bits)
  }
  // Insecure-context fallback (e.g. plain http on a LAN address): non-cryptographic.
  let h = 2166136261
  const s = salt + password
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  return `fnv-${h.toString(16)}`
}

/* ---------- local store ---------- */

const getUsers = () => read('users', [])
const saveUsers = (users) => write('users', users)

async function makeUser(name, email, password) {
  const salt = randomToken(16)
  return { id: uid(), name: name.trim(), email: normalizeEmail(email), salt, hash: await hashPassword(password, salt), created_at: new Date().toISOString() }
}

let seeding = null
function ensureSeed() {
  if (!seeding) {
    seeding = (async () => {
      if (getUsers().length) return
      const demo = await makeUser('Demo Owner', DEMO_ACCOUNT.email, DEMO_ACCOUNT.password)
      saveUsers([demo])
      write(`products:${demo.id}`, demoProducts())
    })()
  }
  return seeding
}

function demoProducts() {
  const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  const batch = (code, qty, exp) => ({ id: uid(), batch_code: code, quantity_received: qty, quantity_remaining: qty, expiration_date: exp, received_at: new Date().toISOString(), source: 'manual', notes: '' })
  const product = (name, price, alertDays, alts, batches) => ({
    id: uid(), name, unit_price: price, alternative_names: alts, expiration_alert_days: alertDays,
    batches, quantity: batches.reduce((s, x) => s + x.quantity_remaining, 0),
  })
  return [
    product('Coca-Cola 500ml', 1.5, 30, ['Coke', 'Coca Cola'], [batch('CC-A', 18, inDays(25)), batch('CC-B', 30, inDays(120))]),
    product('Instant Noodles', 0.8, 60, ['Ramen'], [batch('NO-1', 3, inDays(200))]),
    product('Whole Milk 1L', 1.9, 3, ['Milk'], [batch('MK-1', 4, inDays(-1)), batch('MK-2', 3, inDays(2)), batch('MK-3', 5, inDays(9))]),
    product('Potato Chips', 1.2, 14, ['Chips', 'Crisps'], [batch('PC-1', 25, inDays(90))]),
    product('Bottled Water 1L', 0.6, null, ['Water'], [batch('BW-1', 4, '')]),
  ]
}

function startSession(user) {
  write('session', { token: randomToken(), userId: user.id, expires_at: Date.now() + SESSION_TTL_MS })
}

function activeSession() {
  const s = read('session', null)
  if (!s) return null
  if (s.expires_at < Date.now()) { remove('session'); return null }
  return s
}

function sessionUser() {
  const s = activeSession()
  if (!s) fail('Your session has expired. Please log in again.', 401)
  const user = getUsers().find((u) => u.id === s.userId)
  if (!user) { remove('session'); fail('Your session has expired. Please log in again.', 401) }
  return user
}

/* ---------- public API ---------- */

function acceptRemote(data) {
  if (data?.access_token) setAccessToken(data.access_token)
  return data
}

export const authService = {
  async me() {
    if (!USE_MOCK) {
      const data = await api.get(authPaths.me, { skipUnauthorizedEvent: true })
      return remember(data?.user || data)
    }
    await ensureSeed()
    return publicUser(sessionUser())
  },

  async login(email, password) {
    if (!USE_MOCK) {
      const data = acceptRemote(await api.post(authPaths.login, { email, password }, { skipUnauthorizedEvent: true }))
      return remember(data?.user) || (await authService.me())
    }
    await ensureSeed()
    const user = getUsers().find((u) => u.email === normalizeEmail(email))
    const bad = () => fail('Incorrect email or password.', 401)
    if (!user) { await hashPassword(password, 'x'); bad() } // keep timing similar
    if ((await hashPassword(password, user.salt)) !== user.hash) bad()
    startSession(user)
    return publicUser(user)
  },

  async register(fullName, email, password) {
    if (!USE_MOCK) {
      const data = acceptRemote(await api.post(authPaths.register, { full_name: fullName, email, password }, { skipUnauthorizedEvent: true }))
      return remember(data?.user) || (await authService.me())
    }
    await ensureSeed()
    if (!fullName?.trim()) fail('Full name is required.')
    if (!isEmail(email)) fail('Please enter a valid email address.')
    const pw = passwordError(password)
    if (pw) fail(pw)
    const users = getUsers()
    if (users.some((u) => u.email === normalizeEmail(email))) fail('An account with this email already exists.', 409)
    const user = await makeUser(fullName, email, password)
    saveUsers([...users, user])
    write(`products:${user.id}`, [])
    startSession(user)
    return publicUser(user)
  },

  async logout() {
    if (!USE_MOCK) {
      try { await api.post(authPaths.logout, undefined, { skipUnauthorizedEvent: true }) } catch { /* already signed out / offline: still log out locally */ } finally { setAccessToken(null); setActiveUser(null) }
      return
    }
    remove('session')
  },

  /**
   * Sends a 6-digit verification code to the account email.
   * Local mode sends no email, so it returns { demo_reset_code } to keep the flow testable.
   * The response is identical whether or not the email exists (no account enumeration).
   */
  async forgotPassword(email) {
    if (!USE_MOCK) return api.post(authPaths.forgotPassword, { email }, { skipUnauthorizedEvent: true })
    await ensureSeed()
    if (!isEmail(email)) fail('Please enter a valid email address.')
    const user = getUsers().find((u) => u.email === normalizeEmail(email))
    if (!user) return { ok: true }
    const code = String(randomInt(100000, 999999))
    const resets = read('resets', []).filter((r) => r.expires_at > Date.now() && r.userId !== user.id)
    write('resets', [...resets, { code, userId: user.id, attempts: 0, expires_at: Date.now() + RESET_TTL_MS }])
    return { ok: true, demo_reset_code: code }
  },

  /** Used by both "Forgot password" and Settings → Change password. */
  async resetPassword(email, code, newPassword) {
    if (!USE_MOCK) return acceptRemote(await api.post(authPaths.resetPassword, { email, code, new_password: newPassword }, { skipUnauthorizedEvent: true }))
    const invalid = () => fail('That code is invalid or has expired. Please request a new one.', 400)
    if (!isEmail(email)) fail('Please enter a valid email address.')
    if (!/^\d{6}$/.test(String(code || '').trim())) fail('Enter the 6-digit code we sent you.')
    const pw = passwordError(newPassword)
    if (pw) fail(pw)
    await ensureSeed()
    const users = getUsers()
    const user = users.find((u) => u.email === normalizeEmail(email))
    const resets = read('resets', [])
    const entry = user && resets.find((r) => r.userId === user.id && r.expires_at > Date.now())
    if (!entry) invalid()
    if (entry.code !== String(code).trim()) {
      entry.attempts += 1
      write('resets', entry.attempts >= RESET_MAX_ATTEMPTS ? resets.filter((r) => r !== entry) : resets)
      invalid()
    }
    user.salt = randomToken(16)
    user.hash = await hashPassword(newPassword, user.salt)
    saveUsers(users)
    write('resets', resets.filter((r) => r !== entry))
    return { ok: true }
  },

  async updateProfile({ name, email }) {
    if (!USE_MOCK) {
      const data = await api.put(authPaths.profile, { full_name: name, email })
      return data?.user || (await authService.me())
    }
    const me = sessionUser()
    if (!name?.trim()) fail('Full name is required.')
    if (!isEmail(email)) fail('Please enter a valid email address.')
    const users = getUsers()
    if (users.some((u) => u.id !== me.id && u.email === normalizeEmail(email))) fail('Another account already uses this email.', 409)
    const user = users.find((u) => u.id === me.id)
    user.name = name.trim()
    user.email = normalizeEmail(email)
    saveUsers(users)
    return publicUser(user)
  },

  /** Resizes the picked image to a small square and saves it as the profile photo. */
  async uploadAvatar(file) {
    const { blob, dataUrl } = await processAvatar(file)
    if (!USE_MOCK) {
      const fd = new FormData()
      fd.append('file', blob, 'avatar.jpg')
      const data = await api.upload(authPaths.avatar, fd)
      return data?.user || (await authService.me())
    }
    const me = sessionUser()
    const users = getUsers()
    const user = users.find((u) => u.id === me.id)
    user.avatar = dataUrl
    saveUsers(users)
    return publicUser(user)
  },

  async removeAvatar() {
    if (!USE_MOCK) {
      await api.delete(authPaths.avatar)
      return authService.me()
    }
    const me = sessionUser()
    const users = getUsers()
    const user = users.find((u) => u.id === me.id)
    delete user.avatar
    saveUsers(users)
    return publicUser(user)
  },
}
