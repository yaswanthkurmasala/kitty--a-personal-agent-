# Architecture Overview

## High-Level Flow

1. **WhatsApp Layer (`src/whatsapp/client.ts`, `src/whatsapp/handler.ts`)**
   - Uses `@whiskeysockets/baileys` with persistent multi-file auth (`auth_info/`).
   - Tracks bot-sent message IDs in memory so self-chat messages from the user work without infinite reply loops.
   - Enforces `OWNER_PHONE` whitelisting so strangers cannot trigger the agent.

2. **AI Brain & Tool Loop (`src/agent/gemini.ts`, `src/agent/tools.ts`)**
   - Loads the last 20 messages from SQLite (`messages`) plus all saved rules (`preferences`).
   - Sends the conversation + `toolDeclarations` to Gemini.
   - Executes any requested tools (`set_reminder`, `list_calendar_events`, `create_calendar_event`, `search_emails`, `draft_email_reply`, `save_preference`, etc.) in a loop (up to 6 rounds) and returns the final natural-language reply.

3. **Persistence (`src/db/schema.sql`, `src/db/index.ts`)**
   - Local SQLite database at `data/agent.sqlite` (WAL mode).
   - Tables: `messages`, `reminders`, `preferences`, `processed_emails`, `notified_calendar_events`, `pending_actions`.

4. **Background Scheduler (`src/scheduler/jobs.ts`)**
   - **Every 1 min:** Sends due reminders from SQLite.
   - **Every N mins (`GMAIL_POLL_MINUTES`):** Fetches unread Primary emails, strips HTML, runs `analyzeIncomingEmail()`, skips marketing/low-priority noise, and sends summaries + detected calendar events to WhatsApp.
   - **Every 5 mins:** Checks Google Calendar for events starting in the next 20 minutes and sends a WhatsApp alert.
   - **Daily (`MORNING_BRIEF_TIME`):** Sends a morning summary of today's calendar events and pending reminders.
