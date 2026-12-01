// GET /api/stripe/config — Vercel serverless function.
//
// Returns ONLY the public publishable key (like a username — it is
// safe in the browser) plus whether Stripe is configured at all, so
// the site can decide between the real Stripe checkout and the demo
// checkout. The secret key is NEVER returned here.
//
// Why this exists (same lesson as /api/auth/config.js): the
// publishable key must be read at RUN time from Vercel env vars,
// not baked in at BUILD time, or a build without it would silently
// switch the whole site to demo mode. The browser still falls back
// to the build-time VITE_STRIPE_PUBLISHABLE_KEY if this endpoint
// has nothing (see src/stripe.js).
//
// Env vars needed in Vercel (Settings > Environment Variables):
//   STRIPE_PUBLISHABLE_KEY — test publishable key (pk_test_...)
//   STRIPE_SECRET_KEY     — test secret key (only used to answer
//                           `configured`; never returned)

export default function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'method_not_allowed' })
  }
  return res.status(200).json({
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    configured: Boolean(process.env.STRIPE_SECRET_KEY),
  })
}
