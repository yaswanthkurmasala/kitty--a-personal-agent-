import { addMessage, clearMessages, listPendingReminders, listPreferences } from "../db/index.js";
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
      "1. **Reminders:** _Remind me to call Alex tomorrow at 4 PM_",
      ...(owner
        ? [
            "2. **Gmail:** _Check my unread emails_ / _Which jobs did I apply to?_",
            "3. **Calendar:** _What's on my calendar today?_ / _Book meeting Friday 3 PM_",
            "4. **Personal Vault:** _Save my WiFi password as 12345_",
          ]
        : ["2. **Personal Vault:** _Save my WiFi password as 12345_"]),
      "",
      "💰 **Finance & Health**",
      ...(owner
        ? [
            "5. **Expenses & PDF:** _Log 250 for lunch_ / _Send expense dashboard PDF_",
            "6. **Monthly Bills:** _Add monthly current bill on the 20th_",
            "7. **Meal & Macros:** Send a food photo to log calories, protein, carbs & fat",
            "8. **Habits:** _Create a daily habit to drink water at 09:00_",
          ]
        : [
            "3. **Expenses & PDF:** _Log 250 for lunch_ / _Send expense dashboard PDF_",
            "4. **Monthly Bills:** _Add monthly current bill on the 20th_",
            "5. **Meal & Macros:** Send a food photo to log calories, protein, carbs & fat",
            "6. **Habits:** _Create a daily habit to drink water at 09:00_",
          ]),
      "",
      "🧰 **Smart Tools**",
      ...(owner
        ? [
            "9. **Weather & GPS:** Send your Location pin or ask _What's the weather today?_",
            "10. **Link Summarizer:** Send any YouTube or article link",
            "11. **PC Helper:** _Check PC battery_ / _List Downloads files_",
          ]
        : [
            "7. **Weather & GPS:** Send your Location pin or ask _What's the weather today?_",
            "8. **Link Summarizer:** Send any YouTube or article link",
          ]),
      "",
      `📊 **Status:** ${reminders.length} active reminder(s) • ${prefs.length} preference(s)`,
      "⚡ **Commands:** `/help` • `/id` • `/reset`",
      "💡 _Reply with a number (e.g. 1, 2) or ask naturally!_",
    ];
    const helpText = lines.join("\n");
    await addMessage(userId, "user", text).catch(() => {});
    await addMessage(userId, "model", helpText).catch(() => {});
    return helpText;
  }

  return runAgent(userId, text, media, userName);
}
