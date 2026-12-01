import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react'
import { LISTINGS, ADS, CHATS, REVIEWS, CITIES, CATEGORIES, SHOWCASE, FOOTER, INFO, rentOf, depOf } from './data/listings.js'
import { getStripeConfig, checkPaymentStatus, readPendingCheckout, clearPendingCheckout } from './stripe.js'
// Stripe.js components load lazily, so the normal site never pays
// for them unless a real checkout or seller setup is opened.
const StripeCheckout = lazy(() => import('./StripeCheckout.jsx'))
const StripeOnboarding = lazy(() => import('./StripeOnboarding.jsx'))

const SITE = import.meta.env.VITE_SITE_URL || 'https://ziro.site'
// OAuth client IDs are NOT read from build-time VITE_* vars here.
// They are fetched at run time from /api/auth/config (see
// api/auth/config.js), which reads them from Vercel env vars.
// That matters: a build-time empty ID made the bundler delete the
// real Google/Facebook redirect as dead code. The IDs are public
// (like a username); the secrets never leave the server.
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d } catch { return d } }
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage full (photos) — keep going */ } }
// --- Per-user storage (v2) + old-demo purge ---
// Old demo data (Sneaker Spot / Game Zone / Home Nest / Cycle City ads,
// the 43 sample listings) lived under the old shared keys (ziro_ads,
// ziro_saved, ...). Those keys are NEVER read again: everything now
// lives under ziro_v2_u_<user>_<thing>, so a browser that visited the
// old demo shows no ads and no products. On first load we also delete
// the old shared keys outright, so the demo data is gone for good.
const DEMO_AD_BUSINESSES = ['Sneaker Spot', 'Game Zone', 'Home Nest', 'Cycle City']
const userIdOf = (u) => u ? String(u.email || u.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'user' : null
const perKey = (base, usr) => { const id = userIdOf(usr); return id ? `ziro_v2_u_${id}_${base}` : `ziro_v2_${base}` }
const readKey = (k) => { try { const v = localStorage.getItem(k); return v == null ? undefined : JSON.parse(v) } catch { return undefined } }
const cleanAds = (arr) => (Array.isArray(arr) ? arr : []).filter(a => a && !DEMO_AD_BUSINESSES.includes(a.business))
const cleanListings = (arr) => (Array.isArray(arr) ? arr : []).filter(x => x && !x.seed)
const loadFor = (base, def, usr) => {
  const v = readKey(perKey(base, usr))
  if (v === undefined) return def
  if (base === 'ads') return cleanAds(v)
  if (base === 'mine') return cleanListings(v)
  return v
}
const sellerKey = (s) => String(s || '').replace(/^@/, '')

function ScanIcon() {
  // User's exact SNAP IT icon: black corner brackets on white, QR/scan frame.
  return <img src="/assets/snap-it.png" alt="" width="22" height="22" aria-hidden="true" style={{ display: 'block', imageRendering: 'pixelated' }} />
}

// City coordinates, so the distance shown on a listing is real: it is
// worked out from where the person looking is, not typed in or guessed.
// A listing whose city has no coordinates, or a visitor who does not
// share their location, shows no distance at all — never a made-up one.
const CITY_COORDS = {
  'Toronto': [43.6532, -79.3832], 'Brampton': [43.6832, -79.7669],
  'New York': [40.7128, -74.0060], 'Los Angeles': [34.0522, -118.2437],
  'London': [51.5074, -0.1278], 'Paris': [48.8566, 2.3522],
  'Berlin': [52.5200, 13.4050], 'Tokyo': [35.6762, 139.6503],
  'Sydney': [-33.8688, 151.2093], 'Mumbai': [19.0760, 72.8777],
  'Dubai': [25.2048, 55.2708]
}
function kmBetween(aLat, aLon, bLat, bLon) {
  const R = 6371, dLa = (bLat - aLat) * Math.PI / 180, dLo = (bLon - aLon) * Math.PI / 180
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(aLat * Math.PI / 180) * Math.cos(bLat * Math.PI / 180) * Math.sin(dLo / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

function Card({ p, saved, onSave, onOpen, onWatch, watched }) {
  return (
    <div className="card">
      <div className="img" role="button" onClick={() => onOpen(p)}>
        <img src={p.photo || '/assets/mysterybox.jpg'} alt={p.title} loading="lazy" />
        <span className="clicks">{p.clicks ? `${p.clicks} views` : ''}</span>
      </div>
      <div className="body">
        <button className={'heart' + (saved ? ' on' : '')} onClick={() => onSave(p.id)} aria-label="Save">{saved ? '♥' : '♡'}</button>
        <div className="price">${p.price}</div>
        <div className="title" role="button" onClick={() => onOpen(p)}>{p.title}</div>
        <div className="meta">{p.listingType ? `${p.listingType} · ` : ''}{p.condition} · {p.city}{p.country ? `, ${p.country}` : ''} · {p.time}</div>
        <div className="meta">Rent it · ${p.rentPerDay}/day</div>
        <div className="meta">{p.seller}</div>
        <button className="watchbtn" onClick={() => onWatch(p.id)}>{watched ? '✓ Watching' : 'Watch'}</button>
      </div>
    </div>
  )
}

// Showcase groups (lamp, clock, ...) come from the item's title, so a
// real listing a user creates still lands in the right collection.
const GROUP_WORDS = ['lamp', 'clock', 'dumbbell', 'candle', 'vase', 'mirror', 'cushion', 'plant', 'rug', 'controller', 'audio']
function groupOf(title, category) {
  const t = String(title || '').toLowerCase()
  for (const w of GROUP_WORDS) if (t.includes(w)) return w
  return String(category || '').toLowerCase()
}
function matchesFilter(p, f, saved, recent, kmOf) {
  if (!f) return true
  switch (f.kind) {
    case 'cat': return f.value === 'All' || p.category === f.value
    case 'group': return p.group === f.value || (p.title + ' ' + p.desc).toLowerCase().includes(String(f.value).toLowerCase())
    case 'keyword': return (p.title + ' ' + p.desc).toLowerCase().includes(String(f.value).toLowerCase())
    case 'theme':
      if (f.value === 'home') return p.category === 'Home'
      if (f.value === 'kitchen') return p.category === 'Home'
      if (f.value === 'gamer') return p.category === 'Games'
      if (f.value === 'sports') return p.category === 'Sports'
      return true
    case 'deals': return p.price <= 25
    case 'local': return p.price <= 25 && (kmOf(p) == null || kmOf(p) <= 5)
    case 'rent': return true
    case 'recent': return recent.includes(p.id)
    case 'saved': return saved.includes(p.id)
    default: return true
  }
}

const SHOWCASE_TITLES = { gift: ['Gift them home', "Home favourites they'll actually use"], cook: ['Cook with heart', 'Kitchen gear for people who love to cook'], game: ['Game like a gamer', 'Consoles, controllers and games'], athlete: ['Move like an athlete', 'Sports gear, ready to play'] }

export default function App() {
  const [route, setRoute] = useState('home')
  const [infoKey, setInfoKey] = useState(null)
  const [browse, setBrowse] = useState(null) // {kind, value, title}
  const [category, setCategory] = useState('All')
  const [city, setCity] = useState('All cities')
  const [sort, setSort] = useState('Newest')
  const [query, setQuery] = useState('')
  const [product, setProduct] = useState(null)
  const [rentDays, setRentDays] = useState(3)
  const [user, setUser] = useState(() => load('ziro_user', null))
  const loadedForRef = useRef(userIdOf(load('ziro_user', null)))
  const [saved, setSaved] = useState(() => loadFor('saved', [], load('ziro_user', null)))
  const [watched, setWatched] = useState(() => loadFor('watched', [], load('ziro_user', null)))
  const [userListings, setUserListings] = useState(() => loadFor('mine', [], load('ziro_user', null)))
  const [notifications, setNotifications] = useState(() => loadFor('notes', [], load('ziro_user', null)))
  const [recent, setRecent] = useState(() => loadFor('recent', [], load('ziro_user', null)))
  const [showSignin, setShowSignin] = useState(false)
  const [signinMode, setSigninMode] = useState('signin') // 'signin' | 'create' — both use only Google / Facebook, like eBay
  const [showSnap, setShowSnap] = useState(false)
  const [showSell, setShowSell] = useState(false)
  const [showChat, setShowChat] = useState(null)
  const [notice, setNotice] = useState('')
  const [ads, setAds] = useState(() => loadFor('ads', ADS, load('ziro_user', null)))
  const [adIndex, setAdIndex] = useState(0)
  const [adFade, setAdFade] = useState(false)
  const [payments, setPayments] = useState(() => loadFor('payments', [], load('ziro_user', null)))
  const [cards, setCards] = useState(() => loadFor('cards', [], load('ziro_user', null)))
  const [editId, setEditId] = useState(null)
  const [chatText, setChatText] = useState('')
  const [chats, setChats] = useState(() => loadFor('chats', CHATS, load('ziro_user', null)))
  const [reports, setReports] = useState(() => loadFor('reports', [], load('ziro_user', null)))
  const [checkout, setCheckout] = useState(null) // {label, amount, kind: 'rent'|'buy'|'ad', listingId?, adId?, sellerAccountId?}
  // Stripe (test mode): stripeCfg is null while loading, then
  // {publishableKey, configured}. No publishable key means the demo
  // checkout stays in use and nothing breaks.
  const [stripeCfg, setStripeCfg] = useState(null)
  // The signed-in seller's own connected Stripe account, when they
  // have set payouts up: {accountId}. Stored per user, like the rest.
  const [stripeAcct, setStripeAcct] = useState(() => loadFor('stripe', null, load('ziro_user', null)))
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [stripeError, setStripeError] = useState('')
  const [snapPhoto, setSnapPhoto] = useState(null)
  const [snapCat, setSnapCat] = useState('All')
  const [adForm, setAdForm] = useState({ business: '', title: '', desc: '', type: 'image', link: '', place: 'Home page banner' })
  const [adMedia, setAdMedia] = useState(null)
  const [sellPhoto, setSellPhoto] = useState(null)
  // Where the person looking is (their browser shares it only if they
  // allow it). Used to work out the real distance to each listing.
  const [viewerLoc, setViewerLoc] = useState(null)
  const [form, setForm] = useState({ email: '', store: '', title: '', price: '', desc: '', category: 'Clothing', city: 'Toronto', country: '', condition: 'Used', delivery: 'Pickup', shipping: 5, quantity: 1, specifics: '', listingType: 'For sale', payTypes: ['Card'] })
  const fileRef = useRef(null)
  // Real OAuth return flow (like eBay: Google -> back to ziro).
  const [oauth, setOauth] = useState(null) // {provider, phase, name, email, message}
  const oauthHandledRef = useRef(false)

  // Purge old demo data once: delete every old shared ziro_* key except
  // the signed-in session (ziro_user) and the new v2 keys. A browser that
  // visited the old demo then has no stored ads/listings/chats left.
  useEffect(() => {
    try {
      const dead = []
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('ziro_') && k !== 'ziro_user' && !k.startsWith('ziro_v2_')) dead.push(k) }
      dead.forEach(k => localStorage.removeItem(k))
    } catch { /* ignore */ }
  }, [])
  // Stripe (test mode): learn once whether real checkout is
  // available. Until this answers, the demo checkout stays in use.
  useEffect(() => {
    getStripeConfig()
      .then(setStripeCfg)
      .catch(() => setStripeCfg({ publishableKey: '', configured: false }))
  }, [])
  // Ask once for the visitor's location so distances to listings are
  // real. If they say no, or the browser cannot tell, no distance is
  // shown anywhere — a missing distance is honest, a guessed one is not.
  useEffect(() => {
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(
      pos => setViewerLoc({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => {},
      { timeout: 8000 }
    )
  }, [])
  // Stripe redirect return: after 3D Secure (or similar) Stripe
  // sends the buyer back to /pay?stripe_return=1&payment_intent=…
  // — verify with the SERVER before recording anything. A payment
  // is only marked paid when Stripe itself says it succeeded.
  const stripeReturnHandledRef = useRef(false)
  useEffect(() => {
    if (stripeReturnHandledRef.current) return
    const params = new URLSearchParams(window.location.search)
    const pi = params.get('payment_intent')
    if (!params.get('stripe_return') || !pi) return
    stripeReturnHandledRef.current = true
    const pending = readPendingCheckout()
    ;(async () => {
      try {
        const v = await checkPaymentStatus(pi)
        if (v.paid && pending) completeStripePayment(pending, v)
        else if (v.paid) setNotice('Paid with Stripe (test mode). No real money moved.')
        else setNotice('That Stripe payment did not go through. Nothing was charged.')
      } catch (e) {
        setNotice('Could not check that Stripe payment yet — look in Recent payments, or try again.')
      }
      clearPendingCheckout()
      try { window.history.replaceState({}, '', '/pay') } catch { /* ignore */ }
      goRoute('pay')
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Seller onboarding return: Stripe sends the seller back to
  // /account?stripe=done (or =retry) after the hosted flow.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('stripe') === 'done') {
      setNotice('Stripe payouts setup finished (test mode). Your listings now pay out to you.')
      try { window.history.replaceState({}, '', '/account') } catch { /* ignore */ }
    } else if (params.get('stripe') === 'retry') {
      setNotice('Stripe setup was not finished — you can try again from Your account.')
      try { window.history.replaceState({}, '', '/account') } catch { /* ignore */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // When the signed-in user changes, load THAT user's saved/watched/
  // listings/recent/chats/ads/payments — never another user's. Signed
  // out means empty lists. Declared before the save effects so the
  // load reads the new user's stored data before any save writes.
  useEffect(() => {
    const id = userIdOf(user)
    if (loadedForRef.current === id) return
    loadedForRef.current = id
    if (!user) { setSaved([]); setWatched([]); setUserListings([]); setNotifications([]); setRecent([]); setPayments([]); setCards([]); setAds([]); setReports([]); setChats([]); setStripeAcct(null); return }
    setSaved(loadFor('saved', [], user))
    setWatched(loadFor('watched', [], user))
    setUserListings(loadFor('mine', [], user))
    setNotifications(loadFor('notes', [], user))
    setRecent(loadFor('recent', [], user))
    setPayments(loadFor('payments', [], user))
    setCards(loadFor('cards', [], user))
    setAds(loadFor('ads', ADS, user))
    setReports(loadFor('reports', [], user))
    setChats(loadFor('chats', CHATS, user))
    setStripeAcct(loadFor('stripe', null, user))
  }, [user])
  useEffect(() => { if (user) save(perKey('saved', user), saved) }, [saved, user])
  useEffect(() => { if (user) save(perKey('watched', user), watched) }, [watched, user])
  useEffect(() => { if (user) save(perKey('mine', user), userListings) }, [userListings, user])
  useEffect(() => { if (user) save(perKey('notes', user), notifications) }, [notifications, user])
  useEffect(() => { if (user) save(perKey('recent', user), recent) }, [recent, user])
  useEffect(() => save('ziro_user', user), [user])
  useEffect(() => { if (user) save(perKey('payments', user), payments) }, [payments, user])
  useEffect(() => { if (user) save(perKey('cards', user), cards) }, [cards, user])
  useEffect(() => { if (user) save(perKey('stripe', user), stripeAcct) }, [stripeAcct, user])
  useEffect(() => { if (user) save(perKey('ads', user), ads) }, [ads, user])
  useEffect(() => { if (user) save(perKey('reports', user), reports) }, [reports, user])
  useEffect(() => { if (user) save(perKey('chats', user), chats) }, [chats, user])

  // --- Real Google / Facebook sign-in (OAuth, like eBay) ---
  // Start: send the user to Google's / Facebook's own official page
  // with ziro's client ID, asking it to come back to ziro.site (or the
  // Vercel preview) at /signin/<provider>/cb with a one-time code.
  // Return: that code is swapped for name + email by the server
  // function in /api/auth/<provider>.js — the secret never leaves
  // the server, and no password is ever typed into ziro.
  function oauthState() {
    const s = Math.random().toString(36).slice(2) + Date.now().toString(36)
    try { sessionStorage.setItem('ziro_oauth_state', s) } catch { /* ignore */ }
    return s
  }
  async function getOAuthConfig() {
    try {
      const res = await fetch('/api/auth/config')
      if (!res.ok) return {}
      return await res.json()
    } catch { return {} }
  }
  function oauthNotSetUp(provider) {
    const name = provider === 'google' ? 'Google' : 'Facebook'
    alert(`${name} sign-in is not set up yet. An adult needs to add the ${name} keys in Vercel, under Settings > Environment Variables.`)
  }
  async function startGoogle() {
    // Fetch the public Google client ID from ziro's own server, then
    // send the user to GOOGLE'S OWN official sign-in page
    // (accounts.google.com/o/oauth2/v2/auth). Ziro never shows a
    // Google sign-in page of its own — Google does that part.
    const { googleClientId } = await getOAuthConfig()
    if (!googleClientId) { oauthNotSetUp('google'); return }
    const redirectUri = window.location.origin + '/signin/google/cb'
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state: oauthState(),
    })
    window.location.href = url
  }
  async function startFacebook() {
    // Same as Google: fetch the public Facebook app ID, then send
    // the user to FACEBOOK'S OWN official sign-in page
    // (facebook.com/v20.0/dialog/oauth). Ziro never shows a
    // Facebook sign-in page of its own.
    const { facebookAppId } = await getOAuthConfig()
    if (!facebookAppId) { oauthNotSetUp('facebook'); return }
    const redirectUri = window.location.origin + '/signin/fb/cb'
    const url = 'https://www.facebook.com/v20.0/dialog/oauth?' + new URLSearchParams({
      client_id: facebookAppId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'public_profile',
      state: oauthState(),
    })
    window.location.href = url
  }
  async function finishOAuth(provider) {
    const params = new URLSearchParams(window.location.search)
    const label = provider === 'google' ? 'Google' : 'Facebook'
    if (params.get('error')) {
      setOauth({ provider, phase: 'error', message: `${label} sign-in was cancelled. You can try again.` })
      setShowSignin(true)
      return
    }
    const code = params.get('code')
    if (!code) {
      setOauth({ provider, phase: 'error', message: `No sign-in code came back from ${label}. Please try signing in again.` })
      setShowSignin(true)
      return
    }
    let savedState = null
    try { savedState = sessionStorage.getItem('ziro_oauth_state') } catch { /* ignore */ }
    if (savedState && params.get('state') && params.get('state') !== savedState) {
      setOauth({ provider, phase: 'error', message: 'That sign-in did not match this browser. Please try signing in again.' })
      setShowSignin(true)
      return
    }
    try { sessionStorage.removeItem('ziro_oauth_state') } catch { /* ignore */ }
    setOauth({ provider, phase: 'fetching', message: `Signing you in with ${label}…` })
    setShowSignin(true)
    try {
      // Facebook's callback path is /signin/fb/cb, not /signin/facebook/cb —
      // the code was issued for that exact address, so the token swap
      // must send the same one back, or Facebook rejects it.
      const cbPath = provider === 'facebook' ? '/signin/fb/cb' : '/signin/google/cb'
      const res = await fetch(`/api/auth/${provider}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, redirectUri: window.location.origin + cbPath }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || (!data.email && !data.name)) {
        setOauth({ provider, phase: 'error', message: data.message || `Sign-in with ${label} did not work. Please try again.` })
        return
      }
      // eBay-style: after Google/Facebook sends you back, show a
      // "Create an account" page with the name + email they sent,
      // and one Create account button — like eBay's Register page.
      // Tapping it signs you in and goes to the homepage.
      setOauth({ provider, phase: 'confirm', name: data.name || (data.email ? data.email.split('@')[0] : label), email: data.email })
      setShowSignin(true)
      try { window.history.replaceState({}, '', '/') } catch { /* ignore */ }
    } catch (e) {
      setOauth({ provider, phase: 'error', message: 'Could not reach ziro to finish signing in. Check your connection and try again.' })
    }
  }
  function confirmOAuthAccount() {
    if (!oauth || oauth.phase !== 'confirm') return
    const label = oauth.provider === 'google' ? 'Google' : 'Facebook'
    setUser({ name: oauth.name || label, email: oauth.email, how: label })
    setOauth(null)
    setShowSignin(false)
    goRoute('home')
  }
  // On load, catch the return from Google / Facebook.
  useEffect(() => {
    if (oauthHandledRef.current) return
    const path = window.location.pathname
    const provider = path === '/signin/google/cb' ? 'google' : path === '/signin/fb/cb' ? 'facebook' : null
    if (!provider) return
    oauthHandledRef.current = true
    finishOAuth(provider)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const liveAds = useMemo(() => ads.filter(a => a.status === 'LIVE').sort((a, b) => (b.clicks || 0) - (a.clicks || 0)), [ads])
  useEffect(() => {
    if (liveAds.length < 2) return
    const t = setInterval(() => {
      setAdFade(true)
      setTimeout(() => { setAdIndex(i => (i + 1) % liveAds.length); setAdFade(false) }, 1400)
    }, 7000)
    return () => clearInterval(t)
  }, [liveAds.length])
  const ad = liveAds.length ? liveAds[adIndex % liveAds.length] : null

  const all = useMemo(() => [...userListings, ...LISTINGS], [userListings])
  const citiesWithListings = useMemo(() => ['All cities', ...new Set([...CITIES, 'Canada', 'USA', 'United States', 'UK', 'United Kingdom', 'France', 'Germany', 'Japan', 'Australia', 'India', 'UAE', ...all.flatMap(p => [p.city, p.country]).filter(Boolean)])], [all])
  const filtered = useMemo(() => {
    let list = all.filter(p => matchesFilter(p, browse, saved, recent, kmOf) && (category === 'All' || !browse || browse.kind !== 'cat' || p.category === category) && (city === 'All cities' || p.city.toLowerCase().includes(city.toLowerCase()) || (p.country || '').toLowerCase().includes(city.toLowerCase())))
    if (browse && browse.kind === 'cat') list = all.filter(p => matchesFilter(p, browse, saved, recent, kmOf) && (city === 'All cities' || p.city.toLowerCase().includes(city.toLowerCase()) || (p.country || '').toLowerCase().includes(city.toLowerCase())))
    if (sort === 'Price low to high') list = [...list].sort((a, b) => a.price - b.price)
    if (sort === 'Price high to low') list = [...list].sort((a, b) => b.price - a.price)
    if (sort === 'Nearest') list = [...list].sort((a, b) => (kmOf(a) ?? Infinity) - (kmOf(b) ?? Infinity))
    if (sort === 'Newest') list = [...list].sort((a, b) => b.id - a.id)
    return list
  }, [all, browse, category, city, sort, saved, recent, viewerLoc])
  const bestDeals = useMemo(() => [...all].sort((a, b) => a.price - b.price).slice(0, 8), [all])
  const rentals = useMemo(() => [...all].filter(p => p.listingType !== 'For sale').sort((a, b) => a.price - b.price || b.id - a.id).slice(0, 8), [all])
  const localDeals = useMemo(() => all.filter(p => p.price <= 25 && (kmOf(p) == null || kmOf(p) <= 5)).sort((a, b) => (kmOf(a) ?? Infinity) - (kmOf(b) ?? Infinity)), [all, viewerLoc])
  const unread = notifications.filter(n => !n.read).length

  // Real distance from the viewer to a listing, in whole km — or null
  // when it cannot be worked out (no location, or an unknown city).
  function kmOf(p) {
    if (!viewerLoc) return null
    const c = CITY_COORDS[p.city]
    if (!c) return null
    return Math.round(kmBetween(viewerLoc.lat, viewerLoc.lon, c[0], c[1]))
  }

  function openProduct(p) {
    // Your own opens do not count as views — only other people looking
    // at your listing count.
    const isOwn = user && p.seller === '@' + user.name.toLowerCase().replace(/\s+/g, '_')
    const withClick = isOwn ? p : { ...p, clicks: (p.clicks || 0) + 1 }
    if (!isOwn) {
      if (p.seed) { /* seed clicks are session-only */ } else setUserListings(u => u.map(x => x.id === p.id ? withClick : x))
    }
    setProduct(withClick); setRentDays(3); setRoute('product')
    // Recently viewed is per signed-in user only — signed-out visitors
    // can inspect a listing, but nothing is recorded for them.
    if (user) setRecent(r => [p.id, ...r.filter(id => id !== p.id)].slice(0, 8))
    window.scrollTo(0, 0)
  }
  // Login gate: signed-out visitors can look around, but any click that
  // DOES something sends them to the sign-in modal instead.
  function needLogin() { if (user) return false; openSignin('signin'); return true }
  function openSell() { if (needLogin()) return; setForm(f => ({ ...f, email: user?.email || f.email })); setShowSell(true) }
  function startCheckout(c) { if (needLogin()) return; setCheckout(c); setStripeError(''); goRoute('pay') }
  function toggleSave(id) { if (needLogin()) return; setSaved(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]) }
  function toggleWatch(id) { if (needLogin()) return; setWatched(w => w.includes(id) ? w.filter(x => x !== id) : [...w, id]) }
  function goBrowse(f) { setBrowse(f || null); setCategory(f && f.kind === 'cat' ? f.value : 'All'); if (f && f.kind === 'deals') setSort('Price low to high'); if (f && f.kind === 'local') setSort('Nearest'); setRoute('browse'); setInfoKey(null); window.scrollTo(0, 0) }
  function goInfo(key) { setInfoKey(key); setRoute('info'); window.scrollTo(0, 0) }
  const PROTECTED_ROUTES = ['saved', 'alerts', 'chat', 'ads', 'pay', 'mine']
  function goRoute(r) { if (!user && PROTECTED_ROUTES.includes(r)) { openSignin('signin'); return } setRoute(r); setInfoKey(null); window.scrollTo(0, 0) }
  function openFooterLink(target) {
    if (target === 'all') return goBrowse(null)
    if (target === 'rent') return goBrowse({ kind: 'rent', title: 'Rent It' })
    if (target === 'best') return goBrowse({ kind: 'deals', title: 'Best deals' })
    if (target === 'local') return goBrowse({ kind: 'local', title: 'Local deals near you' })
    if (target === 'recent') return goBrowse({ kind: 'recent', title: 'Recently viewed' })
    if (target === 'saved') return goRoute('saved')
    if (target === 'alerts') return goRoute('alerts')
    if (target === 'pay') return goRoute('pay')
    if (target === 'sell') return openSell()
    if (target === 'your') return goRoute('mine')
    if (target === 'snap') return setShowSnap(true)
    if (target === 'ads') return goRoute('ads')
    if (target === 'chat') return goRoute('chat')
    if (target.startsWith('info:')) return goInfo(target.slice(5))
    if (target.startsWith('hub:')) return goInfo(target.slice(4))
    if (target.startsWith('theme:')) { const v = target.slice(6); const t = v === 'home' ? 'Gift them home' : v === 'kitchen' ? 'Cook with heart' : v === 'gamer' ? 'Game like a gamer' : 'Move like an athlete'; return goBrowse({ kind: 'theme', value: v, title: t }) }
  }
  function submitSell(e) {
    e.preventDefault()
    if (needLogin()) return
    if (!form.title || !form.price || Number(form.price) <= 0) return alert('Add a title and a price over $0.')
    const price = Number(form.price)
    const item = { id: Date.now(), title: form.title, price, rentPerDay: rentOf(price), rentDeposit: depOf(price), category: form.category, city: form.city, condition: form.condition, seller: user ? '@' + user.name.toLowerCase().replace(/\s+/g, '_') : '@you', time: 'Just now', photo: sellPhoto || '/assets/mysterybox.jpg', group: groupOf(form.title, form.category), desc: form.desc || 'Listed on ziro.', delivery: form.delivery, shipping: form.delivery === 'Shipping' ? Number(form.shipping || 0) : 0, specs: form.specifics || '', clicks: 0, seed: false, store: form.store, email: form.email, quantity: Number(form.quantity || 1), listingType: form.listingType, country: form.country, payTypes: form.payTypes, stripeAccountId: stripeAcct && stripeAcct.accountId ? stripeAcct.accountId : null }
    setUserListings(u => [item, ...u]); setShowSell(false); setSellPhoto(null)
    setForm({ email: '', store: '', title: '', price: '', desc: '', category: 'Clothing', city: 'Toronto', country: '', condition: 'Used', delivery: 'Pickup', shipping: 5, quantity: 1, specifics: '', listingType: 'For sale', payTypes: ['Card'] })
    goRoute('mine')
  }
  // Edit saves every field of a listing — photo, category, city,
  // shipping and all — so a seller never has to delete and re-list
  // just to fix one thing.
  function saveEdit(id, patch) {
    if (needLogin()) return
    const old = userListings.find(p => p.id === id)
    if (old && patch.price < old.price && watched.includes(id)) {
      setNotifications(n => [{ id: Date.now(), text: `Price drop: ${old.title} is now $${patch.price}`, read: false }, ...n])
    }
    setUserListings(u => u.map(p => p.id === id ? { ...p, ...patch, rentPerDay: rentOf(patch.price), rentDeposit: depOf(patch.price), group: groupOf(patch.title, patch.category) } : p))
    setEditId(null)
  }
  function deleteListing(id) { if (needLogin()) return; if (confirm('Delete this listing?')) setUserListings(u => u.filter(p => p.id !== id)) }
  function luhn(num) { let s = 0, alt = false; for (let i = num.length - 1; i >= 0; i--) { let d = +num[i]; if (alt) { d *= 2; if (d > 9) d -= 9 } s += d; alt = !alt } return num.length >= 15 && s % 10 === 0 }
  function addCard(e) {
    e.preventDefault()
    if (needLogin()) return
    const f = new FormData(e.target)
    const num = String(f.get('number')).replace(/\s+/g, '')
    if (!luhn(num)) return alert('Check the card number.')
    setCards(c => [...c, { brand: num.startsWith('4') ? 'Visa' : num.startsWith('5') ? 'Mastercard' : 'Card', last4: num.slice(-4), expiry: f.get('expiry') }])
    e.target.reset()
  }
  function payCheckout() {
    if (needLogin()) return
    const card = cards[0]
    if (!checkout) return
    if (!card) return alert('Add a payment method first (Pay page). This demo stores only card brand, last 4 and expiry — no real money moves.')
    setPayments(p => [{ id: Date.now(), label: checkout.label, amount: checkout.amount, date: new Date().toLocaleDateString() }, ...p])
    if (checkout.adId) setAds(a => a.map(x => x.id === checkout.adId ? { ...x, status: 'LIVE' } : x))
    setNotice('Paid (demo). No real money moved.')
    setCheckout(null)
  }
  // Called ONLY after the server confirms a Stripe payment
  // succeeded (see the redirect-return effect above). Records the
  // payment locally and flips a paid ad to LIVE — the same two
  // things the demo payCheckout does, but for a verified (test-mode)
  // Stripe payment. The payment record notes how it was paid.
  function completeStripePayment(pending, verified) {
    setPayments(p => [{ id: Date.now(), label: pending.label, amount: pending.amount, date: new Date().toLocaleDateString(), via: 'Stripe (test)', paymentIntent: verified.id }, ...p])
    if (pending.adId) setAds(a => a.map(x => x.id === pending.adId ? { ...x, status: 'LIVE' } : x))
    setNotice('Paid with Stripe (test mode). No real money moved.')
    setCheckout(null)
  }
  function openSignin(mode) { setSigninMode(mode === 'create' ? 'create' : 'signin'); setOauth(null); setShowSignin(true) }
  function doSearch() { const q = query.trim(); if (!q) { goBrowse(null); return } goBrowse({ kind: 'keyword', value: q, title: `Results for \u201c${q}\u201d` }) }
  function messageSeller(p) {
    if (needLogin()) return
    const existing = chats.find(c => c.user === p.seller)
    if (existing) { setShowChat(existing); goRoute('chat'); return }
    const thread = { id: Date.now(), user: p.seller, item: `${p.title} $${p.price}`, messages: [{ from: 'me', text: `Hi! Is the ${p.title} still available?` }] }
    setChats(cs => [thread, ...cs]); setShowChat(thread); goRoute('chat')
  }
  function submitAd(e) {
    e.preventDefault()
    if (needLogin()) return
    if (!adForm.business || !adForm.title) return alert('Add a business name and an ad title.')
    const price = adForm.type === 'video' ? 2.99 : 0.99
    const item = { id: Date.now(), business: adForm.business, title: adForm.title, desc: adForm.desc, type: adForm.type, media: adMedia || null, listingId: null, place: adForm.place, clicks: 0, price, status: 'PENDING' }
    setAds(a => [...a, item]); setAdMedia(null); setAdForm({ business: '', title: '', desc: '', type: 'image', link: '', place: 'Home page banner' })
    setNotice('Ad submitted. It stays PENDING and invisible until paid, then it goes LIVE.')
  }
  function onPhotoFile(e, setter) {
    const f = e.target.files && e.target.files[0]
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => setter(String(reader.result))
    reader.readAsDataURL(f)
  }

  const recs = query ? all.filter(p => (p.title + ' ' + p.desc).toLowerCase().includes(query.toLowerCase())).slice(0, 5) : all.slice(0, 5)
  const info = infoKey ? INFO[infoKey] : null

  return (
    <div>
      <header>
        <div className="utilbar">
          <span>Hi! {user ? <b>{user.name}</b> : <><button className="linklike" onClick={() => openSignin('signin')}>Sign in</button> or <button className="linklike" onClick={() => openSignin('create')}>register</button></>}</span>
          <button className="linklike" onClick={() => goBrowse({ kind: 'best', title: 'Best deals' })}>Deals</button>
          <button className="linklike" onClick={() => goInfo('contact')}>Help &amp; Contact</button>
          <span className="utilright">
            <button className="utilicon" onClick={() => goRoute('alerts')} aria-label="Alerts">Alerts{unread ? <span className="badge">{unread}</span> : ''}</button>
            <button className="utilicon" onClick={() => goRoute('pay')} aria-label="Pay">Pay</button>
          </span>
        </div>
        <div className="topbar">
          <button className="logo" onClick={() => goRoute('home')} aria-label="ziro home"><img src="/assets/logo.png" alt="ziro" /></button>
          <button className="shopby" onClick={() => goBrowse({ kind: 'cat', value: 'All', title: 'All listings' })}>Shop by<br />category ▾</button>
          <div className="searchbar">
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search for anything" aria-label="Search for items" onKeyDown={e => { if (e.key === 'Enter') doSearch() }} />
            <button className="snapbtn" title="SNAP IT" aria-label="SNAP IT" onClick={() => setShowSnap(true)}><ScanIcon /></button>
            <select className="catselect" value={category} onChange={e => goBrowse({ kind: 'cat', value: e.target.value, title: e.target.value === 'All' ? 'All listings' : e.target.value })} aria-label="All Categories">{CATEGORIES.map(c => <option key={c} value={c}>{c === 'All' ? 'All Categories' : c}</option>)}</select>
          </div>
          <button className="searchbtn" onClick={doSearch}>Search</button>
          <button className="linklike adv" onClick={() => goBrowse({ kind: 'cat', value: 'All', title: 'All listings' })}>Advanced</button>
          <button className="sellbtn" onClick={() => openSell()}>SELL +</button>
          <button className="adsbtn" onClick={() => goRoute('ads')}>Ads · from $0.99</button>
          {user && <button className="acctbtn" onClick={() => goRoute('account')} aria-label="Your account">{user.name[0].toUpperCase()}</button>}
        </div>
        <div className="row2">
          <button onClick={() => goRoute('saved')}>Saved {saved.length ? `(${saved.length})` : ''}</button>
          <button onClick={() => goRoute('alerts')}>Alerts {unread ? <span className="badge">{unread}</span> : ''}</button>
          <button onClick={() => goRoute('chat')}>Chat</button>
          <button onClick={() => goRoute('pay')}>Pay</button>
          {user ? <button onClick={() => goRoute('account')}>{user.name}</button> : <>
            <button className="login" onClick={() => openSignin('signin')}>Log in</button>
            <button className="signin" onClick={() => openSignin('signin')}>Sign in</button>
          </>}
        </div>
        <div className="cats">{CATEGORIES.map(c => <button key={c} className={category === c && route === 'browse' ? 'on' : ''} onClick={() => goBrowse({ kind: 'cat', value: c, title: c === 'All' ? 'All listings' : c })}>{c}</button>)}</div>
      </header>
      {notice && <div className="wrap" style={{ marginTop: 8 }}><div className="panel" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{notice}</span><button className="btn ghost" onClick={() => setNotice('')}>OK</button></div></div>}

      {query && route === 'home' && recs.length > 0 && <div className="wrap"><div className="panel"><b>Recommendations</b>{recs.map(p => <div key={p.id} className="rec" role="button" onClick={() => openProduct(p)}><img src={p.photo} alt="" /> {p.title} — ${p.price}</div>)}</div></div>}

      {route === 'home' && <>
        <div className="wrap">
          <div className="banner">
            <div className="b-txt"><h1>List it, Sell it</h1><p>Snap your sneakers, post them, get paid. That fast.</p><button onClick={() => openSell()}>List yours right now!</button></div>
            <img className="b-photo" src="/assets/banner.jpg" alt="Person taking a photo of sneakers they want to sell" />
          </div>

          <section>
            <div className="sec-head"><h2>Rent It</h2><button className="seeall" onClick={() => goBrowse({ kind: 'rent', title: 'Rent It' })}>Browse rentals</button></div>
            <p className="sec-sub">Instead of buying, rent it by the day — daily rate on every card, plus a refundable deposit</p>
            {rentals.length === 0 ? <p className="empty">No rentals yet — be the first to list something!</p> : <div className="hscroll">{rentals.map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div>}
          </section>

          {ad && <div className="adspot" style={{ opacity: adFade ? 0 : 1 }} aria-label="Featured spotlight">
            {ad.media && <div className="ad-art">
              {ad.type === 'video' && String(ad.media).endsWith('.mp4')
                ? <video src={ad.media} autoPlay muted loop playsInline />
                : <img src={ad.media} alt={ad.title} />}
            </div>}
            <div className="ad-txt">
              <div className="ad-biz">{ad.business}</div>
              <div className="ad-title">{ad.title}</div>
              <p>{ad.desc}</p>
              {all.find(x => x.id === ad.listingId) && <button className="btn teal" onClick={() => { if (needLogin()) return; setAds(a => a.map(x => x.id === ad.id ? { ...x, clicks: x.clicks + 1 } : x)); const p = all.find(x => x.id === ad.listingId); if (p) openProduct(p) }}>See listing</button>}
              <div className="ad-meta"><span>{ad.place}</span><span>·</span><span>{ad.clicks} clicks</span></div>
            </div>
          </div>}

          {SHOWCASE.map(s => <section key={s.key}>
            <div className="sec-head"><h2>{SHOWCASE_TITLES[s.key][0]}</h2><button className="seeall" onClick={() => goBrowse({ kind: 'theme', value: s.key === 'gift' ? 'home' : s.key === 'cook' ? 'kitchen' : s.key === 'game' ? 'gamer' : 'sports', title: SHOWCASE_TITLES[s.key][0] })}>See all</button></div>
            <p className="sec-sub">{SHOWCASE_TITLES[s.key][1]}</p>
            <div className="tiles">{s.tiles.map(([label, asset, f]) => {
              const count = all.filter(p => matchesFilter(p, f.kind === 'group' ? { kind: 'group', value: f.value } : { kind: 'keyword', value: f.value }, saved, recent)).length
              return <button key={label} className="tile" onClick={() => goBrowse(f.kind === 'group' ? { kind: 'group', value: f.value, title: label } : { kind: 'keyword', value: f.value, title: label })}>
                <img src={`/assets/${asset}.jpg`} alt={label} /><b>{label}</b><span>{count} listings</span>
              </button>
            })}</div>
          </section>)}

          <section>
            <div className="sec-head"><h2>Best deals</h2><button className="seeall" onClick={() => goBrowse({ kind: 'deals', title: 'Best deals' })}>See all</button></div>
            <p className="sec-sub">The lowest prices on ZIRO right now</p>
            {bestDeals.length === 0 ? <p className="empty">No best deals yet — be the first to list something!</p> : <div className="hscroll">{bestDeals.map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div>}
          </section>

          {recent.length > 0 && <section>
            <div className="sec-head"><h2>Recently viewed</h2><button className="seeall" onClick={() => goBrowse({ kind: 'recent', title: 'Recently viewed' })}>See all</button></div>
            <div className="hscroll">{recent.map(id => all.find(p => p.id === id)).filter(Boolean).map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div>
            <button className="btn ghost" onClick={() => { if (needLogin()) return; setRecent([]) }}>Clear history</button>
          </section>}

          <section>
            <div className="sec-head"><h2>Local deals near you</h2><button className="seeall" onClick={() => goBrowse({ kind: 'local', title: 'Local deals near you' })}>See all</button></div>
            {viewerLoc ? <p className="sec-sub">Listings $25 and under within 5 km of you, nearest first</p> : <p className="sec-sub">Listings $25 and under — share your location to see how near each one is</p>}
            {localDeals.length === 0 ? <p className="empty">No local deals yet — be the first to list something!</p> : <div className="hscroll">{localDeals.map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div>}
          </section>

        </div>
      </>}

      {route === 'browse' && <div className="wrap">
        <h2>{browse ? browse.title : 'All listings'}</h2>
        <div className="filters">
          <input list="citylist" value={city} onChange={e => setCity(e.target.value)} placeholder="Search a city or country" aria-label="Search cities or countries" />
          <datalist id="citylist">{citiesWithListings.map(c => <option key={c} value={c} />)}</datalist>
          <select value={sort} onChange={e => setSort(e.target.value)}><option>Newest</option><option>Price low to high</option><option>Price high to low</option><option>Nearest</option></select>
          <span className="small">{filtered.length} listings</span>
        </div>
        {browse && browse.kind === 'recent' && recent.length > 0 && <p><button className="btn ghost" onClick={() => { if (needLogin()) return; setRecent([]) }}>Clear history</button></p>}
        {filtered.length === 0 && <p className="empty">{city !== 'All cities' ? `No listings in ${city} yet — be the first to list something here! ` : 'No listings yet — be the first to list something! '}<button className="btn teal" onClick={() => openSell()}>List yours right now!</button></p>}
        <div className="grid">{filtered.map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div>
      </div>}

      {route === 'product' && product && <div className="wrap">
        <button className="btn ghost" onClick={() => goRoute('home')}>← Back</button>
        <div className="panel">
          <img className="prod-photo" src={product.photo || '/assets/mysterybox.jpg'} alt={product.title} />
          <h2>{product.title}</h2><p className="price" style={{ fontSize: 24 }}>${product.price}</p>
          <p>{product.desc}</p>
          <p className="small">{product.listingType ? `${product.listingType} · ` : ''}{product.condition} · {product.city} · {product.seller} · {product.time} · {Number(product.shipping) > 0 ? `Shipping $${product.shipping}` : 'Pickup only'}{kmOf(product) != null ? ` · ${kmOf(product)} km away` : ''}{product.clicks ? ` · ${product.clicks} views` : ''}{product.payTypes && product.payTypes.length ? ` · Accepts: ${product.payTypes.join(', ')}` : ''}</p>
          {product.specs && <p className="small"><b>Item specifics:</b> {product.specs}</p>}
          <button className="btn ghost" onClick={() => toggleSave(product.id)}>{saved.includes(product.id) ? '♥ Saved' : '♡ Save'}</button>{' '}
          <button className="btn ghost" onClick={() => toggleWatch(product.id)}>{watched.includes(product.id) ? '✓ Watching' : 'Watch'}</button>{' '}
          <button className="btn ghost" onClick={() => { if (needLogin()) return; navigator.clipboard?.writeText(SITE + '/listing/' + product.id); alert('Link copied to share.') }}>Share</button>{' '}
          <button className="btn ghost" onClick={() => { if (needLogin()) return; const r = prompt('Report this listing — what is wrong? (e.g. scam, wrong item, rude seller, other)'); if (r) { setReports(x => [...x, { id: Date.now(), listing: product.title, reason: r }]); alert('Thanks. Your report was sent.') } }}>Report</button>
        </div>
        {product.listingType === 'For sale' ? <div className="panel"><h3>For sale</h3><p>This item is for sale at ${product.price}. Message the seller if you have a question.</p></div> : <div className="panel"><h3>Rent It</h3>
          <p>Rent it · ${product.rentPerDay}/day · Refundable deposit ${product.rentDeposit} (half the buy price)</p>
          <div className="filters">{[1, 3, 7, 14, 30].map(d => <button key={d} className={'btn ' + (rentDays === d ? '' : 'ghost')} onClick={() => setRentDays(d)}>{d} day{d > 1 ? 's' : ''}</button>)}</div>
          <p><b>Total: ${product.rentPerDay * rentDays + product.rentDeposit}</b> ({rentDays} days × ${product.rentPerDay} + ${product.rentDeposit} deposit)</p>
          <button className="btn teal" onClick={() => startCheckout({ label: `Rent: ${product.title} (${rentDays} days)`, amount: product.rentPerDay * rentDays + product.rentDeposit, kind: 'rent', listingId: product.id, sellerAccountId: product.stripeAccountId || null })}>Rent It</button>
          <p className="small">No Buy Now — Rent It is the way to get this item.</p>
        </div>}
        <div className="panel"><button className="btn" onClick={() => messageSeller(product)}>Message Seller</button></div>
        <div className="panel"><h3>Seller Reviews</h3>{(REVIEWS[sellerKey(product.seller)] || []).length === 0 ? <p>No reviews yet.</p> : (REVIEWS[sellerKey(product.seller)] || []).map((r, i) => <p key={i}>{'★'.repeat(r[1] ?? r.stars)} {r[0] ?? r.user} — {r[2] ?? r.text}</p>)}</div>
        <div className="panel"><h3>Seller Profile</h3><p>{product.seller}</p><div className="grid">{all.filter(p => p.seller === product.seller && p.id !== product.id).slice(0, 4).map(p => <Card key={p.id} p={p} saved={saved.includes(p.id)} onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div></div>
      </div>}

      {route === 'saved' && <div className="wrap"><h2>Saved items</h2>{saved.length === 0 && <p>No saved items yet. Tap the heart on a listing.</p>}<div className="grid">{all.filter(p => saved.includes(p.id)).map(p => <Card key={p.id} p={p} saved onSave={toggleSave} onOpen={openProduct} onWatch={toggleWatch} watched={watched.includes(p.id)} />)}</div><h2>Watching</h2>{watched.length === 0 ? <p>Nothing watched yet. Watch a listing and you will be told if its price drops.</p> : all.filter(p => watched.includes(p.id)).map(p => <p key={p.id}><img src={p.photo} alt="" style={{ width: 40, height: 40, objectFit: 'cover', verticalAlign: 'middle' }} /> {p.title} — ${p.price}</p>)}</div>}

      {route === 'mine' && <div className="wrap"><h2>Your listings</h2>{userListings.length === 0 && <p>You have not listed anything yet.</p>}{userListings.map(p => <div key={p.id} className="panel"><img src={p.photo} alt="" style={{ width: 60, height: 60, objectFit: 'cover', verticalAlign: 'middle' }} /> <b>{p.title} — ${p.price}</b>{' '}<button className="btn ghost" onClick={() => openProduct(p)}>View</button>{' '}<button className="btn ghost" onClick={() => setEditId(editId === p.id ? null : p.id)}>{editId === p.id ? 'Close edit' : 'Edit'}</button>{' '}<button className="btn ghost" onClick={() => deleteListing(p.id)}>Delete</button>{editId === p.id && <EditForm p={p} onSave={saveEdit} onPhotoFile={onPhotoFile} />}</div>)}<p className="small">Only listings you create here appear here. Use View, Edit or Delete on a listing to manage it.</p></div>}

      {route === 'alerts' && <div className="wrap"><h2>Notifications</h2><button className="btn ghost" onClick={() => setNotifications(n => n.map(x => ({ ...x, read: true })))}>Mark all read</button>{' '}<button className="btn ghost" onClick={() => setNotifications([])}>Clear</button>{notifications.length === 0 && <p>No notifications yet. Watch a listing and you will be told if its price drops.</p>}{notifications.map(n => <p key={n.id}>{n.read ? '' : '● '}{n.text}</p>)}</div>}

      {route === 'chat' && <div className="wrap"><h2>Chat</h2>{chats.length === 0 && <p>No chats yet. Message a seller from a listing to start chatting.</p>}{chats.map(c => <div key={c.id} className="panel" role="button" onClick={() => setShowChat(c)}><b>{c.user}</b> — {c.item}<p className="small">{c.messages.length ? c.messages[c.messages.length - 1].text : 'Say hello to start chatting.'}</p></div>)}
        {showChat && <div className="panel"><h3>{showChat.user}</h3>{showChat.messages.map((m, i) => <p key={i}><b>{m.from === 'me' ? 'You' : showChat.user}:</b> {m.text}</p>)}<input value={chatText} onChange={e => setChatText(e.target.value)} placeholder="Type a message" /><button className="btn" onClick={() => { if (needLogin()) return; if (!chatText) return; const msg = { from: 'me', text: chatText }; setChats(cs => cs.map(c => c.id === showChat.id ? { ...c, messages: [...c.messages, msg] } : c)); setShowChat(s => ({ ...s, messages: [...s.messages, msg] })); setChatText('') }}>Send</button></div>}
      </div>}

      {route === 'ads' && <div className="wrap"><h2>Advertise</h2><p className="small">Image ad $0.99 · Video ad $2.99. Ads stay PENDING and invisible until paid, then go LIVE. Ads show only on the home page banner. Clicks are tracked — the most-clicked ads show first.</p>
        {ads.length === 0 && <p>No ads yet. Submit your first ad below.</p>}
        {ads.map(a => <div key={a.id} className="panel"><b>{a.business}</b> — {a.title} · {a.status} · {a.clicks} clicks · ${a.price}<br />{a.status === 'PENDING' && <button className="btn" onClick={() => startCheckout({ label: `Ad: ${a.business}`, amount: a.price, adId: a.id, kind: 'ad' })}>{stripeCfg && stripeCfg.publishableKey ? `Pay $${a.price}` : `Pay $${a.price} (demo)`}</button>}{' '}<button className="btn ghost" onClick={() => { if (needLogin()) return; setAds(x => x.filter(y => y.id !== a.id)) }}>Delete</button></div>)}
        <div className="panel"><h3>Advertise yours</h3><form onSubmit={submitAd}>
          <label>Business / item name</label><input value={adForm.business} onChange={e => setAdForm({ ...adForm, business: e.target.value })} />
          <label>Ad title</label><input value={adForm.title} onChange={e => setAdForm({ ...adForm, title: e.target.value })} />
          <label>Description</label><textarea value={adForm.desc} onChange={e => setAdForm({ ...adForm, desc: e.target.value })} />
          <label>Ad type</label><select value={adForm.type} onChange={e => setAdForm({ ...adForm, type: e.target.value })}><option value="image">Image ad — $0.99</option><option value="video">Video ad — $2.99</option></select>
          <label>{adForm.type === 'video' ? 'Video' : 'Photo'}</label>
          <input type="file" accept={adForm.type === 'video' ? 'video/*' : 'image/*'} onChange={e => onPhotoFile(e, setAdMedia)} />
          {adMedia && <p className="small">Your {adForm.type === 'video' ? 'video' : 'photo'} is attached.</p>}
          <label>Link / contact</label><input value={adForm.link} onChange={e => setAdForm({ ...adForm, link: e.target.value })} placeholder="yourshop.example" />
          <p className="small">Ads show only on the home page banner.</p>
          <button className="btn">Submit ad</button>
        </form></div>
        <div className="panel"><h3>Seller tips</h3><p>ziro takes 10% from every sale. Price your item 10% higher than the amount you want to keep — on a $100 sale, $10 goes to ziro and you keep $90.</p></div>
      </div>}

      {route === 'pay' && <div className="wrap"><h2>Payment methods</h2>
        {stripeCfg && stripeCfg.publishableKey
          ? <p className="small">Secure checkout through Stripe (test mode — no real money moves yet). Card details go to Stripe, never to ziro.</p>
          : <p className="small">Demo checkout — no real money moves. Only card brand, last 4 digits and expiry are stored.</p>}
        {checkout && (stripeCfg && stripeCfg.publishableKey
          ? <div className="panel"><h3>Checkout</h3>{stripeError && <p>{stripeError}</p>}<Suspense fallback={<p>Loading secure checkout…</p>}><StripeCheckout checkout={checkout} onCancel={() => setCheckout(null)} onError={setStripeError} /></Suspense></div>
          : <div className="panel"><h3>Checkout</h3><p>{checkout.label} — <b>${checkout.amount}</b></p><button className="btn teal" onClick={payCheckout}>Pay ${checkout.amount} (demo)</button>{' '}<button className="btn ghost" onClick={() => setCheckout(null)}>Cancel</button></div>)}
        {!(stripeCfg && stripeCfg.publishableKey) && <>
          <form onSubmit={addCard}><label>Name on card</label><input name="name" placeholder="Your name" /><label>Card number</label><input name="number" placeholder="Card number" /><label>Expiry</label><input name="expiry" placeholder="12/28" /><label>CVC</label><input name="cvc" placeholder="123" /><button className="btn">Add card</button></form>
          {cards.map((c, i) => <p key={i}>{c.brand} ···· {c.last4} · Expires {c.expiry}</p>)}
        </>}
        <h2>Recent payments</h2>{payments.length === 0 ? <p>No payments yet.</p> : payments.map(p => <p key={p.id}>{p.label} — ${p.amount} · {p.date}{p.via ? ` · ${p.via}` : ''}</p>)}
      </div>}

      {route === 'account' && <div className="wrap"><h2>Your account</h2>{user ? <><p><b>{user.name}</b><br />{user.email}<br />Signed in with: {user.how}<br />Status: Active</p><button className="btn ghost" onClick={() => openSignin('signin')}>Sign in with a different account</button>{' '}<button className="btn ghost" onClick={() => goRoute('mine')}>Your listings</button>{' '}<button className="btn ghost" onClick={() => goRoute('saved')}>Saved items</button>{' '}<button className="btn ghost" onClick={() => goRoute('pay')}>Payment methods</button>{' '}<button className="btn" onClick={() => { setUser(null); goRoute('home') }}>Sign out</button>
        <div className="panel"><h3>Seller payouts (Stripe, test mode)</h3>
          {stripeAcct && stripeAcct.accountId
            ? <><p className="small">Stripe connected: {stripeAcct.accountId}. Your sales split 90% to you and 10% to ziro.</p><button className="btn ghost" onClick={() => setShowOnboarding(true)}>Review your Stripe setup</button></>
            : <><p className="small">Connect Stripe so a buyer’s payment splits to you automatically (90% you, 10% ziro). Until then, payments for your items go to ziro instead of splitting to you.</p><button className="btn" onClick={() => setShowOnboarding(true)}>Set up payouts with Stripe</button></>}
        </div></> : <p>Not signed in. <button className="btn" onClick={() => openSignin('signin')}>Sign in</button></p>}
        {user && showOnboarding && <Suspense fallback={<p>Loading…</p>}><StripeOnboarding email={user.email} accountId={stripeAcct && stripeAcct.accountId} onDone={(accountId) => { setStripeAcct({ accountId, onboarded: true }); setUserListings(u => u.map(p => ({ ...p, stripeAccountId: accountId }))); setShowOnboarding(false); setNotice('Stripe payouts set up (test mode). Your listings now pay out to you.') }} onCancel={() => setShowOnboarding(false)} /></Suspense>}
      </div>}

      {route === 'info' && info && <div className="wrap"><p className="small">{info.tag}</p><h2>{info.t}</h2><p>{info.intro}</p>
        {(info.sections || []).map(([h, b], i) => <div key={i}><h3>{h}</h3><p>{b}</p></div>)}
        {(info.bullets || []).length > 0 && <ul>{info.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
        {(info.links || []).length > 0 && <div className="panel">{info.links.map(([label, target]) => <p key={label}><button className="btn ghost" onClick={() => openFooterLink(target)}>{label}</button></p>)}</div>}
        {info.action && <button className="btn" onClick={() => openFooterLink(info.action[1])}>{info.action[0]}</button>}{' '}
        <button className="btn ghost" onClick={() => goRoute('home')}>Back to homepage</button>
      </div>}

      <footer>
        {FOOTER.map(([col, hub, links]) => <div key={col}><h4><button className="hubbtn" onClick={() => openFooterLink(hub)}>{col}</button></h4>{links.map(([label, target]) => <button key={label} onClick={() => openFooterLink(target)}>{label}</button>)}</div>)}
      </footer>
      <p className="small" style={{ textAlign: 'center', padding: '0 0 20px' }}>ziro — List it. Sell it. Rent it. · ziro takes 10% from every sale · {SITE}</p>

      {showSignin && <div className="modal"><div className="box">
        {/* eBay-style sign-in: ZIRO's own page only asks you to pick
            Google or Facebook. There is NO name / email / password form
            in ZIRO at all — the buttons below send you to Google's and
            Facebook's own official sign-in pages, and they send you back
            here. No Apple sign-in. */}
        <>
          <h3>{oauth && oauth.phase === 'confirm' ? 'Create an account' : signinMode === 'create' ? 'Create an account' : 'Sign in to your account'}</h3>
          {(!oauth || oauth.phase !== 'confirm') && (signinMode === 'create'
            ? <p className="small">We&rsquo;ll use your Google or Facebook details to create your ziro account. Pick one below — you sign in on their own official page, then come straight back here.</p>
            : <p><b>New to ziro?</b> <button className="btn ghost" onClick={() => setSigninMode('create')}>Create account</button></p>)}
          {(!oauth || oauth.phase !== 'confirm') && signinMode === 'create' && <p><b>Already have an account?</b> <button className="btn ghost" onClick={() => setSigninMode('signin')}>Sign in</button></p>}
          {oauth && oauth.phase === 'confirm' && <div>
            <p>We&rsquo;ll use your {oauth.provider === 'google' ? 'Google' : 'Facebook'} details to create your ziro account.</p>
            <p><b>{oauth.name}</b>{oauth.email && <><br />{oauth.email}</>}</p>
            <p><button className="btn ghost" onClick={() => setOauth(null)}>Change</button></p>
            <p className="small">Already using ziro? <button className="btn ghost" onClick={() => setOauth(null)}>Link to an existing account</button></p>
            <p><button className="btn" style={{ width: '100%', padding: '14px' }} onClick={confirmOAuthAccount}>Create account</button></p>
          </div>}
          {oauth && oauth.phase === 'fetching' && <div className="panel"><p>{oauth.message}</p></div>}
          {oauth && oauth.phase === 'error' && <div className="panel"><p>{oauth.message}</p><button className="btn ghost" onClick={() => setOauth(null)}>Try again</button></div>}
          {(!oauth || oauth.phase === 'error') && <>
            <button className="social" onClick={startGoogle}><span className="slogo" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.4-11.3-8.1l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg></span>Continue with Google</button>
            <button className="social" onClick={startFacebook}><span className="slogo fb" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24"><path fill="#fff" d="M13.5 21v-7h2.4l.4-3h-2.8V9.1c0-.9.3-1.5 1.6-1.5h1.3V4.9c-.3 0-1.1-.1-2.1-.1-2.1 0-3.6 1.3-3.6 3.7V11H8.3v3h2.4v7h2.8z"/></svg></span>Continue with Facebook</button>
          </>}
          <p className="small">You pick your account on Google&rsquo;s or Facebook&rsquo;s own official page. No password is typed into ziro.</p>
        </>
        <button className="btn ghost" onClick={() => setShowSignin(false)}>Back to homepage</button>
      </div></div>}

      {showSnap && <div className="modal"><div className="box"><h3>SNAP IT</h3><p>Take a photo of an item to find similar listings.</p>
        {snapPhoto && <img src={snapPhoto} alt="Your photo" style={{ maxWidth: '100%', maxHeight: 220, objectFit: 'contain' }} />}
        <label className="btn teal" style={{ display: 'inline-block', textAlign: 'center' }}>Take Photo<input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => onPhotoFile(e, setSnapPhoto)} /></label>{' '}
        <label>Category</label><select value={snapCat} onChange={e => setSnapCat(e.target.value)}><option>All</option>{CATEGORIES.filter(c => c !== 'All').map(c => <option key={c}>{c}</option>)}</select>
        <button className="btn" onClick={() => { setShowSnap(false); goBrowse(snapCat === 'All' ? null : { kind: 'cat', value: snapCat, title: snapCat }) }}>Find similar listings</button>{' '}
        <button className="btn ghost" onClick={() => setShowSnap(false)}>Close</button>
      </div></div>}

      {showSell && <div className="modal"><div className="box"><h3>List it — Sell form</h3><form onSubmit={submitSell}>
        <label>Your email</label><input type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" />
        <label>Store name</label><input value={form.store} onChange={e => setForm({ ...form, store: e.target.value })} placeholder="Your shop name" />
        <label>Title</label><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
        <label>Photo</label>
        <input type="file" accept="image/*" onChange={e => onPhotoFile(e, setSellPhoto)} />
        <label className="btn teal" style={{ display: 'inline-block', textAlign: 'center', marginTop: 6 }}>Take Photo<input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={e => onPhotoFile(e, setSellPhoto)} /></label>
        {sellPhoto && <img src={sellPhoto} alt="Your item" style={{ maxWidth: '100%', maxHeight: 180, objectFit: 'contain' }} />}
        <label>Sell it or rent it out?</label><select value={form.listingType} onChange={e => setForm({ ...form, listingType: e.target.value })}><option>For sale</option><option>For rent</option></select>
        <label>Description</label><textarea value={form.desc} onChange={e => setForm({ ...form, desc: e.target.value })} />
        <label>Price ($)</label><input type="number" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} />
        <p className="small" style={{ color: '#888', marginTop: 2 }}>ziro takes 10% of the price</p>
        <label>Payment types — tick the ones you accept</label><div>{['Card', 'Apple Pay', 'Google Pay', 'PayPal'].map(t => <label key={t} style={{ display: 'inline-block', marginRight: 12 }}><input type="checkbox" checked={form.payTypes.includes(t)} onChange={() => setForm({ ...form, payTypes: form.payTypes.includes(t) ? form.payTypes.filter(x => x !== t) : [...form.payTypes, t] })} /> {t}</label>)}</div>
        <label>Category</label><select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>{CATEGORIES.filter(c => c !== 'All').map(c => <option key={c}>{c}</option>)}</select>
        <label>City</label><input list="sellcities" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} placeholder="Type any city in the world" /><datalist id="sellcities">{CITIES.map(c => <option key={c} value={c} />)}</datalist>
        <label>Country</label><input value={form.country} onChange={e => setForm({ ...form, country: e.target.value })} placeholder="Type any country in the world" />
        <label>Condition</label><select value={form.condition} onChange={e => setForm({ ...form, condition: e.target.value })}><option>New</option><option>Like New</option><option>Used</option></select>
        <label>Pickup or shipping?</label><select value={form.delivery} onChange={e => setForm({ ...form, delivery: e.target.value })}><option>Pickup</option><option>Shipping</option></select>
        {form.delivery === 'Shipping' && <><label>Shipping rate</label><select value={form.shipping} onChange={e => setForm({ ...form, shipping: Number(e.target.value) })}><option value={5}>$5</option><option value={10}>$10</option><option value={15}>$15</option><option value={20}>$20</option></select></>}
        <label>Quantity</label><input type="number" value={form.quantity} onChange={e => setForm({ ...form, quantity: e.target.value })} />
        <label>Item specifics</label><input value={form.specifics} onChange={e => setForm({ ...form, specifics: e.target.value })} placeholder="e.g. Size: US 10 · Colour: Black" />
        <p className="small">Tip: ziro takes 10% — price 10% higher than what you want to keep. Rent rate is worked out from your price (about 4% a day), deposit is half the price.</p>
        <button className="btn">List it</button>{' '}<button type="button" className="btn ghost" onClick={() => setShowSell(false)}>Cancel</button>
      </form></div></div>}
    </div>
  )
}

function EditForm({ p, onSave, onPhotoFile }) {
  const [t, setT] = useState(p.title); const [pr, setPr] = useState(p.price); const [d, setD] = useState(p.desc)
  const [photo, setPhoto] = useState(p.photo)
  const [cat, setCat] = useState(p.category); const [city, setCity] = useState(p.city); const [country, setCountry] = useState(p.country || '')
  const [cond, setCond] = useState(p.condition); const [ship, setShip] = useState(p.shipping ?? 0)
  const [qty, setQty] = useState(p.quantity || 1); const [lt, setLt] = useState(p.listingType || 'For sale')
  const [pay, setPay] = useState(p.payTypes && p.payTypes.length ? p.payTypes : ['Card'])
  const [del, setDel] = useState(p.delivery || (Number(p.shipping) > 0 ? 'Shipping' : 'Pickup'))
  const [spec, setSpec] = useState(p.specs || '')
  return <div style={{ marginTop: 10 }}>
    <label>Title</label><input value={t} onChange={e => setT(e.target.value)} />
    <label>Photo</label>
    {photo && <img src={photo} alt="" style={{ maxWidth: '100%', maxHeight: 180, objectFit: 'contain' }} />}
    <input type="file" accept="image/*" onChange={e => onPhotoFile(e, setPhoto)} />
    <label>Price ($)</label><input type="number" value={pr} onChange={e => setPr(Number(e.target.value))} />
    <label>Description</label><input value={d} onChange={e => setD(e.target.value)} />
    <label>Category</label><select value={cat} onChange={e => setCat(e.target.value)}>{CATEGORIES.filter(c => c !== 'All').map(c => <option key={c}>{c}</option>)}</select>
    <label>City</label><input list="editcities" value={city} onChange={e => setCity(e.target.value)} /><datalist id="editcities">{CITIES.map(c => <option key={c} value={c} />)}</datalist>
    <label>Country</label><input value={country} onChange={e => setCountry(e.target.value)} />
    <label>Condition</label><select value={cond} onChange={e => setCond(e.target.value)}><option>New</option><option>Like New</option><option>Used</option></select>
    <label>Pickup or shipping?</label><select value={del} onChange={e => setDel(e.target.value)}><option>Pickup</option><option>Shipping</option></select>
    {del === 'Shipping' && <><label>Shipping rate</label><select value={ship} onChange={e => setShip(Number(e.target.value))}><option value={5}>$5</option><option value={10}>$10</option><option value={15}>$15</option><option value={20}>$20</option></select></>}
    <label>Quantity</label><input type="number" value={qty} onChange={e => setQty(Number(e.target.value))} />
    <label>Sell it or rent it out?</label><select value={lt} onChange={e => setLt(e.target.value)}><option>For sale</option><option>For rent</option></select>
    <label>Payment types</label><div>{['Card', 'Apple Pay', 'Google Pay', 'PayPal'].map(x => <label key={x} style={{ display: 'inline-block', marginRight: 12 }}><input type="checkbox" checked={pay.includes(x)} onChange={() => setPay(pay.includes(x) ? pay.filter(y => y !== x) : [...pay, x])} /> {x}</label>)}</div>
    <label>Item specifics</label><input value={spec} onChange={e => setSpec(e.target.value)} />
    <button className="btn" onClick={() => onSave(p.id, { title: t, price: pr, desc: d, photo, category: cat, city, country, condition: cond, delivery: del, shipping: del === 'Shipping' ? ship : 0, quantity: qty, listingType: lt, payTypes: pay, specs: spec })}>Save (price drop notifies watchers)</button>
  </div>
}
