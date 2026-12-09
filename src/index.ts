import { validateCoreConfig } from "./config.js";
import { initDatabase } from "./db/index.js";
import { startScheduler } from "./scheduler/jobs.js";
import { startTelegramBot } from "./telegram/bot.js";
import { startWhatsAppClient } from "./whatsapp/client.js";
import { handleIncomingMessage } from "./whatsapp/handler.js";

async function main(): Promise<void> {
  console.log("Starting WhatsApp AI Agent...");
  validateCoreConfig();
  initDatabase();

  await startWhatsAppClient(handleIncomingMessage);
  startTelegramBot(handleIncomingMessage);
  startScheduler();
}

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
