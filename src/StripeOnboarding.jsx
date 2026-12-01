// Seller payouts setup — Stripe Connect embedded onboarding
// (test mode). Lets a seller connect Stripe so their sales split
// 90% to them and 10% to ziro automatically.
//
// Flow:
//   1. The server creates (or reuses) an Express connected account
//      for the seller and returns an embedded onboarding session.
//   2. @stripe/connect-js renders Stripe's onboarding inside ziro.
//   3. If the embedded view cannot load, the seller is offered the
//      hosted onboarding link instead (same Stripe flow, on
//      Stripe's own page).
//   4. On exit, the account id is handed back so ziro can store it
//      (per user, localStorage) and attach it to the seller's
//      listings — that is how a buyer's payment finds the seller.
//
// @stripe/connect-js is loaded lazily (dynamic import) so the
// normal site never pays for it unless a seller opens this.

import { useEffect, useRef, useState } from 'react'
import { startOnboarding, getStripeConfig } from './stripe.js'

export default function StripeOnboarding({ email, accountId, onDone, onCancel }) {
  const [state, setState] = useState('loading') // loading | ready | fallback | error
  const [link, setLink] = useState('')
  const [message, setMessage] = useState('')
  const mountRef = useRef(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const data = await startOnboarding({
          email,
          accountId: accountId || undefined,
          returnUrl: window.location.origin + '/account?stripe=done',
          refreshUrl: window.location.origin + '/account?stripe=retry',
        })
        if (!alive) return
        setLink(data.accountLinkUrl || '')
        const { loadConnectAndInitialize } = await import('@stripe/connect-js')
        if (!alive) return
        const cfg = await getStripeConfig()
        const connect = loadConnectAndInitialize({
          publishableKey: cfg.publishableKey,
          fetchClientSecret: async () => data.clientSecret,
        })
        if (!alive) return
        const el = connect.create('account-onboarding')
        el.setOnExit(() => { if (alive) onDone(data.accountId) })
        if (mountRef.current) {
          mountRef.current.innerHTML = ''
          mountRef.current.appendChild(el)
        }
        setState('ready')
      } catch (e) {
        if (!alive) return
        setMessage(e.message || 'Stripe could not start the seller setup.')
        setState('error')
      }
    })()
    return () => { alive = false }
  }, [email, accountId])

  if (state === 'loading') return <div className="panel"><p>Starting your Stripe payouts setup…</p></div>
  if (state === 'error') return (
    <div className="panel">
      <p>{message}</p>
      {link && <p><a className="btn" href={link} target="_blank" rel="noreferrer">Finish setup on Stripe’s site instead</a></p>}
      <p><button className="btn ghost" onClick={onCancel}>Back</button></p>
    </div>
  )
  return (
    <div className="panel">
      <h3>Set up payouts with Stripe</h3>
      <p className="small">Stripe will ask for the details it needs to pay you (bank account and ID). This is test mode — nothing real moves yet.</p>
      <div ref={mountRef} />
      {link && <p className="small">Having trouble with the box above? <a href={link} target="_blank" rel="noreferrer">Finish setup on Stripe’s site instead</a></p>}
      <p><button className="btn ghost" onClick={onCancel}>Close</button></p>
    </div>
  )
}
