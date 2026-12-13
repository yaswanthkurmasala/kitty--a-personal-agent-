import dns from "node:dns";
import http from "node:http";

dns.setDefaultResultOrder("ipv4first");
import { config, validateCoreConfig } from "./config.js";
import { closeDatabase, initDatabase } from "./db/index.js";
import { startScheduler } from "./scheduler/jobs.js";
import { handleTelegramWebhookRequest, startTelegramBot, stopTelegramBot } from "./telegram/bot.js";
import { startWhatsAppClient, stopWhatsAppClient } from "./whatsapp/client.js";
import { stopCloudWebhookServer } from "./whatsapp/cloudApi.js";
import { handleIncomingMessage } from "./whatsapp/handler.js";

let healthServer: http.Server | null = null;

function startHealthServer(): void {
  if (config.whatsappProvider === "cloud") return;
  const port = Number(process.env.PORT) || 7860;
  const server = http.createServer((req, res) => {
    const pathname = (req.url || "/").split("?")[0];
    if (req.method === "POST" && pathname === "/telegram/webhook") {
      handleTelegramWebhookRequest(req, res);
      return;
    }
    if (pathname === "/health" || pathname === "/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", agent: "Kitty" }));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  healthServer = server;
  server.listen(port, "0.0.0.0", () => {
    console.log(`[Health] HTTP server listening on port ${port}`);
  });
}

async function main(): Promise<void> {
  console.log("Starting WhatsApp AI Agent...");
  validateCoreConfig();
  startHealthServer();
  await initDatabase();

  await startWhatsAppClient(handleIncomingMessage).catch((err) => {
    console.error("[WhatsApp] Startup failed (continuing with other channels):", err);
  });
  startTelegramBot(handleIncomingMessage);
  startScheduler();
}

async function shutdown(signal: string): Promise<void> {
  console.log(`[Process] ${signal} received, shutting down cleanly...`);
  stopTelegramBot();
  stopWhatsAppClient();
  stopCloudWebhookServer();
  healthServer?.close();
  await closeDatabase().catch((err) => console.error("[DB] Close error:", err));
  setTimeout(() => process.exit(0), 250);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  console.error("[Process] Unhandled promise rejection (kept alive):", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[Process] Uncaught exception (kept alive):", err);
});

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
