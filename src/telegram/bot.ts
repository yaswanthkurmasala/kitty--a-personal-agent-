import { config } from "../config.js";
import { upsertPreference } from "../db/index.js";
import { synthesizeVoiceReply } from "../services/tts.js";
import { getWeatherForCity } from "../services/weather.js";
import type { IncomingMessageCallback, MediaAttachment } from "../whatsapp/client.js";

function tgApiUrl(method: string): string {
  return `https://api.telegram.org/bot${config.telegramBotToken}/${method}`;
}

async function callTelegram(
  method: string,
  body: Record<string, unknown>,
  externalSignal?: AbortSignal
): Promise<any> {
  const timeoutSignal = AbortSignal.timeout(35_000);
  const signal = externalSignal
    ? AbortSignal.any([timeoutSignal, externalSignal])
    : timeoutSignal;
  const res = await fetch(tgApiUrl(method), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const json = (await res.json()) as { ok: boolean; result?: any; description?: string };
  if (!json.ok) {
    throw new Error(`Telegram API ${method} failed: ${json.description || res.status}`);
  }
  return json.result;
}

const userQueues = new Map<string, Promise<void>>();

function enqueueForUser(userKey: string, task: () => Promise<void>): void {
  const prev = userQueues.get(userKey) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(task)
    .finally(() => {
      if (userQueues.get(userKey) === next) {
        userQueues.delete(userKey);
      }
    });
  userQueues.set(userKey, next);
}

function splitTelegramChunks(text: string, maxLen = 3800): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n", maxLen);
    if (splitAt < maxLen * 0.5) splitAt = remaining.lastIndexOf(" ", maxLen);
    if (splitAt <= 0) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function markdownToTelegramHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s.,!?;:)]|$)/g, "$1<b>$2</b>")
    .replace(/`([^`\n]+?)`/g, "<code>$1</code>");
}

export async function sendTelegramMessage(chatId: string, text: string): Promise<void> {
  if (!config.telegramBotToken) return;
  for (const chunk of splitTelegramChunks(text)) {
    try {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: markdownToTelegramHtml(chunk),
        parse_mode: "HTML",
      });
    } catch {
      await callTelegram("sendMessage", {
        chat_id: chatId,
        text: chunk,
      });
    }
  }
}

export async function sendTelegramVoice(chatId: string, audioBuffer: Buffer): Promise<void> {
  if (!config.telegramBotToken) return;
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("title", "Kitty Voice Reply");
  form.append("audio", new Blob([new Uint8Array(audioBuffer)], { type: "audio/wav" }), "reply.wav");
  const res = await fetch(tgApiUrl("sendAudio"), {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Telegram sendAudio failed: ${res.status}`);
  }
}

export async function sendTelegramDocument(
  chatId: string,
  fileBuffer: Buffer,
  fileName: string,
  caption?: string,
  mimeType = "application/pdf"
): Promise<void> {
  if (!config.telegramBotToken) return;
  const form = new FormData();
  form.append("chat_id", chatId);
  if (caption) form.append("caption", caption);
  form.append(
    "document",
    new Blob([new Uint8Array(fileBuffer)], { type: mimeType }),
    fileName
  );
  const res = await fetch(tgApiUrl("sendDocument"), {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (!res.ok || (json && !json.ok)) {
    throw new Error(`Telegram sendDocument failed: ${json?.description || res.status}`);
  }
}

export async function sendTelegramHabitCard(
  chatId: string,
  habitName: string,
  streak: number
): Promise<void> {
  if (!config.telegramBotToken) return;
  const text = [
    "Daily Habit Check-in: *" + habitName + "*",
    `Current streak: ${streak} day(s)!`,
    "",
    "Ready to mark it done for today?",
  ].join("\n");
  const prefix = "Completed habit ";
  const maxHabitBytes = 64 - Buffer.byteLength(prefix, "utf8");
  let safeHabit = habitName;
  while (Buffer.byteLength(safeHabit, "utf8") > maxHabitBytes) {
    safeHabit = safeHabit.slice(0, -1);
  }
  await callTelegram("sendMessage", {
    chat_id: chatId,
    text: markdownToTelegramHtml(text),
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: `Done (${habitName})`, callback_data: `${prefix}${safeHabit}` }]],
    },
  });
}

export async function sendTelegramReminderCard(
  chatId: string,
  reminderId: number,
  title: string,
  scheduledAtIso: string
): Promise<void> {
  if (!config.telegramBotToken) return;
  const timeStr = new Date(scheduledAtIso).toLocaleString("en-US", {
    timeZone: config.timezone,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  const text = [
    "Just a friendly reminder about something you wanted to come back to:",
    "",
    title,
    `Scheduled for ${timeStr}.`,
    "",
    "Ready to tick this off, or shall I remind you a little later?",
  ].join("\n");

  await callTelegram("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: {
      inline_keyboard: [
        [{ text: "Done", callback_data: `Done` }],
        [{ text: "Remind me in 1 hour", callback_data: `Remind me in 1 hour` }],
        [{ text: "Remind me tomorrow", callback_data: `Remind me tomorrow` }],
      ],
    },
  });
}

async function downloadTelegramFile(
  fileId: string,
  mimeType: string,
  kind: MediaAttachment["kind"]
): Promise<MediaAttachment> {
  const fileInfo = (await callTelegram("getFile", { file_id: fileId })) as {
    file_path?: string;
  };
  if (!fileInfo.file_path) {
    throw new Error("Telegram getFile returned no file_path");
  }
  const fileUrl = `https://api.telegram.org/file/bot${config.telegramBotToken}/${fileInfo.file_path}`;
  const res = await fetch(fileUrl, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    throw new Error(`Telegram file download failed: HTTP ${res.status}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return {
    data: Buffer.from(arrayBuf),
    mimeType,
    kind,
  };
}

let isTelegramStopping = false;
let pollAbortController: AbortController | null = null;

export function stopTelegramBot(): void {
  isTelegramStopping = true;
  pollAbortController?.abort();
  pollAbortController = null;
}

export function startTelegramBot(onMessage: IncomingMessageCallback): void {
  if (!config.telegramBotToken) {
    return;
  }

  isTelegramStopping = false;
  let offset = 0;
  console.log("[Telegram] Bot polling started.");

  const handleUpdate = async (upd: any): Promise<void> => {
    if (upd.callback_query) {
      const cb = upd.callback_query;
      const chatId = String(cb.message?.chat?.id ?? cb.from?.id ?? "");
      const senderId = String(cb.from?.id ?? "");
      if (!chatId) return;
      if (!config.publicMode && (!config.telegramOwnerId || senderId !== config.telegramOwnerId)) {
        return;
      }

      await callTelegram("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
      const dataText = String(cb.data ?? "");
      try {
        const reply = await onMessage(`tg:${chatId}`, dataText, undefined, cb.from?.first_name);
        if (reply.trim()) {
          await sendTelegramMessage(chatId, reply.trim());
        }
      } catch (msgErr) {
        const reason = msgErr instanceof Error ? msgErr.message : String(msgErr);
        console.error("[Telegram] Callback error:", msgErr);
        await sendTelegramMessage(chatId, `⚠️ Error: ${reason.slice(0, 220)}`).catch(() => {});
      }
      return;
    }

    const msg = upd.message;
    if (!msg) return;

    const chatId = String(msg.chat?.id ?? "");
    const senderId = String(msg.from?.id ?? "");
    const userName: string | undefined = msg.from?.first_name;
    if (!chatId) return;

    if (!config.publicMode) {
      if (!config.telegramOwnerId) {
        console.log(
          `[Telegram] Received message from user ID ${senderId}. Set TELEGRAM_OWNER_ID=${senderId} in .env.`
        );
        await sendTelegramMessage(
          chatId,
          `Your Telegram User ID is: ${senderId}\nAdd TELEGRAM_OWNER_ID=${senderId} to .env and restart to enable private access.`
        );
        return;
      }
      if (senderId !== config.telegramOwnerId) {
        return;
      }
    }

    const text = String(msg.text ?? msg.caption ?? "");
    if (msg.location) {
      const { latitude, longitude } = msg.location as { latitude: number; longitude: number };
      await upsertPreference(`tg:${chatId}`, "weather_coords", `${latitude},${longitude}`);
      const w = await getWeatherForCity(undefined, { latitude, longitude });
      await sendTelegramMessage(
        chatId,
        w
          ? `Location saved! Here's your local weather:\n${w.summary}`
          : "Location saved! I'll use this for your weather updates."
      );
      return;
    }

    try {
      let media: MediaAttachment | undefined;

      if (msg.voice?.file_id) {
        media = await downloadTelegramFile(
          msg.voice.file_id,
          msg.voice.mime_type || "audio/ogg",
          "audio"
        );
      } else if (Array.isArray(msg.photo) && msg.photo.length > 0) {
        const largest = msg.photo[msg.photo.length - 1];
        media = await downloadTelegramFile(largest.file_id, "image/jpeg", "image");
      } else if (
        msg.document?.file_id &&
        (msg.document.mime_type === "application/pdf" ||
          msg.document.mime_type?.startsWith("text/"))
      ) {
        media = await downloadTelegramFile(
          msg.document.file_id,
          msg.document.mime_type || "application/pdf",
          "document"
        );
      }

      if (!text.trim() && !media) return;

      await callTelegram("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
      const reply = await onMessage(`tg:${chatId}`, text.trim(), media, userName);
      if (reply.trim()) {
        await sendTelegramMessage(chatId, reply.trim());
        if (media?.kind === "audio") {
          const voiceBuf = await synthesizeVoiceReply(reply.trim());
          if (voiceBuf) {
            await sendTelegramVoice(chatId, voiceBuf).catch(() => {});
          }
        }
      }
    } catch (msgErr) {
      const reason = msgErr instanceof Error ? msgErr.message : String(msgErr);
      console.error("[Telegram] Message handling error:", msgErr);
      await sendTelegramMessage(
        chatId,
        `⚠️ Something went wrong: ${reason.slice(0, 220)}`
      ).catch(() => {});
    }
  };

  const poll = async (): Promise<void> => {
    if (isTelegramStopping) return;
    pollAbortController = new AbortController();
    try {
      const updates = (await callTelegram(
        "getUpdates",
        {
          offset,
          timeout: 25,
          allowed_updates: ["message", "callback_query"],
        },
        pollAbortController.signal
      )) as Array<any>;

      for (const upd of updates) {
        offset = upd.update_id + 1;
        const queueKey = String(
          upd.message?.chat?.id ?? upd.callback_query?.message?.chat?.id ?? upd.callback_query?.from?.id ?? "global"
        );
        // Process different chats concurrently; serialize per chat so history/tools never race
        enqueueForUser(queueKey, () =>
          handleUpdate(upd).catch((err) => console.error("[Telegram] Unhandled update error:", err))
        );
      }
    } catch (err) {
      if (isTelegramStopping || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      console.error("[Telegram] Polling error:", err);
      await new Promise((r) => setTimeout(r, 3000));
    } finally {
      pollAbortController = null;
    }

    if (!isTelegramStopping) {
      setImmediate(() => {
        void poll();
      });
    }
  };

  void poll();
}
