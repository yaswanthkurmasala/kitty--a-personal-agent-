import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { config } from "../config.js";
import { upsertPreference } from "../db/index.js";
import { getWeatherForCity } from "../services/weather.js";
import {
  sendCloudReminderButtons,
  sendCloudText,
  startCloudWebhookServer,
} from "./cloudApi.js";

let sock: WASocket | null = null;
let isWhatsAppReady = false;
let isWhatsAppStopping = false;
let pairingCodeRequested = false;
let pairingRateLimitedUntil = 0;
let reconnectAttempts = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
const sentMessageIds = new Set<string>();

function trackSentMessageId(id?: string | null): void {
  if (!id) return;
  sentMessageIds.add(id);
  if (sentMessageIds.size > 500) {
    const first = sentMessageIds.values().next().value;
    if (first) sentMessageIds.delete(first);
  }
}

export function stopWhatsAppClient(): void {
  isWhatsAppStopping = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    sock?.end(undefined);
  } catch {
    // ignore close errors during shutdown
  }
  sock = null;
  isWhatsAppReady = false;
}

export function isBotSentMessage(id?: string | null): boolean {
  if (!id) return false;
  return sentMessageIds.has(id);
}

export async function sendWhatsAppMessage(text: string, targetUserId?: string): Promise<void> {
  let target = targetUserId || `${config.ownerPhone}@s.whatsapp.net`;
  if (target === "owner") {
    target = `${config.ownerPhone}@s.whatsapp.net`;
  } else if (!target.includes("@")) {
    target = `${target.replace(/\D/g, "")}@s.whatsapp.net`;
  }

  if (config.whatsappProvider === "cloud") {
    const phone = target.split("@")[0].split(":")[0].replace(/\D/g, "");
    await sendCloudText(phone, text);
    return;
  }

  if (!sock || !isWhatsAppReady) {
    console.warn("[WhatsApp] Socket not ready; message skipped:", text.slice(0, 60));
    return;
  }

  try {
    const sent = await sock.sendMessage(target, { text });
    trackSentMessageId(sent?.key?.id);
  } catch (err) {
    console.warn("[WhatsApp] Failed to send message:", err instanceof Error ? err.message : err);
  }
}

export async function sendWhatsAppDocument(
  targetUserId: string,
  fileBuffer: Buffer,
  fileName: string,
  caption?: string,
  mimeType = "application/pdf"
): Promise<void> {
  let target = targetUserId || `${config.ownerPhone}@s.whatsapp.net`;
  if (target === "owner") {
    target = `${config.ownerPhone}@s.whatsapp.net`;
  } else if (!target.includes("@")) {
    target = `${target.replace(/\D/g, "")}@s.whatsapp.net`;
  }

  if (config.whatsappProvider === "cloud" || !sock || !isWhatsAppReady) {
    console.warn("[WhatsApp] Document sending skipped: socket not ready.");
    return;
  }

  const sent = await sock.sendMessage(target, {
    document: fileBuffer,
    mimetype: mimeType,
    fileName,
    caption,
  });
  trackSentMessageId(sent?.key?.id);
}

export async function sendReminderCard(
  userId: string,
  reminderId: number,
  title: string,
  scheduledAtIso: string
): Promise<void> {
  const timeStr = new Date(scheduledAtIso).toLocaleString("en-US", {
    timeZone: config.timezone,
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

  const body = [
    "Just a friendly reminder about something you wanted to come back to:",
    "",
    `*${title}*`,
    `Scheduled for ${timeStr}.`,
    "",
    "Ready to tick this off, or shall I remind you a little later?",
  ].join("\n");

  if (config.whatsappProvider === "cloud") {
    const phone = userId.split("@")[0].split(":")[0].replace(/\D/g, "");
    await sendCloudReminderButtons(phone, body, reminderId);
    return;
  }

  const baileysCard = [
    body,
    "",
    "Reply with:",
    "1. *Done*",
    "2. *Remind me in 1 hour*",
    "3. *Remind me tomorrow*",
  ].join("\n");

  await sendWhatsAppMessage(baileysCard, userId);
}

export type MediaAttachment = {
  data: Buffer;
  mimeType: string;
  kind: "audio" | "image" | "document";
};

export type IncomingMessageCallback = (
  userId: string,
  text: string,
  media?: MediaAttachment,
  userName?: string
) => Promise<string>;

export async function startWhatsAppClient(onMessage: IncomingMessageCallback): Promise<void> {
  if ((process.env.WHATSAPP_PROVIDER || "").toLowerCase() === "none") {
    console.log("[WhatsApp] Disabled (WHATSAPP_PROVIDER=none).");
    return;
  }

  isWhatsAppStopping = false;

  if (config.whatsappProvider === "cloud") {
    startCloudWebhookServer(async (userId, text, userName) => {
      return onMessage(userId, text, undefined, userName);
    });
    return;
  }

  const { state, saveCreds } = await useMultiFileAuthState(config.authInfoDir);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      if (config.usePairingCode && !state.creds.registered) {
        if (!pairingCodeRequested && Date.now() >= pairingRateLimitedUntil) {
          pairingCodeRequested = true;
          try {
            const code = await sock!.requestPairingCode(config.ownerPhone);
            const formatted = code.match(/.{1,4}/g)?.join("-") ?? code;
            console.log(`\n[WhatsApp] Pairing Code for +${config.ownerPhone}: ${formatted}`);
            console.log(
              "[WhatsApp] Open WhatsApp -> Linked Devices -> Link a Device -> Link with phone number instead\n"
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error("[WhatsApp] Failed to request pairing code:", err);
            pairingCodeRequested = false;
            // Back off 5 minutes on rate limit (429) so we don't spam pairing requests
            pairingRateLimitedUntil = Date.now() + (/429|rate/i.test(msg) ? 5 * 60_000 : 30_000);
          }
        }
      } else if (!config.usePairingCode) {
        console.log("\n[WhatsApp] Scan this QR code with WhatsApp (Linked Devices):\n");
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === "open") {
      isWhatsAppReady = true;
      reconnectAttempts = 0;
      pairingCodeRequested = false;
      console.log(
        `[WhatsApp] Connected and ready! (mode=${config.publicMode ? "PUBLIC" : "OWNER-ONLY"})`
      );
    }

    if (connection === "close") {
      isWhatsAppReady = false;
      sock = null;
      if (isWhatsAppStopping) return;

      const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })
        ?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.log(
        `[WhatsApp] Connection closed (status=${statusCode}). Reconnecting=${shouldReconnect}`
      );
      if (shouldReconnect) {
        const delayMs =
          statusCode === 429
            ? 5 * 60_000
            : Math.min(60_000, 3000 * Math.pow(2, reconnectAttempts));
        reconnectAttempts = Math.min(reconnectAttempts + 1, 6);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void startWhatsAppClient(onMessage).catch((err) =>
            console.error("[WhatsApp] Reconnect error:", err)
          );
        }, delayMs);
      } else {
        console.log("[WhatsApp] Logged out. Delete auth_info/ and restart to re-link.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      const remoteJid = msg.key.remoteJid;
      if (
        !remoteJid ||
        remoteJid === "status@broadcast" ||
        remoteJid.endsWith("@g.us") ||
        remoteJid.endsWith("@newsletter")
      ) {
        continue;
      }

      if (isBotSentMessage(msg.key.id)) {
        continue;
      }

      const keyAny = msg.key as { remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean };
      const ownLid = (sock?.user as { lid?: string } | undefined)?.lid?.split("@")[0].split(":")[0];
      const remoteId = remoteJid.split("@")[0].split(":")[0];
      const altId = keyAny.remoteJidAlt?.split("@")[0].split(":")[0];

      const isSelfChat = Boolean(ownLid && remoteId === ownLid);

      // In PUBLIC_MODE with a dedicated bot number, ignore our own outgoing messages unless it's self-chat
      if (config.publicMode && msg.key.fromMe && !isSelfChat) {
        continue;
      }

      if (!config.publicMode) {
        const isOwner =
          remoteId.replace(/\D/g, "") === config.ownerPhone ||
          (altId && altId.replace(/\D/g, "") === config.ownerPhone) ||
          isSelfChat;
        if (!isOwner) continue;
      }

      const text =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text ||
        msg.message?.imageMessage?.caption ||
        msg.message?.documentMessage?.caption ||
        "";

      const audioMsg = msg.message?.audioMessage;
      const imageMsg = msg.message?.imageMessage;
      const docMsg = msg.message?.documentMessage;
      const locMsg = msg.message?.locationMessage;
      const isSupportedDoc =
        docMsg && (docMsg.mimetype === "application/pdf" || docMsg.mimetype?.startsWith("text/"));

      if (!text.trim() && !audioMsg && !imageMsg && !isSupportedDoc && !locMsg) continue;

      const userId = keyAny.remoteJidAlt || remoteJid;
      const userName = msg.pushName ?? undefined;

      if (locMsg?.degreesLatitude != null && locMsg?.degreesLongitude != null) {
        const latitude = locMsg.degreesLatitude;
        const longitude = locMsg.degreesLongitude;
        await upsertPreference(userId, "weather_coords", `${latitude},${longitude}`);
        const w = await getWeatherForCity(undefined, { latitude, longitude });
        await sendWhatsAppMessage(
          w
            ? `Location saved! Here's your local weather:\n${w.summary}`
            : "Location saved! I'll use this for your weather updates.",
          remoteJid
        );
        continue;
      }

      try {
        await sock?.sendPresenceUpdate("composing", remoteJid);
        let media: MediaAttachment | undefined;
        if (audioMsg) {
          const buffer = await downloadMediaMessage(msg, "buffer", {});
          const mimeType = (audioMsg.mimetype || "audio/ogg").split(";")[0].trim();
          media = { data: buffer, mimeType, kind: "audio" };
        } else if (imageMsg) {
          const buffer = await downloadMediaMessage(msg, "buffer", {});
          const mimeType = (imageMsg.mimetype || "image/jpeg").split(";")[0].trim();
          media = { data: buffer, mimeType, kind: "image" };
        } else if (isSupportedDoc && docMsg) {
          const buffer = await downloadMediaMessage(msg, "buffer", {});
          const mimeType = (docMsg.mimetype || "application/pdf").split(";")[0].trim();
          media = { data: buffer, mimeType, kind: "document" };
        }
        const reply = await onMessage(userId, text.trim(), media, userName);
        await sock?.sendPresenceUpdate("paused", remoteJid);
        if (reply.trim()) {
          await sendWhatsAppMessage(reply.trim(), remoteJid);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error("[WhatsApp] Error handling message:", err);
        await sendWhatsAppMessage(
          `⚠️ Error: ${reason.slice(0, 220)}`,
          remoteJid
        ).catch(() => {});
      }
    }
  });
}
