// GET /api/stripe/payment-status?payment_intent=pi_... — Vercel
// serverless function.
//
// Asks Stripe (server-side) whether a PaymentIntent actually
// succeeded. The browser calls this after Stripe.js confirms a
// payment — including after a redirect back from 3D Secure —
// BEFORE it records the payment locally or flips an ad to LIVE.
// That way a payment is only ever marked paid when Stripe itself
// says so, not just because the browser claims it.
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_SECRET_KEY — test secret key (sk_test_...). Never in code.

import { getStripe, stripeNotConfigured } from './_stripe.js'

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  const stripe = getStripe()
  if (!stripe) return stripeNotConfigured(res)

  const id = typeof req.query.payment_intent === 'string' ? req.query.payment_intent : ''
  if (!id.startsWith('pi_')) {
    return res.status(400).json({ error: 'bad_payment_intent' })
  }

  try {
    const pi = await stripe.paymentIntents.retrieve(id)
    const meta = pi.metadata || {}
    return res.status(200).json({
      id: pi.id,
      status: pi.status,
      paid: pi.status === 'succeeded',
      amount: pi.amount,
      currency: pi.currency,
      kind: meta.kind || '',
      label: meta.label || '',
      listingId: meta.listingId || '',
      adId: meta.adId || '',
      applicationFee: pi.application_fee_amount || 0,
    })
  } catch (e) {
    return res.status(502).json({
      error: 'stripe_lookup_failed',
      message: 'Could not check that payment with Stripe. Please try again.',
    })
  }
}
