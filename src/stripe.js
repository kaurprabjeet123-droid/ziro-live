// Stripe helpers for the browser (test mode).
//
// The publishable key is read at RUN time from /api/stripe/config
// first (same lesson as the Google/Facebook IDs in api/auth/config:
// a build-time VITE_ value that is empty gets baked in and silently
// disables the feature). It falls back to the build-time
// VITE_STRIPE_PUBLISHABLE_KEY. When NEITHER is set, Stripe is
// treated as "not configured" and the site keeps its demo checkout
// — the site never breaks.
//
// The SECRET key is never here, never in the browser, never in
// code. It lives only in Vercel env vars (STRIPE_SECRET_KEY) and is
// used by the /api/stripe/* server functions.

import { loadStripe } from '@stripe/stripe-js'

let configCache = null
let stripePromise = null

// { publishableKey, configured } — configured means the server has
// a secret key; publishableKey is what Stripe.js needs.
export async function getStripeConfig() {
  if (configCache) return configCache
  let cfg = { publishableKey: '', configured: false }
  try {
    const res = await fetch('/api/stripe/config')
    if (res.ok) cfg = await res.json()
  } catch { /* server unreachable — fall through to build-time key */ }
  if (!cfg.publishableKey && import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY) {
    cfg = { ...cfg, publishableKey: import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY }
  }
  configCache = cfg
  return cfg
}

export async function getStripeJs() {
  const cfg = await getStripeConfig()
  if (!cfg.publishableKey) return null
  if (!stripePromise) stripePromise = loadStripe(cfg.publishableKey)
  return stripePromise
}

// Ask the server to start a payment. kind is 'rent' | 'buy' | 'ad'.
// sellerAccountId is the seller's connected Stripe account (when
// they have connected one) — without it the charge stays on the
// platform and the seller's payout waits until they connect.
export async function createPaymentIntent({ kind, amount, label, listingId, adId, sellerAccountId }) {
  const res = await fetch('/api/stripe/create-payment-intent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, amount, label, listingId, adId, sellerAccountId }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || 'Stripe could not start this payment.')
  return data // { clientSecret, paymentIntentId, amount, applicationFee, sellerAccountId }
}

// Ask the SERVER whether Stripe really says this payment succeeded.
// The browser only records a payment / flips an ad LIVE after this
// says paid: true.
export async function checkPaymentStatus(paymentIntentId) {
  const res = await fetch(`/api/stripe/payment-status?payment_intent=${encodeURIComponent(paymentIntentId)}`)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || 'Could not check that payment with Stripe.')
  return data // { id, status, paid, amount, currency, kind, label, listingId, adId, applicationFee }
}

// Start (or resume) a seller's Connect onboarding. Returns
// { accountId, clientSecret, accountLinkUrl }.
export async function startOnboarding({ email, accountId, returnUrl, refreshUrl }) {
  const res = await fetch('/api/stripe/connect-onboarding', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, accountId, returnUrl, refreshUrl }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.message || 'Stripe could not start the seller setup.')
  return data
}

// Stripe's redirect flow (3D Secure etc.) leaves the page and comes
// back, so the checkout being paid for is saved in sessionStorage
// first and picked up again on return.
const PENDING_KEY = 'ziro_pending_checkout'
export function savePendingCheckout(c) {
  try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(c)) } catch { /* ignore */ }
}
export function readPendingCheckout() {
  try {
    const v = sessionStorage.getItem(PENDING_KEY)
    return v ? JSON.parse(v) : null
  } catch { return null }
}
export function clearPendingCheckout() {
  try { sessionStorage.removeItem(PENDING_KEY) } catch { /* ignore */ }
}
