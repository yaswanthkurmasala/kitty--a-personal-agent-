import { clearMessages, listPendingReminders, listPreferences } from "../db/index.js";
import { runAgent } from "../agent/gemini.js";
import { isOwnerUser } from "../agent/tools.js";
import type { MediaAttachment } from "./client.js";

export async function handleIncomingMessage(
  userId: string,
  text: string,
  media?: MediaAttachment,
  userName?: string
): Promise<string> {
  const lower = text.trim().toLowerCase();

  if (!media && lower === "/reset") {
    await clearMessages(userId);
    return "Conversation memory cleared. Fresh start!";
  }

  if (!media && (lower === "/help" || lower === "/start" || lower === "help")) {
    const reminders = await listPendingReminders(userId);
    const prefs = await listPreferences(userId);
    const owner = isOwnerUser(userId);
    const lines = [
      "**Kitty — Your Personal AI Assistant**",
      "Just chat naturally (text, voice notes, photos, or PDFs) in Telugu, Tenglish, or English!",
      "",
      "**What I Can Do:**",
      "• **Reminders:** _Remind me to call Alex tomorrow at 4 PM_",
      ...(owner
        ? [
            "• **Gmail & Search:** _Check my unread emails_ / _Which jobs did I apply to?_",
            "• **Google Calendar:** _What's on my calendar today?_ / _Book meeting Friday 3 PM_",
          ]
        : []),
      "• **Expenses & Dashboard PDF:** _Log 250 for lunch_ / _Send expense dashboard PDF_",
      "• **Meal & Macro Tracker:** Send a food photo to log calories, protein, carbs & fat",
      "• **Personal Vault:** _Save my WiFi password as 12345_ / _What's my WiFi password?_",
      "• **Habits & Streaks:** _Create a daily habit to drink water at 09:00_",
      "• **Monthly Bills & EMIs:** _Add monthly current bill on the 20th_",
      "• **Weather & GPS Pin:** Send your Location pin or ask _What's the weather today?_",
      "• **YouTube & Link Summarizer:** Send any YouTube or article link to summarize",
      ...(owner
        ? ["• **PC Helper:** _Check PC battery_ / _List Downloads files_ (reply 1, 2, Next, Back)"]
        : []),
      "",
      `Active reminders: ${reminders.length} | Saved preferences: ${prefs.length}`,
      "Shortcuts: `/help` (this list), `/id` (your Telegram ID), `/reset` (clear chat history)",
    ];
    return lines.join("\n");
  }

  return runAgent(userId, text, media, userName);
}
