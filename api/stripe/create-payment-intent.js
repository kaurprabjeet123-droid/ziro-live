// POST /api/stripe/create-payment-intent — Vercel serverless function.
//
// Creates a Stripe PaymentIntent for one checkout and returns its
// client secret, which the browser confirms with Stripe.js.
// TEST MODE ONLY — the connected account is the ziro sandbox.
//
// Kinds:
//   'rent' / 'buy' — paying for a listing. When the seller has a
//     connected Stripe account (sellerAccountId), this is a
//     DESTINATION CHARGE: the money goes to the seller's connected
//     account and ZIRO keeps 10% via application_fee_amount.
//     When the seller has NOT connected Stripe yet, the charge lands
//     on the platform account instead (metadata flags it as
//     payout_pending) — the seller must connect Stripe before their
//     sales can split automatically.
//   'ad' — paying for an ad ($0.99 image / $2.99 video). No
//     destination: the platform keeps the whole amount.
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_SECRET_KEY — test secret key (sk_test_...). Never in code.

import { getStripe, stripeNotConfigured, parseBody, toCents, feeCents } from './_stripe.js'

const MAX_DOLLARS = 100000 // sanity cap: no single checkout over $100k

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  const stripe = getStripe()
  if (!stripe) return stripeNotConfigured(res)

  const body = parseBody(req)
  const kind = body.kind === 'ad' ? 'ad' : body.kind === 'buy' ? 'buy' : 'rent'
  const amountCents = toCents(body.amount)
  if (amountCents <= 0 || amountCents > MAX_DOLLARS * 100) {
    return res.status(400).json({ error: 'bad_amount', message: 'That amount is not valid.' })
  }

  // The seller's connected account id, when known. It travels on the
  // listing itself (see submitSell in src/App.jsx) because ziro has
  // no shared database — listings live in the seller's browser.
  const sellerAccountId = typeof body.sellerAccountId === 'string' && body.sellerAccountId.startsWith('acct_')
    ? body.sellerAccountId
    : null
  const label = typeof body.label === 'string' ? body.label.slice(0, 200) : ''
  const listingId = body.listingId != null ? String(body.listingId).slice(0, 100) : ''
  const adId = body.adId != null ? String(body.adId).slice(0, 100) : ''

  const params = {
    amount: amountCents,
    currency: 'cad',
    automatic_payment_methods: { enabled: true },
    metadata: {
      kind,
      label,
      listingId,
      adId,
      // So the webhook (and the Stripe dashboard) can tell a
      // platform-kept payment from a split one at a glance.
      split: sellerAccountId && kind !== 'ad' ? 'destination_90_10' : 'platform_only',
    },
  }

  if (kind !== 'ad' && sellerAccountId) {
    // Destination charge: the seller is the recipient, ZIRO takes 10%.
    params.transfer_data = { destination: sellerAccountId }
    params.application_fee_amount = feeCents(amountCents)
  }

  try {
    const pi = await stripe.paymentIntents.create(params)
    return res.status(200).json({
      clientSecret: pi.client_secret,
      paymentIntentId: pi.id,
      amount: amountCents,
      // How much of this payment ZIRO keeps (cents). 0 for ads and
      // for sales whose seller has not connected Stripe yet.
      applicationFee: params.application_fee_amount || 0,
      sellerAccountId: sellerAccountId || null,
    })
  } catch (e) {
    return res.status(502).json({
      error: 'stripe_create_failed',
      message: 'Stripe could not start this payment. Please try again.',
    })
  }
}
