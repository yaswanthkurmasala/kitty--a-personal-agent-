import { Type, type FunctionDeclaration } from "@google/genai";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { convert as htmlToText } from "html-to-text";

const execFileAsync = promisify(execFile);

const lastListedFiles = new Map<string, Array<{ folder: string; name: string }>>();

function detectMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const map: Record<string, string> = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".json": "application/json",
    ".zip": "application/zip",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
  return map[ext] || "application/octet-stream";
}
import {
  addExpiryItem,
  addPriceWatch,
  addSplitExpense,
  cancelReminder,
  completeHabit,
  completeReminder,
  createRecurringBill,
  createReminder,
  deleteExpiryItem,
  deletePreference,
  deleteRecurringBill,
  deleteVaultNote,
  getLastSentReminder,
  listExpenses,
  listExpiryItems,
  listFoodLogs,
  listHabits,
  listNewsTopics,
  listPendingReminders,
  listPriceWatches,
  listRecurringBills,
  listSplitExpenses,
  listStudyTopics,
  logFood,
  markStudyTopicQuizzed,
  removePriceWatch,
  settleSplitExpense,
  subscribeNewsTopic,
  unsubscribeNewsTopic,
  upsertStudyTopic,
  recordExpense,
  saveVaultNote,
  searchVaultNotes,
  snoozeReminder,
  upsertHabit,
  upsertPreference,
} from "../db/index.js";
import { createCalendarEvent, listUpcomingCalendarEvents } from "../services/calendar.js";
import {
  archiveEmail,
  createGmailDraft,
  markEmailAsRead,
  searchEmails,
  sendEmail,
} from "../services/gmail.js";
import { listPreferences } from "../db/index.js";
import { getWeatherForCity } from "../services/weather.js";
import { fetchNewsHeadlines, fetchProductPrice, generateExpenseChartImage } from "../services/smartFeatures.js";
import {
  generateExpenseDashboardPdf,
  generatePdfBuffer,
  type PdfSection,
} from "../services/pdf.js";
import { extractTransactionsBatch, summarizeYouTubeVideo } from "./gemini.js";
import { sendTelegramDocument, sendTelegramPhoto } from "../telegram/bot.js";
import { sendWhatsAppDocument } from "../whatsapp/client.js";
import { config, isGoogleConfigured } from "../config.js";
import { isGoogleInvalidGrantError, markGoogleAuthPaused } from "../services/googleAuth.js";

const coreToolDeclarations: FunctionDeclaration[] = [
  {
    name: "set_reminder",
    description:
      "Schedule a WhatsApp reminder for the user at a specific ISO-8601 date-time. Ask the user to clarify if the date or time is missing or ambiguous.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: "Short description of what to remind the user about.",
        },
        remind_at_iso: {
          type: Type.STRING,
          description:
            "Exact ISO-8601 timestamp with timezone offset or Z (e.g., 2026-12-09T18:00:00+05:30).",
        },
      },
      required: ["title", "remind_at_iso"],
    },
  },
  {
    name: "list_reminders",
    description: "List all pending WhatsApp reminders for the user.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "complete_reminder",
    description:
      "Mark the most recently fired reminder (or a specific reminder ID) as done/complete.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: {
          type: Type.NUMBER,
          description: "Optional reminder ID. Omit to mark the latest fired reminder as done.",
        },
      },
    },
  },
  {
    name: "snooze_reminder",
    description:
      "Reschedule/snooze the most recently fired reminder (or a specific reminder ID) to a new time (e.g., in 1 hour or tomorrow).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: {
          type: Type.NUMBER,
          description: "Optional reminder ID. Omit to snooze the latest fired reminder.",
        },
        new_remind_at_iso: {
          type: Type.STRING,
          description: "New ISO-8601 timestamp for the reminder.",
        },
      },
      required: ["new_remind_at_iso"],
    },
  },
  {
    name: "cancel_reminder",
    description: "Cancel a pending reminder by its numeric ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: {
          type: Type.NUMBER,
          description: "The reminder ID to cancel.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "save_preference",
    description:
      "Save or update a persistent user preference or custom rule taught in chat (e.g., summary style, quiet hours, notification filters).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: {
          type: Type.STRING,
          description: "Short snake_case identifier for the preference (e.g., email_summary_length).",
        },
        instruction: {
          type: Type.STRING,
          description: "Clear natural-language rule to follow in future interactions.",
        },
      },
      required: ["key", "instruction"],
    },
  },
  {
    name: "remove_preference",
    description: "Delete a saved user preference by its key.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: {
          type: Type.STRING,
          description: "The preference key to remove.",
        },
      },
      required: ["key"],
    },
  },
  {
    name: "log_expense",
    description:
      "Record a spending transaction or bill payment (e.g., from a receipt photo, PDF, or chat message).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        tx_type: {
          type: Type.STRING,
          description: "'debit' for money spent/paid, 'credit' for money received/refunded. Defaults to 'debit'.",
        },
        amount: { type: Type.NUMBER, description: "Numeric amount." },
        currency: { type: Type.STRING, description: "Currency code (e.g., INR, USD). Defaults to INR." },
        merchant: { type: Type.STRING, description: "Merchant, vendor, or sender/receiver." },
        category: { type: Type.STRING, description: "Short category (e.g., food, travel, bills, shopping, transfer)." },
      },
      required: ["amount", "merchant"],
    },
  },
  {
    name: "get_expenses",
    description: "List recent logged expenses and compute the total spent over the past N days.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: { type: Type.NUMBER, description: "Number of past days to query (default 30)." },
      },
    },
  },
  {
    name: "fetch_webpage",
    description:
      "Fetch and extract readable text from a public article or webpage URL (do NOT use for YouTube links; use summarize_youtube instead).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: "The http/https URL to fetch." },
      },
      required: ["url"],
    },
  },
  {
    name: "summarize_youtube",
    description:
      "Summarize or answer questions about a YouTube video URL (youtube.com/watch, youtu.be, or youtube.com/shorts).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: "The YouTube video URL." },
        question: { type: Type.STRING, description: "Optional specific question or summary style." },
      },
      required: ["url"],
    },
  },
  {
    name: "save_note",
    description:
      "Save a personal note, Wi-Fi password, ID detail, or quick reference into the user's Personal Vault.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Short title/key (e.g., 'Home WiFi Password')." },
        content: { type: Type.STRING, description: "Note details to remember." },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "search_notes",
    description: "Search or list saved notes in the user's Personal Vault.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: "Optional search keyword. Omit to list recent notes." },
      },
    },
  },
  {
    name: "delete_note",
    description: "Delete a saved note from the Personal Vault by its title.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Exact title of the note to delete." },
      },
      required: ["title"],
    },
  },
  {
    name: "create_habit",
    description: "Create or update a daily habit check-in at a specific HH:MM local time (24-hour format).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: "Habit name (e.g., 'Drink water', 'Gym')." },
        reminder_time: { type: Type.STRING, description: "Daily check-in time in HH:MM 24-hour format (e.g., '07:30' or '21:00')." },
      },
      required: ["name", "reminder_time"],
    },
  },
  {
    name: "complete_habit",
    description: "Mark a daily habit as completed for today and increment its streak.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: "Habit name to mark done." },
      },
      required: ["name"],
    },
  },
  {
    name: "list_habits",
    description: "List all tracked daily habits and their current streaks.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "add_recurring_bill",
    description: "Save a monthly recurring bill or EMI (electricity, recharge, rent, EMI) to get reminded before its due date.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Bill or EMI name." },
        amount: { type: Type.NUMBER, description: "Bill amount." },
        currency: { type: Type.STRING, description: "Currency code (defaults to INR)." },
        day_of_month: { type: Type.NUMBER, description: "Due day of the month (1-31)." },
        remind_days_before: { type: Type.NUMBER, description: "How many days before due date to remind (default 2)." },
      },
      required: ["title", "amount", "day_of_month"],
    },
  },
  {
    name: "list_recurring_bills",
    description: "List all saved monthly recurring bills and EMIs.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "remove_recurring_bill",
    description: "Delete a recurring bill by its numeric ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.NUMBER, description: "Bill ID to remove." },
      },
      required: ["id"],
    },
  },
  {
    name: "get_weather",
    description: "Get today's current weather, high/low temperature, and rain probability for a city.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        city: { type: Type.STRING, description: "City name (defaults to configured WEATHER_CITY)." },
      },
    },
  },
  {
    name: "log_food",
    description:
      "Analyze and log a meal or food item (from text, voice note, or meal photo) with estimated calories and macros (protein, carbs, fat).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        meal_type: { type: Type.STRING, description: "breakfast, lunch, dinner, or snack." },
        items: { type: Type.STRING, description: "Foods identified (e.g., '2 boiled eggs, 2 idlis, filter coffee')." },
        calories_est: { type: Type.NUMBER, description: "Estimated total calories (kcal)." },
        protein_g: { type: Type.NUMBER, description: "Estimated protein in grams." },
        carbs_g: { type: Type.NUMBER, description: "Estimated carbs in grams." },
        fat_g: { type: Type.NUMBER, description: "Estimated fat in grams." },
      },
      required: ["items", "calories_est", "protein_g"],
    },
  },
  {
    name: "get_food_logs",
    description: "List logged meals and total calories, protein, carbs, and fat over the past N days.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: { type: Type.NUMBER, description: "Number of past days to retrieve (default 1 for today, or 7 for week)." },
      },
    },
  },
  {
    name: "create_and_send_pdf",
    description:
      "Generate a cleanly formatted PDF report and send it directly to the user's chat. ONLY call this when the user explicitly asks for a PDF, file, or document.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Main PDF report title." },
        subtitle: { type: Type.STRING, description: "Optional subtitle (e.g., date range)." },
        filename: { type: Type.STRING, description: "Output filename ending in .pdf (e.g., 'expenses-report.pdf')." },
        sections: {
          type: Type.ARRAY,
          description: "Ordered sections in the PDF.",
          items: {
            type: Type.OBJECT,
            properties: {
              heading: { type: Type.STRING },
              lines: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["heading", "lines"],
          },
        },
      },
      required: ["title", "sections"],
    },
  },
  {
    name: "add_split_expense",
    description:
      "Record a shared/split expense with a friend (either they owe the user or the user owes them).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        person_name: { type: Type.STRING, description: "Friend's name (e.g., Ravi)." },
        amount: { type: Type.NUMBER, description: "Share amount owed (positive number)." },
        direction: {
          type: Type.STRING,
          description: "'owes_me' if the friend owes the user, or 'i_owe' if the user owes the friend.",
        },
        description: { type: Type.STRING, description: "Reason (e.g., Dinner split, Movie tickets)." },
        currency: { type: Type.STRING, description: "Currency code (default: INR)." },
      },
      required: ["person_name", "amount", "direction"],
    },
  },
  {
    name: "list_split_balances",
    description: "List all unsettled split expenses and net balances per person.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "settle_split_expense",
    description: "Mark all unsettled split expenses with a friend as settled/paid.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        person_name: { type: Type.STRING, description: "Friend's name to settle up with." },
      },
      required: ["person_name"],
    },
  },
  {
    name: "add_expiry_item",
    description:
      "Save a document, insurance, passport, license, or product warranty expiry date to receive advance alerts.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Document or item name (e.g., Car Insurance, MacBook Warranty)." },
        expiry_date: { type: Type.STRING, description: "Expiry date in YYYY-MM-DD format." },
        category: { type: Type.STRING, description: "Category: document, warranty, insurance, or subscription." },
        remind_days_before: { type: Type.NUMBER, description: "Days before expiry to alert (default: 30)." },
      },
      required: ["title", "expiry_date"],
    },
  },
  {
    name: "list_expiry_items",
    description: "List all tracked document, warranty, and insurance expiry dates.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "delete_expiry_item",
    description: "Delete a tracked expiry item by ID or title.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title_or_id: { type: Type.STRING, description: "Item ID or title." },
      },
      required: ["title_or_id"],
    },
  },
  {
    name: "add_price_watch",
    description:
      "Track a product URL and alert the user when its price drops to or below the target price.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: "Product name." },
        url: { type: Type.STRING, description: "Product page URL (http/https)." },
        target_price: { type: Type.NUMBER, description: "Target price to trigger alert." },
        currency: { type: Type.STRING, description: "Currency code (default: INR)." },
      },
      required: ["title", "url", "target_price"],
    },
  },
  {
    name: "list_price_watches",
    description: "List all active product price watches and their latest checked price.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "remove_price_watch",
    description: "Stop tracking a product price watch by ID or title.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        title_or_id: { type: Type.STRING, description: "Watch ID or product title." },
      },
      required: ["title_or_id"],
    },
  },
  {
    name: "subscribe_news_topic",
    description: "Subscribe to a topic for daily morning news/job digest updates (e.g., AI jobs, tech news, cricket).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Topic keyword or phrase." },
      },
      required: ["topic"],
    },
  },
  {
    name: "list_news_topics",
    description: "List subscribed daily news/job digest topics.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "unsubscribe_news_topic",
    description: "Unsubscribe from a news/job digest topic.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Topic to remove." },
      },
      required: ["topic"],
    },
  },
  {
    name: "get_news_digest",
    description: "Fetch top 5 latest news or job headlines for a topic (or all subscribed topics).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Optional specific topic; if omitted, uses subscribed topics." },
      },
    },
  },
  {
    name: "save_study_topic",
    description: "Save a study topic, interview subject, or PDF notes for quiz practice.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Topic name (e.g., System Design, React Hooks)." },
        notes: { type: Type.STRING, description: "Key points, syllabus, or summary notes to quiz from." },
      },
      required: ["topic", "notes"],
    },
  },
  {
    name: "list_study_topics",
    description: "List saved study/interview topics and how many quiz questions have been practiced.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "start_study_quiz",
    description: "Load a saved study topic's notes and increment practice count so you can ask a quiz/interview question.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: "Topic name to practice (or omit to pick the latest)." },
      },
    },
  },
  {
    name: "set_monthly_budget",
    description: "Set a monthly spending budget limit to receive automatic 80% and 100% alerts.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        amount: { type: Type.NUMBER, description: "Monthly budget limit (positive number)." },
      },
      required: ["amount"],
    },
  },
  {
    name: "get_budget_status",
    description: "Check current month's spending against the saved monthly budget limit.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "send_expense_chart",
    description: "Generate a visual category spending bar chart PNG image and send it to Telegram.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: { type: Type.NUMBER, description: "Number of past days to chart (default: 30)." },
      },
    },
  },
];

const ownerGoogleToolDeclarations: FunctionDeclaration[] = [
  {
    name: "list_calendar_events",
    description: "List upcoming Google Calendar events within a time window.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        time_min_iso: {
          type: Type.STRING,
          description: "Start of window in ISO-8601 format.",
        },
        time_max_iso: {
          type: Type.STRING,
          description: "End of window in ISO-8601 format.",
        },
      },
      required: ["time_min_iso", "time_max_iso"],
    },
  },
  {
    name: "create_calendar_event",
    description:
      "Create an event on the user's Google Calendar. If details (start time or title) are unclear, ask the user first.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING, description: "Event title." },
        start_iso: { type: Type.STRING, description: "Start date-time in ISO-8601 format." },
        end_iso: {
          type: Type.STRING,
          description: "Optional end date-time in ISO-8601 format (defaults to 1 hour after start).",
        },
        location: { type: Type.STRING, description: "Optional physical address or meeting link." },
        description: { type: Type.STRING, description: "Optional notes or context." },
      },
      required: ["summary", "start_iso"],
    },
  },
  {
    name: "search_emails",
    description:
      "Search the user's Gmail inbox using short Gmail query syntax. IMPORTANT: Spaces act as AND in Gmail, so keep queries short (1-2 keywords) or join synonyms with OR (e.g., 'applied OR application OR interview', 'from:alex', 'is:unread').",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: "Short Gmail search query (use OR between synonyms)." },
        max_results: { type: Type.NUMBER, description: "Max emails to return (default 10)." },
      },
      required: ["query"],
    },
  },
  {
    name: "draft_email_reply",
    description:
      "Create a draft reply in Gmail. Always confirm the recipient and message content with the user before drafting if anything is ambiguous.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING, description: "Recipient email address." },
        subject: { type: Type.STRING, description: "Email subject line." },
        body: { type: Type.STRING, description: "Plain-text email body." },
        thread_id: { type: Type.STRING, description: "Optional Gmail threadId to attach the draft to." },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "send_email",
    description:
      "Send an email directly via Gmail. ALWAYS ask the user for explicit confirmation of recipient and content before calling this.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING, description: "Recipient email address." },
        subject: { type: Type.STRING, description: "Email subject line." },
        body: { type: Type.STRING, description: "Plain-text email body." },
        thread_id: { type: Type.STRING, description: "Optional Gmail threadId for replies." },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "mark_email_read",
    description: "Mark a Gmail message as read by its Gmail message ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        gmail_id: { type: Type.STRING, description: "Gmail message ID." },
      },
      required: ["gmail_id"],
    },
  },
  {
    name: "archive_email",
    description: "Archive a Gmail message (removes INBOX and UNREAD labels) by its Gmail message ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        gmail_id: { type: Type.STRING, description: "Gmail message ID." },
      },
      required: ["gmail_id"],
    },
  },
  {
    name: "scan_transaction_emails",
    description:
      "Scan historical Gmail bank, UPI, PhonePe, GPay, and invoice emails over the past N days (e.g., 7, 30, 180, 365), log all debit & credit transactions into SQLite without duplicates, and return the summary.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: {
          type: Type.NUMBER,
          description: "Number of past days to scan (e.g., 7, 30, 180 for 6 months, 365 for 1 year).",
        },
      },
      required: ["days"],
    },
  },
  {
    name: "generate_expense_dashboard_pdf",
    description:
      "Generate a visual Financial Dashboard PDF with KPI cards, Debit vs Credit comparison bar, Category & Merchant bar charts, and transaction table, and send it directly to the user.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: {
          type: Type.NUMBER,
          description: "Number of past days to include in the dashboard (e.g., 7, 30, 180, 365).",
        },
        period_label: {
          type: Type.STRING,
          description: "Human-readable label (e.g., 'Last 30 Days', 'Last 6 Months', 'Last 1 Year').",
        },
      },
      required: ["days"],
    },
  },
  {
    name: "get_pc_status",
    description:
      "Check the owner's Windows PC battery percentage, charging status, RAM usage, CPU, and uptime.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "list_pc_files",
    description:
      "List files in the owner's Downloads, Desktop, Documents, or Pictures folder with pagination (10 per page). Supports page numbers for Forward/Next and Backward/Previous navigation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        folder: {
          type: Type.STRING,
          description: "Folder name: Downloads, Desktop, Documents, or Pictures (default: Downloads).",
        },
        query: {
          type: Type.STRING,
          description: "Optional filename search filter.",
        },
        page: {
          type: Type.NUMBER,
          description: "1-based page number (default: 1).",
        },
      },
    },
  },
  {
    name: "send_pc_file",
    description:
      "Send a file from the owner's Downloads, Desktop, Documents, or Pictures folder directly to their chat (max 20 MB). Supports either a 1-based option index from list_pc_files or a filename.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        index: {
          type: Type.NUMBER,
          description: "1-based option number from the most recent list_pc_files output (e.g., 1, 2, 3).",
        },
        folder: {
          type: Type.STRING,
          description: "Folder name: Downloads, Desktop, Documents, or Pictures (default: Downloads).",
        },
        filename: {
          type: Type.STRING,
          description: "Exact filename (or partial match) inside that folder.",
        },
      },
    },
  },
];

export function isOwnerUser(userId: string): boolean {
  if (config.telegramOwnerId && userId === `tg:${config.telegramOwnerId}`) {
    return true;
  }
  const digits = userId.split("@")[0].split(":")[0].replace(/\D/g, "");
  return Boolean(config.ownerPhone) && digits === config.ownerPhone;
}

export function getToolsForUser(userId: string): FunctionDeclaration[] {
  if (isOwnerUser(userId) || !config.publicMode) {
    return [...coreToolDeclarations, ...ownerGoogleToolDeclarations];
  }
  return coreToolDeclarations;
}

export async function computeMonthlyBudgetStatus(userId: string): Promise<{
  budget: number;
  spent: number;
  remaining: number;
  percentUsed: number;
  alertLevel: "none" | "warning_80" | "exceeded_100";
} | null> {
  const prefs = await listPreferences(userId);
  const budgetPref = prefs.find((p) => p.key === "monthly_budget");
  if (!budgetPref) return null;
  const budget = Number(budgetPref.instruction);
  if (!Number.isFinite(budget) || budget <= 0) return null;

  const currentMonth = new Date().toISOString().slice(0, 7);
  const recent = await listExpenses(userId, 32);
  let spent = 0;
  for (const e of recent) {
    if (e.tx_type === "debit" && e.occurred_at.startsWith(currentMonth)) {
      spent += e.amount;
    }
  }
  spent = Math.round(spent * 100) / 100;
  const percentUsed = Math.round((spent / budget) * 100);
  const alertLevel =
    percentUsed >= 100 ? "exceeded_100" : percentUsed >= 80 ? "warning_80" : "none";
  return {
    budget,
    spent,
    remaining: Math.round((budget - spent) * 100) / 100,
    percentUsed,
    alertLevel,
  };
}

export async function executeTool(
  userId: string,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  try {
  switch (name) {
    case "set_reminder": {
      const title = String(args.title ?? "").trim();
      const parsedDate = new Date(String(args.remind_at_iso ?? ""));
      if (!title || Number.isNaN(parsedDate.getTime())) {
        return { success: false, error: "Invalid reminder title or date/time." };
      }
      const remindAtIso = parsedDate.toISOString();
      const reminder = await createReminder(userId, title, remindAtIso, "chat");
      return { success: true, reminder };
    }

    case "list_reminders": {
      return { reminders: await listPendingReminders(userId) };
    }

    case "complete_reminder": {
      const targetId = args.id ? Number(args.id) : (await getLastSentReminder(userId))?.id;
      if (!targetId) return { success: false, error: "No active reminder found to complete." };
      const ok = await completeReminder(targetId, userId);
      return { success: ok, id: targetId };
    }

    case "snooze_reminder": {
      const targetId = args.id ? Number(args.id) : (await getLastSentReminder(userId))?.id;
      if (!targetId) return { success: false, error: "No recent reminder found to snooze." };
      const parsedDate = new Date(String(args.new_remind_at_iso ?? ""));
      if (Number.isNaN(parsedDate.getTime())) {
        return { success: false, error: "Invalid snooze date/time." };
      }
      const newIso = parsedDate.toISOString();
      const updated = await snoozeReminder(targetId, userId, newIso);
      return updated ? { success: true, reminder: updated } : { success: false };
    }

    case "cancel_reminder": {
      const ok = await cancelReminder(Number(args.id), userId);
      return { success: ok };
    }

    case "save_preference": {
      const pref = await upsertPreference(userId, String(args.key), String(args.instruction));
      return { success: true, preference: pref };
    }

    case "remove_preference": {
      const ok = await deletePreference(userId, String(args.key));
      return { success: ok };
    }

    case "log_expense": {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { success: false, error: "Amount must be a positive number." };
      }
      const expense = await recordExpense({
        userId,
        txType: args.tx_type === "credit" ? "credit" : "debit",
        amount,
        currency: args.currency ? String(args.currency) : "INR",
        merchant: String(args.merchant),
        category: args.category ? String(args.category) : "general",
        source: "chat",
      });
      const budgetStatus =
        expense.tx_type === "debit" ? await computeMonthlyBudgetStatus(userId) : null;
      return { success: true, expense, budgetStatus };
    }

    case "get_expenses": {
      const days = args.days ? Number(args.days) : 30;
      const items = await listExpenses(userId, days);
      const summaryByCurrency: Record<string, { debit: number; credit: number; net: number }> = {};
      for (const item of items) {
        const cur = summaryByCurrency[item.currency] ?? { debit: 0, credit: 0, net: 0 };
        if (item.tx_type === "credit") {
          cur.credit += item.amount;
          cur.net += item.amount;
        } else {
          cur.debit += item.amount;
          cur.net -= item.amount;
        }
        summaryByCurrency[item.currency] = cur;
      }
      return { days, count: items.length, summaryByCurrency, transactions: items.slice(0, 25) };
    }

    case "fetch_webpage": {
      const rawUrl = String(args.url ?? "");
      if (!/^https?:\/\//i.test(rawUrl)) {
        return { error: "Only http:// and https:// URLs are supported." };
      }
      const res = await fetch(rawUrl, {
        headers: { "User-Agent": "WhatsApp-AI-Agent/1.0" },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return { error: `HTTP ${res.status} fetching URL` };
      const html = await res.text();
      const text = htmlToText(html, {
        wordwrap: false,
        selectors: [
          { selector: "img", format: "skip" },
          { selector: "script", format: "skip" },
          { selector: "style", format: "skip" },
        ],
      })
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 6000);
      return { url: rawUrl, content: text };
    }

    case "summarize_youtube": {
      const url = String(args.url ?? "").trim();
      if (!/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(url)) {
        return { error: "Please provide a valid YouTube URL." };
      }
      const summary = await summarizeYouTubeVideo(
        url,
        args.question ? String(args.question) : undefined
      );
      return { url, summary };
    }

    case "save_note": {
      const note = await saveVaultNote(userId, String(args.title), String(args.content));
      return { success: true, note };
    }

    case "search_notes": {
      const notes = await searchVaultNotes(userId, args.query ? String(args.query) : undefined);
      return { notes };
    }

    case "delete_note": {
      const ok = await deleteVaultNote(userId, String(args.title));
      return { success: ok };
    }

    case "create_habit": {
      const habit = await upsertHabit(userId, String(args.name), String(args.reminder_time));
      return { success: true, habit };
    }

    case "complete_habit": {
      const today = new Date().toLocaleDateString("en-CA", { timeZone: config.timezone });
      const habit = await completeHabit(userId, String(args.name), today);
      return habit ? { success: true, habit } : { success: false, error: "Habit not found." };
    }

    case "list_habits": {
      return { habits: await listHabits(userId) };
    }

    case "add_recurring_bill": {
      const bill = await createRecurringBill({
        userId,
        title: String(args.title),
        amount: Number(args.amount),
        currency: args.currency ? String(args.currency) : "INR",
        dayOfMonth: Number(args.day_of_month),
        remindDaysBefore: args.remind_days_before != null ? Number(args.remind_days_before) : 2,
      });
      return { success: true, bill };
    }

    case "list_recurring_bills": {
      return { bills: await listRecurringBills(userId) };
    }

    case "remove_recurring_bill": {
      const ok = await deleteRecurringBill(userId, Number(args.id));
      return { success: ok };
    }

    case "get_weather": {
      if (args.city) {
        const weather = await getWeatherForCity(String(args.city));
        return weather ?? { error: "Could not fetch weather right now." };
      }
      const locPref = (await listPreferences(userId)).find((p) => p.key === "weather_coords");
      if (locPref) {
        const [latStr, lonStr] = locPref.instruction.split(",");
        const latitude = Number(latStr);
        const longitude = Number(lonStr);
        if (!Number.isNaN(latitude) && !Number.isNaN(longitude)) {
          const weather = await getWeatherForCity(undefined, { latitude, longitude });
          return weather ?? { error: "Could not fetch weather right now." };
        }
      }
      const weather = await getWeatherForCity();
      return weather ?? { error: "Could not fetch weather right now." };
    }

    case "log_food": {
      const entry = await logFood({
        userId,
        mealType: args.meal_type ? String(args.meal_type) : "snack",
        items: String(args.items),
        caloriesEst: args.calories_est != null ? Number(args.calories_est) : undefined,
        proteinG: args.protein_g != null ? Number(args.protein_g) : undefined,
        carbsG: args.carbs_g != null ? Number(args.carbs_g) : undefined,
        fatG: args.fat_g != null ? Number(args.fat_g) : undefined,
      });
      return { success: true, entry };
    }

    case "get_food_logs": {
      const days = args.days ? Number(args.days) : 1;
      const logs = await listFoodLogs(userId, days);
      const totals = logs.reduce(
        (acc, item) => ({
          calories: acc.calories + (item.calories_est ?? 0),
          protein_g: Math.round((acc.protein_g + (item.protein_g ?? 0)) * 10) / 10,
          carbs_g: Math.round((acc.carbs_g + (item.carbs_g ?? 0)) * 10) / 10,
          fat_g: Math.round((acc.fat_g + (item.fat_g ?? 0)) * 10) / 10,
        }),
        { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
      );
      return { days, count: logs.length, totals, logs };
    }

    case "create_and_send_pdf": {
      const title = String(args.title ?? "Kitty Report");
      const subtitle = args.subtitle
        ? String(args.subtitle)
        : `Generated on ${new Date().toLocaleString("en-US", { timeZone: config.timezone })}`;
      const rawName = String(args.filename || "kitty-report.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
      const filename = rawName.endsWith(".pdf") ? rawName : `${rawName}.pdf`;
      const sections = Array.isArray(args.sections) ? (args.sections as PdfSection[]) : [];

      const pdfBuffer = await generatePdfBuffer({ title, subtitle, sections });
      if (userId.startsWith("tg:")) {
        await sendTelegramDocument(userId.slice(3), pdfBuffer, filename, title);
      } else {
        await sendWhatsAppDocument(userId, pdfBuffer, filename, title);
      }
      return { success: true, filename, bytes: pdfBuffer.length };
    }

    case "scan_transaction_emails": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const days = Math.min(365, Math.max(1, Number(args.days) || 30));
      const query = `newer_than:${days}d (debited OR credited OR transaction OR UPI OR PhonePe OR Paytm OR GPay OR payment OR invoice OR bank)`;
      const emails = await searchEmails(query, 40);

      let newlyLogged = 0;
      for (let i = 0; i < emails.length; i += 20) {
        const batch = emails.slice(i, i + 20);
        const extracted = await extractTransactionsBatch(batch);
        for (const tx of extracted) {
          if (!tx.is_transaction || !tx.amount || !tx.merchant) continue;
          await recordExpense({
            userId,
            gmailId: tx.gmail_id,
            txType: tx.tx_type === "credit" ? "credit" : "debit",
            amount: Number(tx.amount),
            currency: tx.currency || "INR",
            merchant: tx.merchant,
            category: tx.category || "general",
            source: "email_scan",
            occurredAt: tx.occurred_at,
          });
          newlyLogged++;
        }
      }

      const items = await listExpenses(userId, days);
      const summaryByCurrency: Record<string, { debit: number; credit: number; net: number }> = {};
      for (const item of items) {
        const cur = summaryByCurrency[item.currency] ?? { debit: 0, credit: 0, net: 0 };
        if (item.tx_type === "credit") {
          cur.credit += item.amount;
          cur.net += item.amount;
        } else {
          cur.debit += item.amount;
          cur.net -= item.amount;
        }
        summaryByCurrency[item.currency] = cur;
      }

      return {
        days,
        emailsScanned: emails.length,
        extractedTransactions: newlyLogged,
        totalLoggedInPeriod: items.length,
        summaryByCurrency,
      };
    }

    case "generate_expense_dashboard_pdf": {
      const days = Math.min(365, Math.max(1, Number(args.days) || 30));
      const periodLabel = args.period_label
        ? String(args.period_label)
        : `Last ${days} Day(s)`;
      const transactions = await listExpenses(userId, days);
      const pdfBuffer = await generateExpenseDashboardPdf({
        periodLabel,
        transactions,
      });
      const filename = `kitty-expenses-${days}d.pdf`;
      if (userId.startsWith("tg:")) {
        await sendTelegramDocument(
          userId.slice(3),
          pdfBuffer,
          filename,
          `Financial Dashboard (${periodLabel})`
        );
      } else {
        await sendWhatsAppDocument(
          userId,
          pdfBuffer,
          filename,
          `Financial Dashboard (${periodLabel})`
        );
      }
      return {
        success: true,
        filename,
        transactionsIncluded: transactions.length,
        bytes: pdfBuffer.length,
      };
    }

    case "get_pc_status": {
      if (!isOwnerUser(userId)) {
        return { error: "PC Helper is restricted to the owner." };
      }
      const totalMemGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
      const freeMemGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
      const uptimeHrs = Number((os.uptime() / 3600).toFixed(1));
      let battery: unknown = null;
      if (process.platform === "win32") {
        try {
          const { stdout } = await execFileAsync("powershell.exe", [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining, BatteryStatus | ConvertTo-Json",
          ]);
          if (stdout.trim()) {
            const parsed = JSON.parse(stdout.trim());
            const b = Array.isArray(parsed) ? parsed[0] : parsed;
            battery = {
              percent: b?.EstimatedChargeRemaining ?? null,
              charging: b?.BatteryStatus === 2,
            };
          }
        } catch {
          battery = null;
        }
      }
      return {
        hostname: os.hostname(),
        platform: os.platform(),
        battery,
        memory: { freeGb: freeMemGb, totalGb: totalMemGb },
        uptimeHours: uptimeHrs,
      };
    }

    case "list_pc_files": {
      if (!isOwnerUser(userId)) {
        return { error: "PC Helper is restricted to the owner." };
      }
      const allowed = ["Downloads", "Desktop", "Documents", "Pictures"];
      const folderName =
        allowed.find((f) => f.toLowerCase() === String(args.folder || "Downloads").toLowerCase()) ||
        "Downloads";
      const dir = path.join(os.homedir(), folderName);
      if (!fs.existsSync(dir)) return { error: `Folder not found: ${folderName}` };

      const q = String(args.query || "").toLowerCase().trim();
      const pageSize = 10;
      const allEntries = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && (!q || e.name.toLowerCase().includes(q)))
        .map((e) => {
          const st = fs.statSync(path.join(dir, e.name));
          return {
            name: e.name,
            sizeKB: Math.round(st.size / 1024),
            modified: st.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.modified.localeCompare(a.modified));

      const totalFiles = allEntries.length;
      const totalPages = Math.max(1, Math.ceil(totalFiles / pageSize));
      const page = Math.min(totalPages, Math.max(1, Number(args.page) || 1));
      const startIdx = (page - 1) * pageSize;
      const entries = allEntries
        .slice(startIdx, startIdx + pageSize)
        .map((item, idx) => ({ option: idx + 1, ...item }));

      lastListedFiles.set(
        userId,
        entries.map((e) => ({ folder: folderName, name: e.name }))
      );

      return {
        folder: folderName,
        page,
        totalPages,
        totalFiles,
        hasPrev: page > 1,
        hasNext: page < totalPages,
        files: entries,
      };
    }

    case "send_pc_file": {
      if (!isOwnerUser(userId)) {
        return { error: "PC Helper is restricted to the owner." };
      }
      const allowed = ["Downloads", "Desktop", "Documents", "Pictures"];
      let folderName =
        allowed.find((f) => f.toLowerCase() === String(args.folder || "Downloads").toLowerCase()) ||
        "Downloads";
      let targetQuery = String(args.filename || "").toLowerCase().trim();

      if (args.index != null) {
        const cached = lastListedFiles.get(userId);
        const idx = Number(args.index) - 1;
        if (!cached || idx < 0 || idx >= cached.length) {
          return { error: `Option ${args.index} not found. Run list_pc_files first.` };
        }
        folderName = cached[idx].folder;
        targetQuery = cached[idx].name.toLowerCase();
      }

      if (!targetQuery) {
        return { error: "Please provide either an option number or a filename." };
      }

      const dir = path.join(os.homedir(), folderName);
      if (!fs.existsSync(dir)) return { error: `Folder not found: ${folderName}` };

      const files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile());
      const match =
        files.find((f) => f.name.toLowerCase() === targetQuery) ||
        files.find((f) => f.name.toLowerCase().includes(targetQuery));

      if (!match) {
        return { error: `No file matching "${targetQuery}" found in ${folderName}.` };
      }

      const fullPath = path.join(dir, match.name);
      const stat = fs.statSync(fullPath);
      if (stat.size > 20 * 1024 * 1024) {
        return { error: `File "${match.name}" is larger than 20 MB.` };
      }

      const buf = fs.readFileSync(fullPath);
      const mimeType = detectMimeType(match.name);
      if (userId.startsWith("tg:")) {
        await sendTelegramDocument(
          userId.slice(3),
          buf,
          match.name,
          `${folderName}/${match.name}`,
          mimeType
        );
      } else {
        await sendWhatsAppDocument(userId, buf, match.name, `${folderName}/${match.name}`, mimeType);
      }
      return { success: true, sent: `${folderName}/${match.name}`, mimeType, bytes: stat.size };
    }

    case "list_calendar_events": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Calendar access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Google Calendar is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const events = await listUpcomingCalendarEvents(
        String(args.time_min_iso),
        String(args.time_max_iso)
      );
      return { events };
    }

    case "create_calendar_event": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Calendar access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Google Calendar is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const event = await createCalendarEvent({
        summary: String(args.summary),
        startIso: String(args.start_iso),
        endIso: args.end_iso ? String(args.end_iso) : undefined,
        location: args.location ? String(args.location) : undefined,
        description: args.description ? String(args.description) : undefined,
      });
      return { success: true, event };
    }

    case "search_emails": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const rawQuery = String(args.query ?? "").trim();
      const maxRes = args.max_results ? Number(args.max_results) : 10;
      let emails = await searchEmails(rawQuery, maxRes);

      // If a multi-word query without OR/operators returned nothing, retry with OR so broad searches succeed
      if (
        emails.length === 0 &&
        !/\bOR\b|[:"]/i.test(rawQuery) &&
        rawQuery.split(/\s+/).length >= 2
      ) {
        const orQuery = rawQuery.split(/\s+/).slice(0, 5).join(" OR ");
        emails = await searchEmails(orQuery, maxRes);
      }
      return { emails };
    }

    case "draft_email_reply": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const draftId = await createGmailDraft({
        to: String(args.to),
        subject: String(args.subject),
        body: String(args.body),
        threadId: args.thread_id ? String(args.thread_id) : undefined,
      });
      return { success: true, draftId };
    }

    case "send_email": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      const messageId = await sendEmail({
        to: String(args.to),
        subject: String(args.subject),
        body: String(args.body),
        threadId: args.thread_id ? String(args.thread_id) : undefined,
      });
      return { success: true, messageId };
    }

    case "mark_email_read": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      await markEmailAsRead(String(args.gmail_id));
      return { success: true };
    }

    case "archive_email": {
      if (!isOwnerUser(userId) && config.publicMode) {
        return { error: "Gmail access is only enabled for the workspace owner." };
      }
      if (!isGoogleConfigured()) {
        return { error: "Gmail is not configured yet. See docs/SETUP_GUIDE.md." };
      }
      await archiveEmail(String(args.gmail_id));
      return { success: true };
    }

    case "add_split_expense": {
      const personName = String(args.person_name ?? "").trim();
      const amount = Number(args.amount);
      const direction = String(args.direction) === "i_owe" ? "i_owe" : "owes_me";
      if (!personName || !Number.isFinite(amount) || amount <= 0) {
        return { error: "Please provide a valid friend name and positive amount." };
      }
      const entry = await addSplitExpense({
        userId,
        personName,
        amount,
        direction,
        description: args.description ? String(args.description) : undefined,
        currency: args.currency ? String(args.currency) : "INR",
      });
      return { success: true, entry };
    }

    case "list_split_balances": {
      const entries = await listSplitExpenses(userId, false);
      const netByPerson: Record<string, { owes_me: number; i_owe: number; net: number; currency: string }> = {};
      for (const e of entries) {
        const key = e.person_name;
        if (!netByPerson[key]) {
          netByPerson[key] = { owes_me: 0, i_owe: 0, net: 0, currency: e.currency };
        }
        if (e.direction === "owes_me") {
          netByPerson[key].owes_me += e.amount;
          netByPerson[key].net += e.amount;
        } else {
          netByPerson[key].i_owe += e.amount;
          netByPerson[key].net -= e.amount;
        }
      }
      return { balances: netByPerson, entries };
    }

    case "settle_split_expense": {
      const person = String(args.person_name ?? "").trim();
      if (!person) return { error: "Please specify the person's name to settle." };
      const settledCount = await settleSplitExpense(userId, person);
      return { success: settledCount > 0, settledCount, person };
    }

    case "add_expiry_item": {
      const title = String(args.title ?? "").trim();
      const expiryDate = String(args.expiry_date ?? "").trim();
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        return { error: "Please provide a title and expiry_date in YYYY-MM-DD format." };
      }
      const item = await addExpiryItem({
        userId,
        title,
        expiryDate,
        category: args.category ? String(args.category) : "document",
        remindDaysBefore:
          args.remind_days_before !== undefined ? Number(args.remind_days_before) : 30,
      });
      return { success: true, item };
    }

    case "list_expiry_items":
      return { items: await listExpiryItems(userId) };

    case "delete_expiry_item": {
      const deleted = await deleteExpiryItem(userId, String(args.title_or_id ?? ""));
      return { success: deleted > 0, deleted };
    }

    case "add_price_watch": {
      const title = String(args.title ?? "").trim();
      const url = String(args.url ?? "").trim();
      const targetPrice = Number(args.target_price);
      if (!title || !/^https?:\/\//i.test(url) || !Number.isFinite(targetPrice) || targetPrice <= 0) {
        return { error: "Provide product title, valid http(s) URL, and positive target_price." };
      }
      const checked = await fetchProductPrice(url);
      const watch = await addPriceWatch({
        userId,
        title,
        url,
        targetPrice,
        lastPrice: checked?.price ?? null,
        currency: args.currency ? String(args.currency) : checked?.currency || "INR",
      });
      return {
        success: true,
        watch,
        currentPrice: checked?.price ?? null,
        alreadyBelowTarget: checked ? checked.price <= targetPrice : false,
      };
    }

    case "list_price_watches":
      return { watches: await listPriceWatches(userId) };

    case "remove_price_watch": {
      const removed = await removePriceWatch(userId, String(args.title_or_id ?? ""));
      return { success: removed > 0, removed };
    }

    case "subscribe_news_topic": {
      const topic = String(args.topic ?? "").trim();
      if (!topic) return { error: "Please provide a topic name." };
      const subscription = await subscribeNewsTopic(userId, topic);
      return { success: true, subscription };
    }

    case "list_news_topics":
      return { topics: await listNewsTopics(userId) };

    case "unsubscribe_news_topic": {
      const removed = await unsubscribeNewsTopic(userId, String(args.topic ?? ""));
      return { success: removed > 0, removed };
    }

    case "get_news_digest": {
      const requested = args.topic ? String(args.topic).trim() : "";
      const topics = requested
        ? [requested]
        : (await listNewsTopics(userId)).map((t) => t.topic);
      if (topics.length === 0) {
        return { error: "No topics subscribed yet. Specify a topic or subscribe first." };
      }
      const digest = await Promise.all(
        topics.slice(0, 4).map(async (topic) => ({
          topic,
          headlines: await fetchNewsHeadlines(topic, 5),
        }))
      );
      return { digest };
    }

    case "save_study_topic": {
      const topic = String(args.topic ?? "").trim();
      const notes = String(args.notes ?? "").trim();
      if (!topic || !notes) return { error: "Both topic and notes are required." };
      const saved = await upsertStudyTopic(userId, topic, notes);
      return { success: true, topic: saved };
    }

    case "list_study_topics":
      return { topics: await listStudyTopics(userId) };

    case "start_study_quiz": {
      const topics = await listStudyTopics(userId);
      if (topics.length === 0) {
        return { error: "No study topics saved yet. Share a topic or PDF notes first!" };
      }
      const query = args.topic ? String(args.topic).trim().toLowerCase() : "";
      const match = query
        ? topics.find((t) => t.topic.toLowerCase().includes(query))
        : topics[0];
      if (!match) return { error: `Study topic "${args.topic}" not found.` };
      await markStudyTopicQuizzed(match.id);
      return {
        topic: match.topic,
        notes: match.notes,
        questionsPracticed: match.questions_asked + 1,
      };
    }

    case "set_monthly_budget": {
      const amount = Number(args.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { error: "Monthly budget must be a positive number." };
      }
      await upsertPreference(userId, "monthly_budget", String(amount));
      const status = await computeMonthlyBudgetStatus(userId);
      return { success: true, budgetStatus: status };
    }

    case "get_budget_status": {
      const status = await computeMonthlyBudgetStatus(userId);
      if (!status) {
        return { error: "No monthly budget set yet. Say e.g. 'Set my monthly budget to 20000'." };
      }
      return status;
    }

    case "send_expense_chart": {
      const days = Math.max(1, Number(args.days) || 30);
      const items = await listExpenses(userId, days);
      const debits = items.filter((i) => i.tx_type === "debit");
      if (debits.length === 0) {
        return { error: `No debit expenses logged in the last ${days} day(s) to chart.` };
      }
      const byCategory = new Map<string, number>();
      for (const d of debits) {
        byCategory.set(d.category, (byCategory.get(d.category) ?? 0) + d.amount);
      }
      const categories = Array.from(byCategory.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([label, amount]) => ({ label, amount }));
      const total = debits.reduce((s, d) => s + d.amount, 0);
      const currency = debits[0]?.currency || "INR";
      const buf = await generateExpenseChartImage({
        title: `Spending by Category (Last ${days} Days)`,
        categories,
        currency,
      });
      if (!buf) {
        return { error: "Could not render chart image right now." };
      }
      if (userId.startsWith("tg:")) {
        await sendTelegramPhoto(
          userId.slice(3),
          buf,
          `📊 Total spent (Last ${days} days): ${currency} ${total.toFixed(2)}`
        );
        return { success: true, sentTo: "telegram", total, currency, categories };
      }
      return { success: false, error: "Chart image sending is currently supported on Telegram." };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
  } catch (err) {
    if (isGoogleInvalidGrantError(err)) {
      markGoogleAuthPaused();
      return {
        error:
          "Google OAuth token expired (invalid_grant). Run `npm run auth:google`, update `GOOGLE_TOKENS_JSON` on Render, and set Google Cloud OAuth Consent Screen to In Production.",
      };
    }
    throw err;
  }
}
