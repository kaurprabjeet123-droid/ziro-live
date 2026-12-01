// POST /api/stripe/webhook — Vercel serverless function.
//
// Receives Stripe events (test mode). Verifies the signature with
// STRIPE_WEBHOOK_SECRET when it is set.
//
// HONEST LIMIT — read this before expecting the webhook to "do"
// anything visible: ziro has no server database. Listings, ads and
// payments live in each user's own browser (localStorage), so a
// server webhook CANNOT flip an ad to LIVE or record a payment in
// someone's browser. That marking happens in the browser, only
// after it verifies the payment with Stripe itself (see
// /api/stripe/payment-status.js). This webhook's job is to receive
// and validate events, and to log them (visible in Vercel logs and
// the Stripe dashboard) so payments, refunds and seller onboarding
// can be checked later. When ziro gets a real database, this is
// where payment/ad/rental records would be marked paid.
//
// Events handled:
//   payment_intent.succeeded — a buyer paid (rent, buy or ad).
//     Metadata carries kind / label / listingId / adId.
//   charge.succeeded        — the charge behind a payment.
//   charge.refunded         — a refund was given. Per ziro's Terms,
//     a refund comes out of the SELLER's payout, not from ziro.
//   account.updated         — a seller's connected account changed
//     (e.g. onboarding finished, transfers enabled).
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_SECRET_KEY     — test secret key (sk_test_...).
//   STRIPE_WEBHOOK_SECRET — webhook signing secret (get it from the
//     Stripe dashboard or `stripe listen`). Optional in test mode:
//     without it the signature is NOT verified (events are still
//     logged), so set it before relying on this endpoint.

import { getStripe, stripeNotConfigured, readRawBody } from './_stripe.js'

// Vercel must NOT parse the body: Stripe's signature check needs
// the exact raw bytes that Stripe sent.
export const config = { api: { bodyParser: false } }

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  const stripe = getStripe()
  if (!stripe) return stripeNotConfigured(res)

  const secret = process.env.STRIPE_WEBHOOK_SECRET || ''
  let event

  try {
    const raw = await readRawBody(req)
    if (secret) {
      const sig = req.headers['stripe-signature']
      event = stripe.webhooks.constructEvent(raw, sig, secret)
    } else {
      // Test-mode convenience only: no secret set, so the signature
      // cannot be checked. Log it loudly so nobody mistakes this
      // for a verified event.
      console.warn('[ziro stripe webhook] STRIPE_WEBHOOK_SECRET is not set — accepting an UNVERIFIED event (test mode only).')
      event = JSON.parse(raw.toString('utf8'))
    }
  } catch (e) {
    return res.status(400).json({ error: 'bad_webhook', message: 'That webhook could not be verified.' })
  }

  // Log the event (Vercel logs + Stripe dashboard). No user data is
  // written anywhere — there is no database yet (see header note).
  const meta = (event.data && event.data.object && event.data.object.metadata) || {}
  switch (event.type) {
    case 'payment_intent.succeeded':
      console.log('[ziro stripe] payment succeeded:', event.data.object.id, 'kind=', meta.kind || '', 'label=', meta.label || '', 'adId=', meta.adId || '', 'listingId=', meta.listingId || '')
      break
    case 'charge.succeeded':
      console.log('[ziro stripe] charge succeeded:', event.data.object.id)
      break
    case 'charge.refunded':
      console.log('[ziro stripe] charge refunded (comes out of the seller payout, per ziro Terms):', event.data.object.id)
      break
    case 'account.updated': {
      const acct = event.data.object
      const transfers = acct.capabilities && acct.capabilities.transfers
      console.log('[ziro stripe] connected account updated:', acct.id, 'transfers=', transfers || '', 'details_submitted=', acct.details_submitted)
      break
    }
    default:
      console.log('[ziro stripe] event received:', event.type)
  }

  // Always answer 200 quickly so Stripe stops retrying.
  return res.status(200).json({ received: true })
}
