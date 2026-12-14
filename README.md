<div align="center">

# 🐱 Kitty — Personal AI Assistant

**A 24/7 personal AI companion for Telegram & WhatsApp powered by Gemini, Node.js, TypeScript, and Supabase Postgres / SQLite.**

[![Node.js](https://img.shields.io/badge/Node.js-24+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Gemini API](https://img.shields.io/badge/Google-Gemini%20AI-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)
[![Telegram](https://img.shields.io/badge/Telegram-Webhook%20%26%20Polling-26A5E4?logo=telegram&logoColor=white)](https://core.telegram.org/bots/api)
[![Supabase](https://img.shields.io/badge/Database-Supabase%20%7C%20SQLite-3ECF8E?logo=supabase&logoColor=white)](https://supabase.com/)

</div>

---

## ✨ What Kitty Can Do

Kitty chats naturally via **text, voice notes, photos, PDFs, and GPS pins** in **English, Telugu, and Tenglish**, with numbered options (`1`, `2`, `3`) and Telegram inline quick-action buttons for effortless mobile control.

### 🤖 Channels & Core Experience
- **Telegram Webhook & Inline Buttons:** Instant webhook delivery on Render (`/telegram/webhook`) with automatic polling fallback, continuous typing indicator, slash-command menu (`/help`, `/id`, `/reset`, `/expenses`, `/reminders`, `/habits`, `/weather`), and clickable quick-action buttons.
- **Multi-Phone & Role-Safe Access:** Supports owner-only mode (`TELEGRAM_OWNER_ID`), an approved allowlist (`TELEGRAM_ALLOWED_IDS`), or `PUBLIC_MODE=true` (where each user gets isolated memory/data while owner-only Gmail, Calendar, and PC Helper tools stay locked).
- **Voice Notes & Voice Replies:** Understands incoming voice messages and replies with synthesized audio alongside clean text.

### 📅 Productivity & Google Workspace
- **Smart Reminders:** Create, list, snooze, complete, and cancel reminders in plain language with interactive `Done` / `Snooze` buttons.
- **Gmail Watcher & Search:** Monitors unread emails, summarizes urgent messages, holds low-priority updates for an **8:00 PM Evening Digest**, and supports searching, drafting, sending (with confirmation), marking read, and archiving.
- **Google Calendar Sync:** Checks availability, creates events from chat or email invites, and sends upcoming event alerts + **8:00 AM Morning Briefings**.
- **Personal Vault:** Securely saves and searches Wi-Fi passwords, quick notes, and key details.
- **Document & Warranty Expiry Tracker:** Extracts expiry dates from uploaded IDs, insurance policies, or warranties and sends advance alerts.

### 💰 Finance, Budgeting & Split Bills
- **Expense Tracker & Bank Email Scanner:** Logs expenses from chat, receipt photos, or historical bank/UPI emails (`scan_transaction_emails`).
- **Monthly Budget Alerts:** Set a monthly limit (`set_monthly_budget`) and receive automatic `80%` and `100%` spending warnings.
- **Visual Reports (PNG Charts & Dashboard PDFs):** Generates category spending bar-chart PNGs (`send_expense_chart`) and multi-section financial dashboard PDFs (`generate_expense_dashboard_pdf`).
- **Split Expenses & Monthly Bills:** Tracks who owes whom (`add_split_expense`, `list_split_balances`, `settle_split_expense`) and reminds you before recurring EMIs or utility bills.

### 🥗 Health, Learning & Smart Watchers
- **Meal & Macro Logger:** Send a photo or description of a meal to estimate and log calories, protein, carbs, and fat.
- **Daily Habits & Streaks:** Tracks daily habits with interactive check-in cards and streak counters.
- **Product Price Drop Watcher:** Monitors product URLs every 6 hours and alerts you on Telegram when the price hits your target.
- **Custom News & Job Digest:** Subscribes to topics (e.g., AI jobs, tech news) and delivers daily top headlines.
- **Study & Interview Quiz Coach:** Saves study notes or PDFs and quizzes you one question at a time while tracking practice progress.
- **Weather, YouTube & Link Summarizer:** Forecasts via Open-Meteo (city or GPS pin) and summarizes YouTube videos or web articles.
- **PC Helper (Owner-Only):** Checks local PC battery/system status and lists or sends files with numbered selection and pagination.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    TG["Telegram (Webhook / Polling)"] --> H["Message Handler (handler.ts)"]
    WA["WhatsApp (Baileys / Cloud API)"] --> H
    H --> G["Gemini AI + Tool Loop (gemini.ts)"]
    G --> T["Tools Registry (tools.ts)"]
    T --> DB[("Supabase Postgres / Local SQLite")]
    CRON["Background Scheduler (jobs.ts)"] --> DB
    CRON --> TG
    CRON --> WA
```

---

## 🚀 Quick Start

### 1. Install & Configure
```bash
git clone https://github.com/yaswanthkurmasala/kitty--a-personal-agent-.git
cd "kitty--a-personal-agent-"
npm install
cp .env.example .env
```

Fill in the required variables in `.env`:
- `GEMINI_API_KEY` — Google Gemini API key
- `TELEGRAM_BOT_TOKEN` & `TELEGRAM_OWNER_ID` — From `@BotFather` (send `/id` to your bot to get your user ID)
- `DATABASE_URL` *(optional)* — Supabase Postgres connection string (uses local `data/agent.sqlite` if omitted)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` *(optional)* — For Gmail & Google Calendar (`npm run auth:google`)

### 2. Run Locally
```bash
npm run typecheck
npm run build
npm run dev
```

### 3. Deploy with Docker / Render
The included [`Dockerfile`](Dockerfile) builds TypeScript, prunes dev dependencies, and runs Node with a `384 MB` heap cap (`--max-old-space-size=384`) for 512 MB free-tier containers:
- Health endpoint: `GET /health` (returns status, uptime, and memory stats)
- Telegram webhook: `POST /telegram/webhook` (auto-enabled when `RENDER_EXTERNAL_URL` or `TELEGRAM_WEBHOOK_URL` is set)

---

## ⚙️ Key Environment Variables

| Variable | Purpose |
| :--- | :--- |
| `GEMINI_API_KEY` | Google Gemini API key (required) |
| `GEMINI_MODEL` | Primary model (default: `gemini-2.5-flash`, with automatic fallbacks) |
| `TELEGRAM_BOT_TOKEN` | Telegram bot token from `@BotFather` |
| `TELEGRAM_OWNER_ID` | Your Telegram user ID for private/owner tools |
| `TELEGRAM_ALLOWED_IDS` | Comma-separated Telegram user IDs allowed in private mode |
| `PUBLIC_MODE` | Set `true` to allow anyone (owner tools remain restricted) |
| `WHATSAPP_PROVIDER` | `baileys`, `cloud`, or `none` |
| `DATABASE_URL` | Supabase Postgres URL (falls back to SQLite if unset) |
| `TIMEZONE` | Scheduler timezone (e.g., `Asia/Kolkata`) |

---

## 📚 Documentation

- [Setup Guide](docs/SETUP_GUIDE.md) — Gemini & Google Cloud OAuth setup and channel linking
- [Architecture](docs/ARCHITECTURE.md) — System design, database schema, and cron jobs
- [Customization](docs/CUSTOMIZATION.md) — Adding custom preferences and TypeScript tools
- [24/7 Hosting Guide](docs/HOSTING_GUIDE.md) — Cloud deployment and keep-alive options
