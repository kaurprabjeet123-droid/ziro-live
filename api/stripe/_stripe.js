// Shared helpers for the /api/stripe/* serverless functions.
// This file starts with an underscore, so Vercel does NOT expose it
// as a route — it is only imported by the other files in this folder.
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_SECRET_KEY      — test secret key (sk_test_...) while in
//                            test mode. NEVER put it in code or chat.
//   STRIPE_WEBHOOK_SECRET  — signing secret for /api/stripe/webhook
//                            (optional in test mode, recommended).
//   STRIPE_PUBLISHABLE_KEY — test publishable key (pk_test_...),
//                            served to the browser by api/stripe/config.js
//                            at run time (same pattern as /api/auth/config).

import Stripe from 'stripe'

let stripeClient = null

// The Stripe client, built once per function instance. Returns null
// (instead of throwing) when the secret key is not configured, so
// each endpoint can answer with a clear "not set up yet" message.
export function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return null
  if (!stripeClient) {
    stripeClient = new Stripe(key, {
      // Test mode only: the connected account is the ziro sandbox.
      // The live account is NOT activated and must never be used here.
      apiVersion: '2024-06-20',
    })
  }
  return stripeClient
}

export function stripeNotConfigured(res) {
  return res.status(500).json({
    error: 'stripe_not_configured',
    message: 'Stripe payments are not set up yet. An adult needs to add the Stripe keys in Vercel (Settings > Environment Variables).',
  })
}

// Read a JSON body. Vercel usually parses it already; handle a raw
// string too. Returns {} on bad input instead of throwing.
export function parseBody(req) {
  if (!req.body) return {}
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body) } catch { return {} }
  }
  if (typeof req.body === 'object') return req.body
  return {}
}

// ZIRO prices are in dollars; Stripe wants whole cents.
export function toCents(dollars) {
  const n = Number(dollars)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n * 100)
}

// ZIRO takes 10% of every sale/rental. The seller keeps 90%.
export function feeCents(totalCents) {
  return Math.round(totalCents * 0.10)
}

// Read the raw request body as a Buffer (needed to verify a Stripe
// webhook signature). If Vercel already parsed the body, fall back
// to re-serialising it — verification will fail in that case, which
// is why webhook.js disables the body parser (see its config).
export function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
