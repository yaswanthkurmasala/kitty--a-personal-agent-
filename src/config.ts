import "dotenv/config";
import path from "node:path";

export const config = {
  geminiApiKey: process.env.GEMINI_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL || "gemini-2.5-flash",
  ownerPhone: (process.env.OWNER_PHONE ?? "").replace(/\D/g, ""),
  publicMode: process.env.PUBLIC_MODE === "true",
  whatsappProvider: (process.env.WHATSAPP_PROVIDER || "baileys") as "baileys" | "cloud",
  usePairingCode: process.env.USE_PAIRING_CODE === "true",
  // Official WhatsApp Cloud API (for public Business Account release with native buttons)
  cloudApiToken: process.env.WHATSAPP_CLOUD_TOKEN ?? "",
  cloudPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
  cloudVerifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "whatsapp_agent_verify",
  webhookPort: Number(process.env.WEBHOOK_PORT) || 3000,
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
  telegramOwnerId: process.env.TELEGRAM_OWNER_ID ?? "",
  telegramAllowedIds: (process.env.TELEGRAM_ALLOWED_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  telegramWebhookUrl: process.env.TELEGRAM_WEBHOOK_URL || process.env.RENDER_EXTERNAL_URL || "",
  telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET ?? "",

  timezone: process.env.TIMEZONE || "UTC",
  weatherCity: process.env.WEATHER_CITY || "Hyderabad",
  morningBriefTime: process.env.MORNING_BRIEF_TIME || "08:00",
  eveningDigestTime: process.env.EVENING_DIGEST_TIME || "20:00",
  quietHoursStart: process.env.QUIET_HOURS_START || "22:00",
  quietHoursEnd: process.env.QUIET_HOURS_END || "07:00",
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
  googleRedirectUri:
    process.env.GOOGLE_REDIRECT_URI || "http://localhost:3000/oauth2callback",
  emailEventMode: (process.env.EMAIL_EVENT_MODE || "ask") as "ask" | "auto",
  gmailPollMinutes: Math.max(1, Number(process.env.GMAIL_POLL_MINUTES) || 2),
  dataDir: path.resolve(process.cwd(), "data"),
  authInfoDir: path.resolve(process.cwd(), "auth_info"),
  googleTokensPath: path.resolve(process.cwd(), "data", "google-tokens.json"),
};

export function validateCoreConfig(): void {
  const missing: string[] = [];
  if (!config.geminiApiKey || config.geminiApiKey === "your_gemini_api_key_here") {
    missing.push("GEMINI_API_KEY");
  }
  if (!config.publicMode && (!config.ownerPhone || config.ownerPhone === "your_phone_number_here")) {
    missing.push("OWNER_PHONE (or set PUBLIC_MODE=true)");
  }
  if (config.whatsappProvider === "cloud" && (!config.cloudApiToken || !config.cloudPhoneNumberId)) {
    missing.push("WHATSAPP_CLOUD_TOKEN and WHATSAPP_PHONE_NUMBER_ID");
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables in .env: ${missing.join(", ")}. See docs/SETUP_GUIDE.md.`
    );
  }
}

export function isGoogleConfigured(): boolean {
  return Boolean(config.googleClientId && config.googleClientSecret);
}
