// Real Stripe checkout (test mode) — replaces the demo card form
// when Stripe is configured. Uses Stripe's Payment Element, so card
// details are typed into Stripe's own secure form and never touch
// ziro's code or storage.
//
// Flow:
//   1. This component asks the server for a PaymentIntent (the
//      server works out the 10% fee and the seller split).
//   2. The buyer pays in the Payment Element. Stripe may redirect
//      away for 3D Secure and back again — the checkout is saved in
//      sessionStorage first (see src/stripe.js), and App.jsx picks
//      it up on return and verifies it with the server before
//      recording anything.
//   3. Only after the server says the payment succeeded does ziro
//      record the payment / flip an ad LIVE.
//
// When Stripe is NOT configured this component is never shown —
// App.jsx keeps the old demo checkout instead, so the site never
// breaks.

import { useEffect, useState } from 'react'
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js'
import { getStripeJs, createPaymentIntent, savePendingCheckout } from './stripe.js'

function CheckoutForm({ checkout, onCancel, onError }) {
  const stripe = useStripe()
  const elements = useElements()
  const [busy, setBusy] = useState(false)

  async function pay(e) {
    e.preventDefault()
    if (!stripe || !elements || busy) return
    setBusy(true)
    // Save what is being paid for BEFORE the redirect, so the
    // return trip can finish the job (see App.jsx).
    savePendingCheckout(checkout)
    const { error } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: window.location.origin + '/pay?stripe_return=1',
      },
    })
    setBusy(false)
    if (error) onError(error.message || 'That payment did not go through. Please try again.')
  }

  const fee = checkout.kind !== 'ad' && checkout.sellerAccountId
    ? Math.round(checkout.amount * 0.10 * 100) / 100
    : 0
  return (
    <form onSubmit={pay}>
      <p>{checkout.label} — <b>${checkout.amount}</b></p>
      {fee > 0 && <p className="small">ZIRO fee (10%): ${fee.toFixed(2)} · Seller gets ${(checkout.amount - fee).toFixed(2)}</p>}
      {checkout.kind === 'ad' && <p className="small">Ad payment — ziro keeps the whole amount. The ad goes LIVE once Stripe confirms the payment.</p>}
      <PaymentElement />
      <p style={{ marginTop: 10 }}>
        <button className="btn teal" disabled={!stripe || busy}>{busy ? 'Working…' : `Pay $${checkout.amount}`}</button>{' '}
        <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
      </p>
      <p className="small">Paid securely through Stripe (test mode — no real money moves yet). No card details are stored by ziro.</p>
    </form>
  )
}

export default function StripeCheckout({ checkout, onCancel, onError }) {
  const [stripe, setStripe] = useState(null)
  const [clientSecret, setClientSecret] = useState('')
  const [failed, setFailed] = useState('')

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const s = await getStripeJs()
        if (!alive) return
        if (!s) { setFailed('Stripe is not set up yet.'); return }
        setStripe(s)
        const pi = await createPaymentIntent(checkout)
        if (!alive) return
        setClientSecret(pi.clientSecret)
      } catch (e) {
        if (alive) setFailed(e.message || 'Stripe could not start this payment.')
      }
    })()
    return () => { alive = false }
  }, [checkout])

  if (failed) return <div className="panel"><p>{failed}</p><button className="btn ghost" onClick={onCancel}>Back</button></div>
  if (!stripe || !clientSecret) return <div className="panel"><p>Starting secure checkout…</p></div>
  return (
    <Elements stripe={stripe} options={{ clientSecret, appearance: { theme: 'stripe' } }}>
      <CheckoutForm checkout={checkout} onCancel={onCancel} onError={onError} />
    </Elements>
  )
}
