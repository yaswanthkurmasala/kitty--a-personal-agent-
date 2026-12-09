# Customization Guide

## 1. Customizing via WhatsApp Chat
Just tell the agent how you want it to behave. It will call `save_preference` and store the rule in SQLite:
- *"Keep all email summaries under 2 bullet points."*
- *"Never notify me about emails from LinkedIn or newsletters."*
- *"Always remind me 45 minutes before events that have a physical address."*

Use `/reset` in WhatsApp to clear conversation history without deleting your saved preferences or reminders.

## 2. Email-to-Calendar Mode
In `.env`, set `EMAIL_EVENT_MODE`:
- `ask` *(default)*: Notifies you on WhatsApp about detected events and waits for your reply before creating the Google Calendar event.
- `auto`: Automatically creates the Google Calendar event and schedules a 15-minute WhatsApp reminder.

## 3. Adding New Tools in Code
1. Add a `FunctionDeclaration` entry in `src/agent/tools.ts` (`toolDeclarations`).
2. Add the corresponding `case` handler in `executeTool()` in `src/agent/tools.ts`.
3. Restart with `npm run dev`.
