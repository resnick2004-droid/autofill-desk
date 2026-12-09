import { PLAN_LIMITS, type PlanTier } from '@copilot/shared'

const PLAN_ORDER: readonly PlanTier[] = ['free', 'pro', 'power']

function App(): React.JSX.Element {
  const params = new URLSearchParams(window.location.search)
  const isDesktopLogin = window.location.pathname === '/login' && params.get('source') === 'desktop'
  const desktopRedirect = params.get('redirect') || 'hudcopilot://auth/callback'

  if (isDesktopLogin) {
    const handleDevSignIn = (): void => {
      // Replace with real Supabase Auth session token after wiring Supabase client
      const callbackUrl = `${desktopRedirect}?token=dev-session-token&email=user@example.com`
      window.location.href = callbackUrl
    }

    return (
      <main className="page page--center">
        <div className="card auth-card">
          <h1>Sign in to HUD Copilot</h1>
          <p className="muted">
            Authenticate in your browser to link your desktop app securely via OS keychain storage.
          </p>
          <button className="btn btn--primary" onClick={handleDevSignIn}>
            Continue to Desktop App (Dev Handoff)
          </button>
        </div>
      </main>
    )
  }

  return (
    <main className="page">
      <header className="nav">
        <span className="brand">HUD Copilot</span>
        <div className="nav-links">
          <a href="#pricing">Pricing</a>
          <a href="#download">Download</a>
          <a className="btn btn--ghost" href="/login?source=desktop">
            Sign in
          </a>
        </div>
      </header>

      <section className="hero">
        <span className="badge">macOS &amp; Windows · Real-Time Multimodal AI</span>
        <h1>Instant screen-context answers without leaving your workflow.</h1>
        <p className="hero-sub">
          A lightweight, non-intrusive desktop HUD that answers what is on your screen in under a
          second — zero focus stealing, Ghost Mode screen-share protection, and global hotkeys.
        </p>
        <div className="hero-actions" id="download">
          <a className="btn btn--primary" href="#download-mac">
            Download for macOS (.dmg)
          </a>
          <a className="btn btn--secondary" href="#download-win">
            Download for Windows (.exe)
          </a>
        </div>
      </section>

      <section className="pricing" id="pricing">
        <h2>Simple SaaS Pricing</h2>
        <div className="grid">
          {PLAN_ORDER.map((tier) => {
            const plan = PLAN_LIMITS[tier]
            const featured = tier === 'pro'
            return (
              <article key={tier} className={`card ${featured ? 'card--featured' : ''}`}>
                <div className="card-top">
                  <h3>{plan.name}</h3>
                  <p className="price">
                    ${plan.monthlyPriceUsd}
                    <span>/mo</span>
                  </p>
                </div>
                <ul className="features">
                  <li>{plan.monthlyCaptures.toLocaleString()} screen captures / month</li>
                  <li>Up to {plan.requestsPerMinute} requests / minute</li>
                  <li>macOS &amp; Windows signed installers</li>
                  <li>Automatic silent updates</li>
                </ul>
                <button className={`btn ${featured ? 'btn--primary' : 'btn--secondary'}`}>
                  {plan.monthlyPriceUsd === 0 ? 'Start Free Trial' : `Choose ${plan.name}`}
                </button>
              </article>
            )
          })}
        </div>
      </section>
    </main>
  )
}

export default App

