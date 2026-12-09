import dns from "node:dns";
import http from "node:http";

dns.setDefaultResultOrder("ipv4first");
import { config, validateCoreConfig } from "./config.js";
import { initDatabase } from "./db/index.js";
import { startScheduler } from "./scheduler/jobs.js";
import { startTelegramBot, stopTelegramBot } from "./telegram/bot.js";
import { startWhatsAppClient } from "./whatsapp/client.js";
import { handleIncomingMessage } from "./whatsapp/handler.js";

function startHealthServer(): void {
  if (config.whatsappProvider === "cloud") return;
  const port = Number(process.env.PORT) || 7860;
  const server = http.createServer((req, res) => {
    if (req.url === "/health" || req.url === "/") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", agent: "Kitty" }));
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  server.listen(port, "0.0.0.0", () => {
    console.log(`[Health] HTTP server listening on port ${port}`);
  });
}

async function main(): Promise<void> {
  console.log("Starting WhatsApp AI Agent...");
  validateCoreConfig();
  await initDatabase();

  startHealthServer();
  await startWhatsAppClient(handleIncomingMessage);
  startTelegramBot(handleIncomingMessage);
  startScheduler();
}

process.on("SIGTERM", () => {
  console.log("[Process] SIGTERM received, shutting down Telegram polling cleanly...");
  stopTelegramBot();
  setTimeout(() => process.exit(0), 500);
});

process.on("SIGINT", () => {
  stopTelegramBot();
  process.exit(0);
});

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
