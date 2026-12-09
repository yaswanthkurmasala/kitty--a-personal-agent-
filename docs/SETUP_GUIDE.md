# Setup Guide

Everything required to run this agent is **\$0**.

## 1. Get a Free Gemini API Key
1. Go to [Google AI Studio](https://aistudio.google.com/apikey).
2. Click **Create API key** (Free Tier).
3. Copy `.env.example` to `.env` and set `GEMINI_API_KEY=...`.

## 2. Set Your WhatsApp Owner Number
1. In `.env`, set `OWNER_PHONE` to your WhatsApp phone number in international format **without `+`, spaces, or dashes** (e.g., `919876543210` or `14155552671`).
2. Set `TIMEZONE` to your local IANA timezone (e.g., `Asia/Kolkata`, `America/New_York`).

## 3. Connect Gmail & Google Calendar (Optional)
1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create a free project.
2. Go to **APIs & Services → Library** and enable:
   - **Gmail API**
   - **Google Calendar API**
3. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External**, fill in app name, and add your own Gmail address under **Test users**.
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Authorized redirect URI: `http://localhost:3000/oauth2callback`
5. Copy the **Client ID** and **Client Secret** into `.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`).
6. Run the one-time authorization script:
   ```bash
   npm run auth:google
   ```
   Open the printed URL, approve access, and tokens will be saved to `data/google-tokens.json`.

## 4. Link WhatsApp & Run
```bash
npm run dev
```
1. A QR code will appear in your terminal.
2. On your phone, open **WhatsApp → Settings → Linked Devices → Link a Device** and scan it.
3. Open your **"Message Yourself"** chat on WhatsApp (or message your number) and say *"Hi! What can you do?"*.
