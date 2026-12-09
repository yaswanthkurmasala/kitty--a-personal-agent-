# WhatsApp AI Agent (\$0 Personal Assistant)

A self-hosted, zero-cost personal AI assistant on WhatsApp powered by **Node.js**, **TypeScript**, **Baileys**, **Gemini API (Free Tier)**, **SQLite**, **Gmail**, and **Google Calendar**.

## Features

- **Natural Conversation & Clarification:** Understands casual chat and asks human-like follow-up questions when details are missing.
- **Voice Notes, Images & PDFs:** Send voice notes, receipt photos, or PDF tickets/flyers directly on WhatsApp.
- **Smart Reminders:** Set, list, snooze, complete, and cancel reminders in plain English.
- **Expense & Invoice Tracker:** Logs spending from receipt photos or payment emails (like PhonePe/bank invoices) and answers spending queries.
- **Gmail Watcher, Send & Cleanup:** Summarizes important emails, drafts or sends replies (with confirmation), and marks read/archives emails.
- **Quiet Hours & Evening Digest:** Holds non-urgent email alerts during meetings or sleep hours and delivers an 8:00 PM digest.
- **Link Summarizer:** Forward any article URL and get a quick summary.
- **Email-to-Calendar Sync & Morning Brief:** Detects dates in emails, syncs with Google Calendar, and sends a daily morning schedule.
- **Chat-Based Self-Customization:** Teach the agent new rules directly in WhatsApp (e.g., *"Keep email summaries to 1 sentence"*).

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure environment:**
   Copy `.env.example` to `.env` and fill in `GEMINI_API_KEY` and `OWNER_PHONE`.
3. **(Optional) Connect Gmail & Google Calendar:**
   Follow [docs/SETUP_GUIDE.md](docs/SETUP_GUIDE.md) and run:
   ```bash
   npm run auth:google
   ```
4. **Start the agent:**
   ```bash
   npm run dev
   ```
   Scan the QR code in your terminal using **WhatsApp → Linked Devices**.

## Documentation

- [Setup Guide](docs/SETUP_GUIDE.md) — Obtaining free Gemini & Google Cloud credentials and linking WhatsApp.
- [Architecture](docs/ARCHITECTURE.md) — System design, database schema, tool-calling loop, and cron jobs.
- [Customization](docs/CUSTOMIZATION.md) — Teaching preferences in chat and adding new TypeScript tools.
- [24/7 Hosting Guide](docs/HOSTING_GUIDE.md) — Running the agent 24/7 for \$0 using `pm2` on a free VM.
