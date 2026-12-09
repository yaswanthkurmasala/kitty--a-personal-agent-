import http from "node:http";
import { config } from "../config.js";

export type IncomingCloudHandler = (
  userId: string,
  text: string,
  userName?: string
) => Promise<string>;

async function callCloudApi(payload: Record<string, unknown>): Promise<void> {
  const url = `https://graph.facebook.com/v21.0/${config.cloudPhoneNumberId}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.cloudApiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`[CloudAPI] Send error (${res.status}):`, errText);
  }
}

export async function sendCloudText(to: string, text: string): Promise<void> {
  await callCloudApi({
    messaging_product: "whatsapp",
    to,
    type: "text",
    text: { body: text },
  });
}

export async function sendCloudReminderButtons(
  to: string,
  bodyText: string,
  reminderId: number
): Promise<void> {
  await callCloudApi({
    messaging_product: "whatsapp",
    to,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: bodyText },
      action: {
        buttons: [
          {
            type: "reply",
            reply: { id: `reminder_done:${reminderId}`, title: "Done" },
          },
          {
            type: "reply",
            reply: { id: `reminder_1h:${reminderId}`, title: "Remind me in 1 hour" },
          },
          {
            type: "reply",
            reply: { id: `reminder_tmrw:${reminderId}`, title: "Remind me tomorrow" },
          },
        ],
      },
    },
  });
}

let cloudServer: http.Server | null = null;

export function stopCloudWebhookServer(): void {
  cloudServer?.close();
  cloudServer = null;
}

export function startCloudWebhookServer(onMessage: IncomingCloudHandler): void {
  const port = Number(process.env.PORT) || config.webhookPort;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://localhost:${port}`);

    if (req.method === "GET" && (reqUrl.pathname === "/health" || reqUrl.pathname === "/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", agent: "Kitty" }));
      return;
    }

    // Meta Webhook Verification
    if (req.method === "GET" && reqUrl.pathname === "/webhook") {
      const mode = reqUrl.searchParams.get("hub.mode");
      const token = reqUrl.searchParams.get("hub.verify_token");
      const challenge = reqUrl.searchParams.get("hub.challenge");

      if (mode === "subscribe" && token === config.cloudVerifyToken) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(challenge ?? "");
        return;
      }
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    // Incoming WhatsApp Cloud API Events
    if (req.method === "POST" && reqUrl.pathname === "/webhook") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", async () => {
        res.writeHead(200);
        res.end("EVENT_RECEIVED");

        try {
          const parsed = JSON.parse(body);
          const entry = parsed.entry?.[0];
          const value = entry?.changes?.[0]?.value;
          const msg = value?.messages?.[0];
          if (!msg) return;

          const from = String(msg.from ?? "");
          if (!from) return;

          if (!config.publicMode && from !== config.ownerPhone) {
            return;
          }

          const userName: string | undefined = value?.contacts?.[0]?.profile?.name;
          let text = "";

          if (msg.type === "text") {
            text = msg.text?.body ?? "";
          } else if (msg.type === "interactive") {
            const btnReply = msg.interactive?.button_reply;
            text = btnReply?.title || btnReply?.id || "";
          }

          if (!text.trim()) return;

          const reply = await onMessage(from, text.trim(), userName);
          if (reply.trim()) {
            await sendCloudText(from, reply.trim());
          }
        } catch (err) {
          console.error("[CloudAPI] Webhook processing error:", err);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  cloudServer = server;
  server.listen(port, "0.0.0.0", () => {
    console.log(`[CloudAPI] Webhook server listening on http://0.0.0.0:${port}/webhook`);
  });
}
