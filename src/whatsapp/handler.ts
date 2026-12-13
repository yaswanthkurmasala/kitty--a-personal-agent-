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
      "🤖 **Kitty — Your Personal AI Assistant**",
      "_Chat naturally via text, voice notes, photos, or PDFs in Telugu, Tenglish, or English._",
      "",
      "📌 **Daily Productivity**",
      "• **Reminders:** _Remind me to call Alex tomorrow at 4 PM_",
      ...(owner
        ? [
            "• **Gmail:** _Check my unread emails_ / _Which jobs did I apply to?_",
            "• **Calendar:** _What's on my calendar today?_ / _Book meeting Friday 3 PM_",
          ]
        : []),
      "• **Personal Vault:** _Save my WiFi password as 12345_",
      "",
      "💰 **Finance & Health**",
      "• **Expenses & PDF:** _Log 250 for lunch_ / _Send expense dashboard PDF_",
      "• **Monthly Bills:** _Add monthly current bill on the 20th_",
      "• **Meal & Macros:** Send a food photo to log calories, protein, carbs & fat",
      "• **Habits:** _Create a daily habit to drink water at 09:00_",
      "",
      "🧰 **Smart Tools**",
      "• **Weather & GPS:** Send your Location pin or ask _What's the weather today?_",
      "• **Link Summarizer:** Send any YouTube or article link",
      ...(owner
        ? ["• **PC Helper:** _Check PC battery_ / _List Downloads files_"]
        : []),
      "",
      `📊 **Status:** ${reminders.length} active reminder(s) • ${prefs.length} preference(s)`,
      "⚡ **Commands:** `/help` • `/id` • `/reset`",
    ];
    return lines.join("\n");
  }

  return runAgent(userId, text, media, userName);
}
