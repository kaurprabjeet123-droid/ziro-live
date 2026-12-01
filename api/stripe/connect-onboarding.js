// POST /api/stripe/connect-onboarding — Vercel serverless function.
//
// Sets a seller up to GET PAID through Stripe Connect (Express).
// TEST MODE ONLY — the connected account is the ziro sandbox.
//
// What it does:
//   1. Creates an Express connected account for the seller (country
//      Canada, transfers capability requested) — unless the browser
//      already passes an accountId, in which case that account is
//      reused. The account id is stored by the browser (per user,
//      in localStorage) and attached to the seller's listings, so a
//      buyer's payment can split 90% to it (see
//      /api/stripe/create-payment-intent.js).
//   2. Creates an embedded onboarding session (Account Session) so
//      the seller can finish Stripe's checks inside ziro, without
//      leaving the site. The browser renders it with
//      @stripe/connect-js (see src/StripeOnboarding.jsx).
//   3. Also returns a hosted onboarding link as a fallback, in case
//      the embedded view cannot load.
//
// NOTE on the planner's v2 wording: the plan describes recipient
// accounts (v2 configuration.recipient, stripe_transfers). This
// endpoint uses the stable v1 equivalent — an Express account with
// the `transfers` capability requested — which is the same
// recipient-style account (it receives transfers, it never takes
// payments directly). The v2 Accounts API is still in preview in
// places, so v1 keeps test mode reliable.
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_SECRET_KEY — test secret key (sk_test_...). Never in code.

import { getStripe, stripeNotConfigured, parseBody } from './_stripe.js'

function okUrl(u) {
  // Only allow return/refresh URLs on ziro.site or a *.vercel.app
  // preview of this project — never send a seller anywhere else.
  try {
    const url = new URL(u)
    return url.protocol === 'https:' &&
      (url.hostname === 'ziro.site' || url.hostname.endsWith('.vercel.app'))
  } catch { return false }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'method_not_allowed' })
  }

  const stripe = getStripe()
  if (!stripe) return stripeNotConfigured(res)

  const body = parseBody(req)
  const email = typeof body.email === 'string' && body.email.includes('@') ? body.email : ''
  let accountId = typeof body.accountId === 'string' && body.accountId.startsWith('acct_')
    ? body.accountId
    : null
  const returnUrl = typeof body.returnUrl === 'string' && okUrl(body.returnUrl)
    ? body.returnUrl
    : 'https://ziro.site/'
  const refreshUrl = typeof body.refreshUrl === 'string' && okUrl(body.refreshUrl)
    ? body.refreshUrl
    : 'https://ziro.site/'

  try {
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        country: 'CA',
        email: email || undefined,
        capabilities: { transfers: { requested: true } },
        metadata: { platform: 'ziro' },
      })
      accountId = account.id
    }

    // Embedded onboarding session (rendered inside ziro).
    const session = await stripe.accountSessions.create({
      account: accountId,
      components: { account_onboarding: { enabled: true } },
    })

    // Hosted onboarding link, as a fallback if embedded cannot load.
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: refreshUrl,
      return_url: returnUrl,
      type: 'account_onboarding',
    })

    return res.status(200).json({
      accountId,
      clientSecret: session.client_secret,
      accountLinkUrl: link.url,
    })
  } catch (e) {
    return res.status(502).json({
      error: 'stripe_onboarding_failed',
      message: 'Stripe could not start the seller setup. Please try again.',
    })
  }
}
