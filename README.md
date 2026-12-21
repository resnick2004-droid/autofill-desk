# HUD Copilot — Commercial Full-Stack Monorepo

A cross-platform (macOS & Windows) desktop AI copilot structured for commercial SaaS deployment while keeping a zero-friction local demo mode for rapid feature iteration.

## Monorepo Architecture

```text
├── apps/
│   ├── desktop/        # Electron + React + TS desktop HUD (local demo OR cloud SaaS mode)
│   │   ├── electron/
│   │   │   ├── config/       # Env & mode loader
│   │   │   ├── ipc/          # Typed IPC handler registration
│   │   │   ├── services/     # ai/ (local + cloud SSE), auth (safeStorage), capture, store, window, shortcuts
│   │   │   ├── main.ts       # Clean bootstrap orchestrator
│   │   │   └── preload.ts    # Sandboxed contextBridge API
│   │   ├── src/              # React HUD renderer
│   │   └── electron-builder.yml
│   ├── api/            # Hono streaming Gemini proxy, auth middleware, RPM/monthly rate limiter & billing webhooks
│   └── web/            # React + Vite landing page, pricing cards, downloads & desktop OAuth callback
├── packages/
│   ├── shared/         # Shared IPC types, Zod API schemas & plan limits
│   └── db/             # Supabase PostgreSQL schema & RLS migration (0001_init.sql)
└── .github/workflows/
    └── release.yml     # macOS (DMG/ZIP, ad-hoc signed) & Windows (NSIS EXE) installers from a version tag, published to the public downloads repository
```

## Running Locally

### 1. Install Dependencies
```bash
npm install
npm run build:shared
```

### 2. Local Demo Mode (No Backend Required)
Add `GEMINI_API_KEY=...` to `.env` (see `.env.example`), then run:
```bash
npm run dev
```

### 3. Test Full-Stack Cloud Proxy Mode Locally
Run the backend streaming API, web storefront, and desktop app pointing at the local API:
```bash
# Terminal 1: Start Hono streaming Gemini proxy on http://localhost:8787
npm run dev:api

# Terminal 2: Start Web storefront on http://localhost:5174
npm run dev:web

# Terminal 3: Start Desktop client routed through apps/api (SSE streaming)
HUD_MODE=cloud npm run dev:desktop
```

## Desktop Controls

| Action | macOS | Windows |
| --- | --- | --- |
| **Drag & Drop Position** | Drag with mouse | Drag with mouse |
| **Capture Screen & Answer** | `Cmd + Shift + Space` | `Ctrl + Shift + Space` |
| **Scroll Answer (`←` `→` `↑` `↓`)** | `Cmd + Option + Arrows` | `Ctrl + Alt + Arrows` |
| **Toggle Decoy Tab (`ESPN - Live Scores`)** | `Cmd + Shift + X` | `Ctrl + Shift + X` |
| **Cycle Colorway** | `Cmd + Shift + D` | `Ctrl + Shift + D` |
| **Lock / Unlock Mouse Drag** | `Cmd + Shift + M` | `Ctrl + Shift + M` |
| **Copy Full Answer** | `Cmd + Shift + C` | `Ctrl + Shift + C` |
| **Quit** | `Cmd + Shift + Q` | `Ctrl + Shift + Q` |
| **AutoFill: open / hide built-in AutoFill Browser** | `Cmd + Shift + B` | `Ctrl + Shift + B` |
| **AutoFill: capture & auto-fill entire webpage** (configurable) | `Cmd + Shift + A` | `Ctrl + Shift + A` |
| **AutoFill: show / hide settings window** | `Cmd + Shift + ,` | `Ctrl + Shift + ,` |

## AutoFill Desk

AutoFill Desk is a settings window inside the desktop app (it opens on launch; `Cmd/Ctrl + Shift + ,` toggles it). On a single hotkey press, it reads the webpage on your primary screen, answers every visible unanswered question or input control, and automatically scrolls down to capture and fill the rest of the webpage — no browser extension or extra browser settings required.

**How a single-hotkey sweep works:**
1. **Built-in AutoFill Browser (Zero Setup — macOS & Windows, recommended):** Click **Open AutoFill Browser** (`Cmd/Ctrl + Shift + B`), open your webpage (logins persist across restarts), and click **AutoFill Page** or press `Cmd/Ctrl + Shift + A`. Reads the entire webpage HTML directly across the main document and cross-origin iframes (visible + off-screen questions, tables, MathJax/KaTeX equations, radio groups, checkboxes, and closed `<select>` dropdowns), solves batches in parallel via Gemini with automatic 503 model fallback, fills directly with framework-safe events, and verifies every answer via DOM read-back—requiring **zero OS permissions, zero extensions, and zero Chrome settings**.
2. **External Browser Direct HTML Mode (macOS Chrome, Brave, Edge, Arc, Safari):** If using external Chrome/Safari instead of the built-in browser, enable **Chrome → View → Developer → Allow JavaScript from Apple Events** (or **Safari → Develop → Allow JavaScript from Apple Events**) once for direct HTML filling on the locked tab.
3. **Screenshot + Auto-Scroll Fallback:** If neither HTML mode is active, scrolls to the top, sweeps the page with single-image capture and tab-change protection, and fills visible answers only on a page the app can show does not save as you type (the app's own browser, watched while it types). On a page that saves as you type, or one it cannot watch, Review first and Prepare only type nothing and prepare the answers in a file with the reason.

**Safety guards:** leaves already-answered fields untouched, never clicks Submit/Next/navigation buttons, and skips password/credential fields, payment fields, CAPTCHA challenges, closed dropdowns, and terms/consent boxes (unless your optional instructions explicitly say to tick them). Review first and Prepare only never type into a page that saves answers as you type, or one the app cannot watch; they prepare the answers in a file and say why.

**To abort:** move the mouse into any corner of the screen (like `pyautogui.FAILSAFE`), press `Esc`, or press the hotkey again. There's a 0.75 s delay before the first click.

### Setup
1. `npm install && npm run build:shared && npm run dev`
2. In the **AutoFill Desk** window, paste a Gemini API key (or rely on `GEMINI_API_KEY` from `.env`). Optionally pick an **Answer format** (`Concise`, `Match webpage cues`, or `Detailed`) and add any notes/rules in **Reference Context & Instructions (Optional)**.
3. Optional: click **Change** to record a different hotkey, or toggle **Auto-scroll to capture & fill the entire webpage**.
4. Click **Start Background Listener**, open a webpage, and press the hotkey once.

Settings live in `config.json` in the app's user-data folder; the window shows the exact path in its log. The API key in that file is encrypted with the OS keychain (`safeStorage`) when it's available. The default model is `gemini-3.5-flash-lite`, which you can change under **Advanced**. `gemini-2.5-flash` returns 404 for new API keys.

### macOS permissions
| Permission | Why | Grant to |
|---|---|---|
| **Screen Recording** | Capturing the screen | In dev, your terminal app (Terminal, iTerm or VS Code). Packaged, **HUD Copilot**. |
| **Accessibility** | Clicking and typing (CoreGraphics events posted via `osascript`) | Same as above |

Grant both in **System Settings → Privacy & Security**; the window's *macOS permissions* card has links straight to each pane. Restart the app after granting Screen Recording. If fields get clicked but nothing is typed, Accessibility is still missing.

### Windows
No setup is needed. Input runs through PowerShell and `SendInput`, which comes with Windows. Windows won't let you automate elevated (admin) windows from a non-elevated app.

## Packaging & Shipping Checklist

- **Database & Auth:** Run `packages/db/supabase/migrations/0001_init.sql` in Supabase and set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `API_DEV_BYPASS_AUTH=false` on `apps/api`.
- **Billing:** Create Pro/Power products in Polar.sh or Lemon Squeezy and point webhooks to `POST https://your-api/v1/webhooks/billing`.
- **Desktop Installers:** Run `npm run package:mac` or `npm run package:win` to build locally. To publish for students, run `npm run release:local -- 1.2.0 --publish` (builds here, uploads to the public downloads repository) or push a git tag (`v1.2.0`) to trigger `.github/workflows/release.yml` when GitHub Actions minutes are available. Mac builds are ad-hoc signed, not signed by Apple or notarized, and Windows builds are unsigned.
