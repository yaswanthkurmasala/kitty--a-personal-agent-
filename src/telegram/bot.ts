import crypto from "node:crypto";
import type http from "node:http";
import { config } from "../config.js";
import { upsertPreference } from "../db/index.js";
import { synthesizeVoiceReply } from "../services/tts.js";
import { getWeatherForCity } from "../services/weather.js";
import type { IncomingMessageCallback, MediaAttachment } from "../whatsapp/client.js";

function tgApiUrl(method: string): string {
  return `https://api.telegram.org/bot${config.telegramBotToken}/${method}`;
}

function isTransientNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message} ${(err as any).cause?.code ?? ""}` : String(err);
  return /ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|fetch failed|UND_ERR_CONNECT_TIMEOUT/i.test(msg);
}

async function callTelegramOnce(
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
  const json = (await res.json()) as {
    ok: boolean;
    result?: any;
    description?: string;
    error_code?: number;
    parameters?: { retry_after?: number };
  };
  if (!json.ok) {
    const err = new Error(`Telegram API ${method} failed: ${json.description || res.status}`) as Error & {
      status?: number;
      retryAfter?: number;
    };
    err.status = json.error_code ?? res.status;
    err.retryAfter = json.parameters?.retry_after;
    throw err;
  }
  return json.result;
}

async function callTelegram(
  method: string,
  body: Record<string, unknown>,
  externalSignal?: AbortSignal,
  retries = 2
): Promise<any> {
  if (method === "getUpdates") {
    return callTelegramOnce(method, body, externalSignal);
  }
  let attempt = 0;
  while (true) {
    try {
      return await callTelegramOnce(method, body, externalSignal);
    } catch (err) {
      if (externalSignal?.aborted || attempt >= retries) throw err;
      const retryAfter = (err as { retryAfter?: number })?.retryAfter;
      const status = (err as { status?: number })?.status;
      const shouldRetry = status === 429 || isTransientNetworkError(err);
      if (!shouldRetry) throw err;
      attempt += 1;
      const delayMs = retryAfter ? Math.min(retryAfter, 10) * 1000 : 1000 * attempt;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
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

  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const idx = placeholders.push(html) - 1;
    return `\u0000TGPH${idx}\u0000`;
  };

  let out = escaped.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (_m, code) =>
    hold(`<pre><code>${code.trimEnd()}</code></pre>`)
  );
  out = out.replace(/`([^`\n]+?)`/g, (_m, code) => hold(`<code>${code}</code>`));
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) =>
    hold(`<a href="${url}">${label}</a>`)
  );
  out = out
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^#{1,3}\s+(.+)$/gm, "<b>$1</b>")
    .replace(/^[ \t]*[-*]\s+/gm, "• ")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s.,!?;:)]|$)/g, "$1<b>$2</b>")
    .replace(/(^|[\s(])_([^_\n]+?)_(?=[\s.,!?;:)]|$)/g, "$1<i>$2</i>");

  return out.replace(/\u0000TGPH(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? "");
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

export async function sendTelegramPhoto(
  chatId: string,
  imageBuffer: Buffer,
  caption?: string
): Promise<void> {
  if (!config.telegramBotToken) return;
  const form = new FormData();
  form.append("chat_id", chatId);
  if (caption) form.append("caption", caption);
  form.append(
    "photo",
    new Blob([new Uint8Array(imageBuffer)], { type: "image/png" }),
    "expense-chart.png"
  );
  const res = await fetch(tgApiUrl("sendPhoto"), {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(25_000),
  });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (!res.ok || (json && !json.ok)) {
    throw new Error(`Telegram sendPhoto failed: ${json?.description || res.status}`);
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
let activeOnMessage: IncomingMessageCallback | null = null;
const seenUpdateIds = new Set<number>();
const unauthorizedNoticeAt = new Map<string, number>();

function isTelegramUserAuthorized(senderId: string): boolean {
  if (config.publicMode) return true;
  if (config.telegramOwnerId && senderId === config.telegramOwnerId) return true;
  return config.telegramAllowedIds.includes(senderId);
}

function markUpdateSeen(updateId: unknown): boolean {
  if (typeof updateId !== "number") return false;
  if (seenUpdateIds.has(updateId)) return true;
  seenUpdateIds.add(updateId);
  if (seenUpdateIds.size > 500) {
    const oldest = seenUpdateIds.values().next().value;
    if (oldest !== undefined) seenUpdateIds.delete(oldest);
  }
  return false;
}

function getWebhookSecret(): string {
  if (config.telegramWebhookSecret) return config.telegramWebhookSecret;
  if (!config.telegramBotToken) return "";
  return crypto.createHash("sha256").update(config.telegramBotToken).digest("hex").slice(0, 32);
}

function resolveWebhookUrl(): string {
  const raw = config.telegramWebhookUrl.trim().replace(/\/+$/, "");
  if (!raw) return "";
  return raw.endsWith("/telegram/webhook") ? raw : `${raw}/telegram/webhook`;
}

function startTypingHeartbeat(chatId: string, action: "typing" | "upload_voice" = "typing"): () => void {
  let stopped = false;
  const sendAction = () => {
    if (stopped || isTelegramStopping) return;
    void callTelegram("sendChatAction", { chat_id: chatId, action }, undefined, 0).catch(() => {});
  };
  sendAction();
  const timer = setInterval(sendAction, 4_000);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

async function processTelegramUpdate(upd: any, onMessage: IncomingMessageCallback): Promise<void> {
  if (markUpdateSeen(upd?.update_id)) return;

  if (upd.callback_query) {
    const cb = upd.callback_query;
    const chatId = String(cb.message?.chat?.id ?? cb.from?.id ?? "");
    const senderId = String(cb.from?.id ?? "");
    if (!chatId) return;
    if (!isTelegramUserAuthorized(senderId)) {
      return;
    }

    await callTelegram("answerCallbackQuery", { callback_query_id: cb.id }, undefined, 0).catch(() => {});
    const dataText = String(cb.data ?? "");
    const stopTyping = startTypingHeartbeat(chatId);
    try {
      const reply = await onMessage(`tg:${chatId}`, dataText, undefined, cb.from?.first_name);
      if (reply.trim()) {
        await sendTelegramMessage(chatId, reply.trim());
      }
    } catch (msgErr) {
      const reason = msgErr instanceof Error ? msgErr.message : String(msgErr);
      console.error("[Telegram] Callback error:", msgErr);
      await sendTelegramMessage(chatId, `⚠️ Error: ${reason.slice(0, 220)}`).catch(() => {});
    } finally {
      stopTyping();
    }
    return;
  }

  const msg = upd.message;
  if (!msg) return;

  const chatId = String(msg.chat?.id ?? "");
  const senderId = String(msg.from?.id ?? "");
  const userName: string | undefined = msg.from?.first_name;
  if (!chatId) return;

  if (!config.publicMode && !config.telegramOwnerId) {
    console.log(
      `[Telegram] Received message from user ID ${senderId}. Set TELEGRAM_OWNER_ID=${senderId} in .env.`
    );
    await sendTelegramMessage(
      chatId,
      `Your Telegram User ID is: ${senderId}\nAdd TELEGRAM_OWNER_ID=${senderId} to .env and restart to enable private access.`
    );
    return;
  }

  let text = String(msg.text ?? msg.caption ?? "");
  if (/^\/id(?:\s|$)/i.test(text.trim())) {
    await sendTelegramMessage(chatId, `Your Telegram User ID is: \`${senderId}\``);
    return;
  }

  if (!isTelegramUserAuthorized(senderId)) {
    const now = Date.now();
    const lastNotified = unauthorizedNoticeAt.get(chatId) ?? 0;
    if (now - lastNotified > 10 * 60_000) {
      unauthorizedNoticeAt.set(chatId, now);
      await sendTelegramMessage(
        chatId,
        `🔒 This bot is currently in private mode.\nYour Telegram User ID is: \`${senderId}\`\nAsk the owner to add your ID to \`TELEGRAM_ALLOWED_IDS\` or set \`PUBLIC_MODE=true\` on Render.`
      ).catch(() => {});
    }
    return;
  }

  if (/^\/start(?:\s|$)/i.test(text.trim())) {
    text = "/help";
  }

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

  const hasDownloadableMedia = Boolean(
    msg.voice?.file_id ||
      (Array.isArray(msg.photo) && msg.photo.length > 0) ||
      (msg.document?.file_id &&
        (msg.document.mime_type === "application/pdf" ||
          msg.document.mime_type?.startsWith("text/")))
  );
  if (!text.trim() && !hasDownloadableMedia) return;

  const stopTyping = startTypingHeartbeat(chatId);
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

    const reply = await onMessage(`tg:${chatId}`, text.trim(), media, userName);
    if (reply.trim()) {
      const isHelpCmd = /^\/(?:help|start)(?:\s|$)/i.test(text.trim()) || text.trim().toLowerCase() === "help";
      if (isHelpCmd) {
        await callTelegram("sendMessage", {
          chat_id: chatId,
          text: markdownToTelegramHtml(reply.trim()),
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "💸 Expenses", callback_data: "Show my expenses summary for last 7 days" },
                { text: "⏰ Reminders", callback_data: "List my pending reminders" },
              ],
              [
                { text: "📅 Today", callback_data: "What is on my calendar today?" },
                { text: "📊 Expense Chart", callback_data: "Send my expense chart image" },
              ],
              [
                { text: "📄 Expense PDF", callback_data: "Send my expense dashboard PDF" },
                { text: "📰 News Digest", callback_data: "Get my news digest" },
              ],
            ],
          },
        }).catch(() => sendTelegramMessage(chatId, reply.trim()));
      } else {
        await sendTelegramMessage(chatId, reply.trim());
      }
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
  } finally {
    stopTyping();
  }
}

function dispatchTelegramUpdate(upd: any, onMessage: IncomingMessageCallback): void {
  const queueKey = String(
    upd.message?.chat?.id ??
      upd.callback_query?.message?.chat?.id ??
      upd.callback_query?.from?.id ??
      "global"
  );
  // Process different chats concurrently; serialize per chat so history/tools never race
  enqueueForUser(queueKey, () =>
    processTelegramUpdate(upd, onMessage).catch((err) =>
      console.error("[Telegram] Unhandled update error:", err)
    )
  );
}

export function handleTelegramWebhookRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
  if (!config.telegramBotToken || !activeOnMessage) {
    res.writeHead(503);
    res.end("Telegram bot not ready");
    return;
  }

  const expectedSecret = getWebhookSecret();
  const headerSecret = String(req.headers["x-telegram-bot-api-secret-token"] ?? "");
  if (expectedSecret && headerSecret !== expectedSecret) {
    res.writeHead(401);
    res.end("Unauthorized");
    return;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let aborted = false;

  req.on("data", (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > 1_048_576) {
      aborted = true;
      res.writeHead(413);
      res.end("Payload too large");
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", () => {
    if (aborted) return;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');

    try {
      const upd = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (activeOnMessage) {
        dispatchTelegramUpdate(upd, activeOnMessage);
      }
    } catch (err) {
      console.error("[Telegram] Invalid webhook JSON:", err);
    }
  });
}

export function stopTelegramBot(): void {
  isTelegramStopping = true;
  activeOnMessage = null;
  pollAbortController?.abort();
  pollAbortController = null;
}

export function startTelegramBot(onMessage: IncomingMessageCallback): void {
  if (!config.telegramBotToken) {
    return;
  }

  isTelegramStopping = false;
  activeOnMessage = onMessage;

  void callTelegram("setMyCommands", {
    commands: [
      { command: "help", description: "Show all Kitty features & commands" },
      { command: "expenses", description: "Check recent expenses & summary" },
      { command: "reminders", description: "View pending reminders" },
      { command: "habits", description: "Check daily habits & streaks" },
      { command: "weather", description: "Get local weather forecast" },
      { command: "id", description: "Show your Telegram User ID" },
      { command: "reset", description: "Clear conversation memory" },
    ],
  }).catch((err) => {
    console.warn("[Telegram] setMyCommands warning:", err instanceof Error ? err.message : err);
  });

  const startPolling = (): void => {
    let offset = 0;
    let consecutiveErrors = 0;
    console.log("[Telegram] Bot polling started.");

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

        consecutiveErrors = 0;
        for (const upd of updates) {
          offset = upd.update_id + 1;
          dispatchTelegramUpdate(upd, onMessage);
        }
      } catch (err) {
        if (isTelegramStopping || (err instanceof Error && err.name === "AbortError")) {
          return;
        }
        consecutiveErrors += 1;
        const backoffMs = Math.min(30_000, 2_000 * Math.pow(2, Math.min(consecutiveErrors - 1, 4)));
        if (isTransientNetworkError(err)) {
          console.warn(
            `[Telegram] Transient polling network error (retry in ${backoffMs / 1000}s): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        } else {
          console.error("[Telegram] Polling error:", err);
        }
        await new Promise((r) => setTimeout(r, backoffMs));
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
  };

  const webhookUrl = resolveWebhookUrl();
  if (webhookUrl) {
    void callTelegram("setWebhook", {
      url: webhookUrl,
      secret_token: getWebhookSecret(),
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    })
      .then(() => {
        console.log(`[Telegram] Webhook active at ${webhookUrl}`);
      })
      .catch((err) => {
        console.warn(
          "[Telegram] setWebhook failed, falling back to polling:",
          err instanceof Error ? err.message : err
        );
        startPolling();
      });
    return;
  }

  void callTelegram("deleteWebhook", { drop_pending_updates: false })
    .catch(() => {})
    .finally(() => {
      if (!isTelegramStopping) startPolling();
    });
}
