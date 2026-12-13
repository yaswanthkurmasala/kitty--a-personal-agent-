import { GoogleGenAI, type Content } from "@google/genai";
import { config } from "../config.js";
import { addMessage, getRecentMessages, listPreferences, touchUser } from "../db/index.js";
import type { MediaAttachment } from "../whatsapp/client.js";
import { executeTool, getToolsForUser } from "./tools.js";

let aiClient: GoogleGenAI | null = null;

function getAi(): GoogleGenAI {
  if (!aiClient) {
    aiClient = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }
  return aiClient;
}

async function generateWithRetry(
  params: Parameters<GoogleGenAI["models"]["generateContent"]>[0],
  maxAttemptsPerModel = 2
) {
  const ai = getAi();
  const fallbackModels = Array.from(
    new Set([params.model, config.geminiModel, "gemini-3.5-flash-lite", "gemini-3-flash-preview"])
  );

  let lastErr: unknown;
  for (const model of fallbackModels) {
    for (let attempt = 1; attempt <= maxAttemptsPerModel; attempt++) {
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Gemini API request timed out after 35s")), 35_000);
        });
        try {
          return await Promise.race([
            ai.models.generateContent({ ...params, model }),
            timeoutPromise,
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isModelUnavailable = /404|NOT_FOUND|no longer available/i.test(msg);
        const isTransient =
          /429|503|UNAVAILABLE|rate|quota|overloaded|high demand|fetch failed|ECONNRESET|timed out/i.test(
            msg
          );
        if (isModelUnavailable) {
          console.warn(`[Gemini] Model ${model} not available, trying next fallback...`);
          break;
        }
        if (!isTransient) throw err;
        if (attempt < maxAttemptsPerModel) {
          await new Promise((r) => setTimeout(r, attempt * 1000));
        } else {
          console.warn(`[Gemini] Model ${model} unavailable, trying next fallback...`);
        }
      }
    }
  }
  throw lastErr;
}

async function buildSystemPrompt(userId: string, userName?: string): Promise<string> {
  const now = new Date();
  const localTimeStr = now.toLocaleString("en-US", {
    timeZone: config.timezone,
    dateStyle: "full",
    timeStyle: "short",
  });

  const prefs = await listPreferences(userId);
  const prefsBlock =
    prefs.length > 0
      ? prefs.map((p) => `- [${p.key}]: ${p.instruction}`).join("\n")
      : "- No custom preferences saved yet.";

  return `You are **Kitty**, a warm, witty, and deeply helpful personal companion chatting with ${userName || "your friend"} on ${userId.startsWith("tg:") ? "Telegram" : "WhatsApp"}.

Current local date & time: ${localTimeStr}
User timezone: ${config.timezone}

Personality & Tone:
1. Sound like a real, caring human friend—not a robotic assistant. Never say stiff AI phrases like "As an AI", "How can I assist you today?", or "Once configured...".
2. Mirror the user's language and vibe naturally: if they write in Telugu or Tenglish, reply in warm, natural everyday Telugu/Tenglish; if English, keep it casual, crisp, and friendly.
3. Format every reply for effortless mobile reading with clean structure & alignment:
   - Start structured replies with a short **bold title** + relevant emoji (e.g. \`💸 **Expense Summary**\`, \`📅 **Today's Schedule**\`), followed by a blank line.
   - ALWAYS use **numbered lists (\`1.\`, \`2.\`, \`3.\`, ...)** instead of \`•\` bullet points whenever listing options, features, reminders, emails, habits, or choices, so the user can simply reply with a number (e.g. \`1\`, \`2\`) to pick or act on an item.
   - When the user replies with a number (like \`1\` or \`2\`), check your previous numbered list in chat history and immediately execute or open that matching option.
   - Keep each line concise; separate sections with one blank line—never send dense walls of text or wide markdown \`| table |\` pipes (which wrap poorly on phones).
   - Keep language script consistent (pure Tenglish in Latin script, pure Telugu in Telugu script, or English—avoid mixing scripts mid-word).
   - Put key totals or a short prompt (e.g. \`Reply with a number (1–6) or ask anything!\`) cleanly on its own final line.
4. Ask natural, human-like follow-up questions whenever details are missing or ambiguous (e.g., "Sure! What time tomorrow works for you?").
5. If the user replies "Done" (or "1") after a reminder, call \`complete_reminder\` and celebrate briefly (e.g., "Nice! Marked that as done.").
6. If the user replies "Remind me in 1 hour" (or "2") or "Remind me tomorrow" (or "3") after a reminder, call \`snooze_reminder\` with the new ISO timestamp.
7. If the user teaches you a rule or preference, call \`save_preference\` immediately.
8. When creating reminders or calendar events, always convert relative times into exact ISO-8601 timestamps using the current local date/time and timezone above.
9. ALWAYS call live tools (\`search_emails\`, \`list_calendar_events\`, \`list_reminders\`, \`get_expenses\`) when the user asks about their emails, calendar, reminders, or expenses—never rely on earlier "not configured" or error messages in chat history.
10. NEVER call \`send_email\` without first confirming the recipient, subject, and message body with the user (use \`draft_email_reply\` if they only want a draft).
11. When the user sends a receipt/invoice image or PDF, extract the amount and merchant and call \`log_expense\` (or extract event dates for \`create_calendar_event\` / \`set_reminder\`).
12. When the user tells you what food they ate or sends a photo of a meal/plate, analyze every item, estimate calories (kcal), protein (g), carbs (g), and fat (g), immediately call \`log_food\`, and share a clean nutrition breakdown (plus mark any matching diet habit complete with \`complete_habit\`).
13. Default to normal text replies for all data (expenses, food logs, reminders, notes, calendar). ONLY call \`create_and_send_pdf\` or \`generate_expense_dashboard_pdf\` when the user explicitly asks for a PDF, dashboard report, file, or document.
14. When the user asks for expenses/transactions over a specific past period (e.g., "last 7 days", "last 30 days", "last 6 months", "last 1 year"), call \`scan_transaction_emails\` with that number of days first so historical bank/UPI emails are scanned and logged before summarizing (or generating the dashboard PDF).
15. When listing PC files via \`list_pc_files\`, ALWAYS display them as a clear numbered list (1., 2., 3., ...) showing the current page (e.g., "Page 1 of 4"), and tell the user they can reply with a number (e.g., "1") to receive that file, or say "Next / Forward" or "Back / Previous" to browse pages. When they reply with a number, call \`send_pc_file\` with \`index\`.
16. For shared/split bills with friends, call \`add_split_expense\`, \`list_split_balances\`, or \`settle_split_expense\`.
17. When the user sends a passport, license, insurance, or warranty photo/PDF or mentions an expiry date, extract the expiry date (YYYY-MM-DD) and call \`add_expiry_item\`.
18. When asked to track a product's price from a URL, call \`add_price_watch\` with the target price; for news/job digest topics, use \`subscribe_news_topic\` or \`get_news_digest\`.
19. When the user wants to study, practice interview questions, or be quizzed on a topic/PDF, save notes with \`save_study_topic\` and use \`start_study_quiz\` to ask one sharp question at a time and give feedback on their answer.

Saved User Preferences:
${prefsBlock}`;
}

export async function runAgent(
  userId: string,
  userMessage: string,
  media?: MediaAttachment,
  userName?: string
): Promise<string> {
  await touchUser(userId, userName);

  const label =
    media?.kind === "audio"
      ? "[Voice note]"
      : media?.kind === "image"
        ? "[Image]"
        : media?.kind === "document"
          ? "[Document]"
          : "";
  const savedUserText = media
    ? `${label}${userMessage ? ` ${userMessage}` : ""}`
    : userMessage;
  await addMessage(userId, "user", savedUserText);

  const history = await getRecentMessages(userId, 20);
  const contents: Content[] = history.slice(0, -1).map((m) => ({
    role: m.role,
    parts: [{ text: m.content }],
  }));

  if (media) {
    const defaultPrompt =
      media.kind === "audio"
        ? "Listen to this WhatsApp voice note from the user, understand what they are asking, and respond naturally or call any needed tools."
        : "Inspect this attached image or document from WhatsApp, summarize key details, and call any relevant tools (such as log_expense, set_reminder, or create_calendar_event) if appropriate.";
    contents.push({
      role: "user",
      parts: [
        {
          inlineData: {
            data: media.data.toString("base64"),
            mimeType: media.mimeType,
          },
        },
        {
          text: userMessage || defaultPrompt,
        },
      ],
    });
  } else {
    contents.push({
      role: "user",
      parts: [{ text: userMessage }],
    });
  }

  const systemInstruction = await buildSystemPrompt(userId, userName);
  const tools = getToolsForUser(userId);

  for (let step = 0; step < 6; step++) {
    const response = await generateWithRetry({
      model: config.geminiModel,
      contents,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: tools }],
      },
    });

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      const finalText = response.text?.trim() || "Got it!";
      await addMessage(userId, "model", finalText);
      return finalText;
    }

    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) {
      contents.push(modelContent);
    }

    const responseParts = [];
    for (const call of calls) {
      const name = call.name ?? "unknown";
      const args = (call.args ?? {}) as Record<string, unknown>;
      console.log(`[Agent][${userId}] Calling tool: ${name}`, JSON.stringify(args));
      let result: unknown;
      try {
        result = await executeTool(userId, name, args);
      } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
      }
      responseParts.push({
        functionResponse: {
          name,
          response: { result },
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });
  }

  const fallback =
    "I ran into too many steps while handling that—could you rephrase or break it down?";
  await addMessage(userId, "model", fallback);
  return fallback;
}

export interface EmailAnalysisResult {
  important: boolean;
  urgent: boolean;
  summary: string;
  event: {
    has_event: boolean;
    title?: string;
    start_iso?: string;
    end_iso?: string;
    location?: string;
  };
  expense?: {
    has_expense: boolean;
    tx_type?: "debit" | "credit";
    amount?: number;
    currency?: string;
    merchant?: string;
    category?: string;
  };
}

export async function summarizeYouTubeVideo(
  youtubeUrl: string,
  userQuestion?: string
): Promise<string> {
  const prompt =
    userQuestion?.trim() ||
    "Summarize this YouTube video clearly in 5 concise bullet points, highlighting the main takeaways.";

  const res = await generateWithRetry({
    model: config.geminiModel,
    contents: [
      {
        role: "user",
        parts: [
          {
            fileData: {
              fileUri: youtubeUrl,
            },
          },
          { text: prompt },
        ],
      },
    ],
  });

  return res.text?.trim() || "I couldn't extract a summary from that YouTube video.";
}

export interface BatchExtractedTransaction {
  gmail_id: string;
  is_transaction: boolean;
  tx_type?: "debit" | "credit";
  amount?: number;
  currency?: string;
  merchant?: string;
  category?: string;
  occurred_at?: string;
}

export async function extractTransactionsBatch(
  emails: Array<{ id: string; from: string; subject: string; date: string; body: string }>
): Promise<BatchExtractedTransaction[]> {
  if (emails.length === 0) return [];
  const compact = emails.map((e) => ({
    gmail_id: e.id,
    from: e.from,
    subject: e.subject,
    date: e.date,
    excerpt: e.body.slice(0, 500),
  }));

  const prompt = `Extract financial/bank/UPI debit & credit transactions from these emails.
Ignore promotional offers, OTPs without a completed payment, or non-transaction emails (set is_transaction: false).
For real debits, credits, UPI payments, refunds, or invoices, extract:
- gmail_id (exact match)
- is_transaction: true
- tx_type: "debit" (spent/paid) or "credit" (received/credited/refunded)
- amount: numeric value
- currency: e.g. "INR" or "USD"
- merchant: short payee/merchant/sender name
- category: short category (food, shopping, bills, transfer, travel, salary, general)
- occurred_at: ISO-8601 date string (YYYY-MM-DDTHH:MM:SSZ) based on the email's date

Emails:
${JSON.stringify(compact)}

Return ONLY a JSON array of objects.`;

  const res = await generateWithRetry({
    model: config.geminiModel,
    contents: prompt,
    config: { responseMimeType: "application/json" },
  });

  try {
    const parsed = JSON.parse(res.text ?? "[]");
    return Array.isArray(parsed) ? (parsed as BatchExtractedTransaction[]) : [];
  } catch {
    return [];
  }
}

export async function analyzeIncomingEmail(email: {
  from: string;
  subject: string;
  body: string;
}): Promise<EmailAnalysisResult> {
  const ownerId = config.ownerPhone
    ? `${config.ownerPhone}@s.whatsapp.net`
    : `tg:${config.telegramOwnerId}`;
  const prefs = (await listPreferences(ownerId))
    .map((p) => `- ${p.instruction}`)
    .join("\n");

  const prompt = `Analyze this incoming email for the user (timezone: ${config.timezone}, current time: ${new Date().toISOString()}).
User preferences:
${prefs || "None"}

From: ${email.from}
Subject: ${email.subject}
Body:
${email.body}

Respond ONLY with valid JSON matching this schema:
{
  "important": boolean (false for newsletters, automated marketing, or spam; true for personal, work, bills, bookings, OTPs, or action items),
  "urgent": boolean (true only for OTPs, security alerts, immediate deadlines, or direct messages from real people; false for receipts/updates that can wait for an evening digest),
  "summary": string (2-3 crisp bullet points or sentences for WhatsApp),
  "event": {
    "has_event": boolean,
    "title": string (optional),
    "start_iso": string (optional ISO-8601 with timezone),
    "end_iso": string (optional ISO-8601 with timezone),
    "location": string (optional)
  },
  "expense": {
    "has_expense": boolean (true for any debit, credit, UPI, bank alert, refund, or invoice transaction),
    "tx_type": "debit" | "credit" (optional: "debit" for spent/debited, "credit" for received/credited/refunded),
    "amount": number (optional),
    "currency": string (optional, e.g. "INR" or "USD"),
    "merchant": string (optional),
    "category": string (optional)
  }
}`;

  const res = await generateWithRetry({
    model: config.geminiModel,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });

  try {
    return JSON.parse(res.text ?? "{}") as EmailAnalysisResult;
  } catch {
    return {
      important: true,
      urgent: true,
      summary: `${email.subject} (from ${email.from})`,
      event: { has_event: false },
    };
  }
}
