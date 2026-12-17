import cron from "node-cron";
import { config, isGoogleConfigured } from "../config.js";
import {
  addMessage,
  countCompletedRemindersLast7Days,
  createReminder,
  getAllActiveNewsSubscriptions,
  getAllActivePriceWatches,
  getAllPendingExpiryItems,
  getAllRecurringBills,
  getDueReminders,
  getHabitsDueAtTime,
  isCalendarEventNotified,
  isEmailProcessed,
  listExpenses,
  listHabits,
  listPendingReminders,
  markBillNotified,
  markCalendarEventNotified,
  markEmailProcessed,
  markExpiryItemNotified,
  markReminderSent,
  popUndeliveredHeldEmails,
  queueHeldEmail,
  recordExpense,
  updatePriceWatchLastPrice,
} from "../db/index.js";
import { analyzeIncomingEmail } from "../agent/gemini.js";
import { computeMonthlyBudgetStatus } from "../agent/tools.js";
import { createCalendarEvent, listUpcomingCalendarEvents } from "../services/calendar.js";
import { fetchUnreadEmails } from "../services/gmail.js";
import { isGoogleAuthPaused, isGoogleInvalidGrantError, markGoogleAuthPaused } from "../services/googleAuth.js";
import { fetchNewsHeadlines, fetchProductPrice, generateExpenseChartImage } from "../services/smartFeatures.js";
import { getWeatherForCity } from "../services/weather.js";
import {
  sendTelegramHabitCard,
  sendTelegramMessage,
  sendTelegramPhoto,
  sendTelegramReminderCard,
} from "../telegram/bot.js";
import { sendReminderCard, sendWhatsAppMessage } from "../whatsapp/client.js";

const lastErrorAlertAt = new Map<string, number>();

async function notifyBackgroundError(jobName: string, err: unknown): Promise<void> {
  const reason = err instanceof Error ? err.message : String(err);
  const isInvalidGrant = /invalid_grant/i.test(reason);
  const alertKey = isInvalidGrant ? "google_invalid_grant" : jobName;
  const cooldownMs = isInvalidGrant ? 12 * 60 * 60 * 1000 : 15 * 60 * 1000;

  const now = Date.now();
  const prev = lastErrorAlertAt.get(alertKey) ?? 0;
  if (now - prev < cooldownMs) return;
  lastErrorAlertAt.set(alertKey, now);

  const message = isInvalidGrant
    ? "⚠️ **Google OAuth Token Expired (`invalid_grant`):** Gmail & Calendar paused. Run `npm run auth:google`, update `GOOGLE_TOKENS_JSON` on Render, and set Google Cloud OAuth Consent Screen to **In Production** so tokens don't expire every 7 days."
    : `⚠️ **Background Error (${jobName}):** ${reason.slice(0, 220)}`;

  if (config.telegramBotToken && config.telegramOwnerId) {
    await sendTelegramMessage(config.telegramOwnerId, message).catch(() => {});
  }
}

function getOwnerUserId(): string {
  if (config.ownerPhone) return `${config.ownerPhone}@s.whatsapp.net`;
  return `tg:${config.telegramOwnerId}`;
}

function hasOwnerConfigured(): boolean {
  return Boolean(config.ownerPhone || config.telegramOwnerId);
}

async function notifyOwner(text: string): Promise<void> {
  const ownerId = getOwnerUserId();
  if (config.ownerPhone) {
    try {
      await sendWhatsAppMessage(text, ownerId);
      await addMessage(ownerId, "model", text);
    } catch (err) {
      console.warn("[Notify] WhatsApp notify failed:", err instanceof Error ? err.message : err);
    }
  }
  if (config.telegramBotToken && config.telegramOwnerId) {
    try {
      await sendTelegramMessage(config.telegramOwnerId, text);
      await addMessage(`tg:${config.telegramOwnerId}`, "model", text);
    } catch (err) {
      console.warn("[Notify] Telegram notify failed:", err instanceof Error ? err.message : err);
    }
  }
}

async function checkDueReminders(): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const due = await getDueReminders(nowIso);

    for (const r of due) {
      try {
        if (r.user_id.startsWith("tg:")) {
          const chatId = r.user_id.slice(3);
          await sendTelegramReminderCard(chatId, r.id, r.title, r.remind_at);
        } else {
          await sendReminderCard(r.user_id, r.id, r.title, r.remind_at);
        }
        await addMessage(r.user_id, "model", `Reminder sent: ${r.title}`);
        await markReminderSent(r.id);
        console.log(`[Scheduler] Sent reminder #${r.id} to ${r.user_id}: ${r.title}`);
      } catch (itemErr) {
        console.error(`[Scheduler] Failed reminder #${r.id}:`, itemErr);
      }
    }
  } catch (err) {
    console.error("[Scheduler] checkDueReminders error:", err);
    await notifyBackgroundError("Due Reminders", err);
  }
}

function isWithinQuietHours(): boolean {
  if (!/^\d{2}:\d{2}$/.test(config.quietHoursStart) || !/^\d{2}:\d{2}$/.test(config.quietHoursEnd)) {
    return false;
  }
  const nowStr = new Date().toLocaleTimeString("en-GB", {
    timeZone: config.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const [nowH, nowM] = nowStr.split(":").map(Number);
  const [sH, sM] = config.quietHoursStart.split(":").map(Number);
  const [eH, eM] = config.quietHoursEnd.split(":").map(Number);
  const nowMin = nowH * 60 + nowM;
  const startMin = sH * 60 + sM;
  const endMin = eH * 60 + eM;

  if (startMin <= endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

async function isCurrentlyInMeeting(): Promise<boolean> {
  if (!isGoogleConfigured() || isGoogleAuthPaused()) return false;
  try {
    const now = new Date();
    const in1Min = new Date(now.getTime() + 60 * 1000);
    const events = await listUpcomingCalendarEvents(now.toISOString(), in1Min.toISOString(), 1);
    return events.length > 0;
  } catch {
    return false;
  }
}

async function checkNewEmails(): Promise<void> {
  if (!isGoogleConfigured() || !hasOwnerConfigured() || isGoogleAuthPaused()) return;

  try {
    const ownerId = getOwnerUserId();
    const unread = await fetchUnreadEmails(5);
    for (const email of unread) {
      if (await isEmailProcessed(email.id)) continue;

      await markEmailProcessed(email.id, email.subject, email.from);

      const analysis = await analyzeIncomingEmail({
        from: email.from,
        subject: email.subject,
        body: email.body,
      });

      if (!analysis.important) {
        console.log(`[Gmail] Skipped low-priority email: ${email.subject}`);
        continue;
      }

      const lines = [
        `*New Email*`,
        `*From:* ${email.from}`,
        `*Subject:* ${email.subject}`,
        "",
        analysis.summary,
      ];

      if (analysis.expense?.has_expense && analysis.expense.amount && analysis.expense.merchant) {
        const txType = analysis.expense.tx_type === "credit" ? "credit" : "debit";
        const exp = await recordExpense({
          userId: ownerId,
          gmailId: email.id,
          txType,
          amount: analysis.expense.amount,
          currency: analysis.expense.currency || "INR",
          merchant: analysis.expense.merchant,
          category: analysis.expense.category || "general",
          source: "email",
        });
        lines.push("", `_Logged ${txType}: ${exp.currency} ${exp.amount} (${exp.merchant})._`);
        if (txType === "debit") {
          const budget = await computeMonthlyBudgetStatus(ownerId);
          if (budget && budget.alertLevel !== "none") {
            lines.push(
              `⚠️ **Budget Alert:** Spent ${budget.spent} / ${budget.budget} (${budget.percentUsed}% used this month).`
            );
          }
        }
      }

      if (analysis.event?.has_event && analysis.event.start_iso && analysis.event.title) {
        if (config.emailEventMode === "auto") {
          try {
            const created = await createCalendarEvent({
              summary: analysis.event.title,
              startIso: analysis.event.start_iso,
              endIso: analysis.event.end_iso,
              location: analysis.event.location,
            });
            const remindTime = new Date(
              new Date(created.start).getTime() - 15 * 60 * 1000
            ).toISOString();
            await createReminder(ownerId, `Upcoming: ${created.summary}`, remindTime, "email");
            lines.push(
              "",
              `_Added "${created.summary}" to Google Calendar & set a 15-min reminder._`
            );
          } catch (err) {
            console.error("[Gmail->Calendar] Failed to auto-create event:", err);
          }
        } else {
          lines.push(
            "",
            `_Detected event: *${analysis.event.title}* (${analysis.event.start_iso}). Reply "Add it to my calendar" if you'd like me to book it!_`
          );
        }
      }

      const emailMsg = lines.join("\n");
      const shouldHold = !analysis.urgent && (isWithinQuietHours() || (await isCurrentlyInMeeting()));
      if (shouldHold) {
        await queueHeldEmail(ownerId, email.from, email.subject, analysis.summary);
        console.log(`[Gmail] Held non-urgent email for digest: ${email.subject}`);
      } else {
        await notifyOwner(emailMsg);
      }
    }
  } catch (err) {
    if (isGoogleInvalidGrantError(err)) markGoogleAuthPaused();
    console.error("[Gmail] Watcher error:", err);
    await notifyBackgroundError("Gmail Watcher", err);
  }
}

async function checkUpcomingCalendarEvents(): Promise<void> {
  if (!isGoogleConfigured() || !hasOwnerConfigured() || isGoogleAuthPaused()) return;

  try {
    const ownerId = getOwnerUserId();
    const now = new Date();
    const in20Mins = new Date(now.getTime() + 20 * 60 * 1000);
    const events = await listUpcomingCalendarEvents(
      now.toISOString(),
      in20Mins.toISOString(),
      5
    );

    for (const ev of events) {
      if (!ev.id || (await isCalendarEventNotified(ev.id))) continue;
      await markCalendarEventNotified(ev.id, ev.start);

      const timeStr = new Date(ev.start).toLocaleTimeString("en-US", {
        timeZone: config.timezone,
        hour: "numeric",
        minute: "2-digit",
      });
      const loc = ev.location ? `\nLocation: ${ev.location}` : "";
      await notifyOwner(`*Calendar Reminder:* "${ev.summary}" starts at ${timeStr}.${loc}`);
    }
  } catch (err) {
    if (isGoogleInvalidGrantError(err)) markGoogleAuthPaused();
    console.error("[Calendar] Sync error:", err);
    await notifyBackgroundError("Calendar Sync", err);
  }
}

async function sendMorningBriefing(): Promise<void> {
  if (!hasOwnerConfigured()) return;

  try {
    const ownerId = getOwnerUserId();
    const now = new Date();
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);

    const reminders = await listPendingReminders(ownerId);
    const events = isGoogleConfigured()
      ? await listUpcomingCalendarEvents(now.toISOString(), endOfDay.toISOString(), 10)
      : [];
    const weather = await getWeatherForCity();

    const parts = [`*Good Morning! Here's your daily brief:*`];

    if (weather) {
      parts.push("", `*Weather:* ${weather.summary}`);
    }

    if (events.length > 0) {
      parts.push("", "*Today's Calendar:*");
      for (const ev of events) {
        const t = new Date(ev.start).toLocaleTimeString("en-US", {
          timeZone: config.timezone,
          hour: "numeric",
          minute: "2-digit",
        });
        parts.push(`• ${t} — ${ev.summary}`);
      }
    } else {
      parts.push("", "*Today's Calendar:* No events scheduled.");
    }

    if (reminders.length > 0) {
      parts.push("", `*Pending Reminders (${reminders.length}):*`);
      for (const r of reminders.slice(0, 5)) {
        const t = new Date(r.remind_at).toLocaleString("en-US", {
          timeZone: config.timezone,
          dateStyle: "short",
          timeStyle: "short",
        });
        parts.push(`• ${r.title} (${t})`);
      }
    }

    await notifyOwner(parts.join("\n"));
  } catch (err) {
    console.error("[Scheduler] sendMorningBriefing error:", err);
    await notifyBackgroundError("Morning Briefing", err);
  }
}

async function sendEveningDigest(): Promise<void> {
  if (!hasOwnerConfigured()) return;
  try {
    const ownerId = getOwnerUserId();
    const held = await popUndeliveredHeldEmails(ownerId);
    const recentExp = await listExpenses(ownerId, 1);
    const debits = recentExp.filter((e) => e.tx_type === "debit");
    if (held.length === 0 && debits.length === 0) return;

    const lines: string[] = [];
    if (held.length > 0) {
      lines.push(`*Evening Email Digest (${held.length} updates):*`);
      for (const item of held) {
        lines.push("", `• *${item.subject}* — _${item.sender}_\n  ${item.summary}`);
      }
    }
    if (debits.length > 0) {
      const totalToday = debits.reduce((s, d) => s + d.amount, 0);
      const currency = debits[0]?.currency || "INR";
      if (lines.length > 0) lines.push("");
      lines.push(`💸 *Today's Spending:* ${currency} ${totalToday.toFixed(2)} (${debits.length} tx)`);
    }
    if (lines.length > 0) {
      await notifyOwner(lines.join("\n"));
    }

    if (debits.length > 0 && config.telegramBotToken && config.telegramOwnerId) {
      const byCat = new Map<string, number>();
      for (const d of debits) {
        byCat.set(d.category, (byCat.get(d.category) ?? 0) + d.amount);
      }
      const categories = Array.from(byCat.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([label, amount]) => ({ label, amount }));
      const chartBuf = await generateExpenseChartImage({
        title: "Today's Spending Breakdown",
        categories,
        currency: debits[0]?.currency || "INR",
      });
      if (chartBuf) {
        await sendTelegramPhoto(config.telegramOwnerId, chartBuf, "📊 Daily Expense Chart").catch(
          () => {}
        );
      }
    }
  } catch (err) {
    console.error("[Scheduler] sendEveningDigest error:", err);
    await notifyBackgroundError("Evening Digest", err);
  }
}

async function checkDailyHabits(): Promise<void> {
  try {
    const hhmm = new Date().toLocaleTimeString("en-GB", {
      timeZone: config.timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const habits = await getHabitsDueAtTime(hhmm);
    for (const h of habits) {
      try {
        if (h.user_id.startsWith("tg:")) {
          await sendTelegramHabitCard(h.user_id.slice(3), h.name, h.streak);
        } else {
          await sendWhatsAppMessage(
            `Daily Habit Check-in: *${h.name}* (Streak: ${h.streak} day(s))\nReply *"Completed habit ${h.name}"* when done!`,
            h.user_id
          );
        }
      } catch (itemErr) {
        console.error(`[Scheduler] Failed habit check-in (${h.name}):`, itemErr);
      }
    }
  } catch (err) {
    console.error("[Scheduler] checkDailyHabits error:", err);
    await notifyBackgroundError("Daily Habits", err);
  }
}

async function checkRecurringBills(): Promise<void> {
  try {
    const now = new Date();
    const localParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: config.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const year = localParts.find((p) => p.type === "year")?.value ?? "2026";
    const month = localParts.find((p) => p.type === "month")?.value ?? "01";
    const day = Number(localParts.find((p) => p.type === "day")?.value ?? "1");
    const yearMonth = `${year}-${month}`;

    for (const bill of await getAllRecurringBills()) {
      if (bill.last_notified_month === yearMonth) continue;
      const daysLeft = bill.day_of_month - day;
      if (daysLeft >= 0 && daysLeft <= bill.remind_days_before) {
        try {
          const msg = `*Bill / EMI Reminder:* ${bill.title} (${bill.currency} ${bill.amount}) is due on day ${bill.day_of_month} (${daysLeft === 0 ? "today" : `in ${daysLeft} day(s)`}).`;
          if (bill.user_id.startsWith("tg:")) {
            await sendTelegramMessage(bill.user_id.slice(3), msg);
          } else {
            await sendWhatsAppMessage(msg, bill.user_id);
          }
          await markBillNotified(bill.id, yearMonth);
        } catch (billErr) {
          console.error(`[Scheduler] Failed bill reminder (${bill.title}):`, billErr);
        }
      }
    }
  } catch (err) {
    console.error("[Scheduler] checkRecurringBills error:", err);
    await notifyBackgroundError("Recurring Bills", err);
  }
}

async function sendWeeklyReport(): Promise<void> {
  if (!hasOwnerConfigured()) return;
  try {
    const userIds = [
      ...(config.ownerPhone ? [getOwnerUserId()] : []),
      ...(config.telegramOwnerId ? [`tg:${config.telegramOwnerId}`] : []),
    ];

    // Summarize expenses & reminders across owner's channels
    let totalDebit = 0;
    let totalCredit = 0;
    let completedReminders = 0;
    const habitLines: string[] = [];

    for (const uid of userIds) {
      for (const exp of await listExpenses(uid, 7)) {
        if (exp.tx_type === "credit") totalCredit += exp.amount;
        else totalDebit += exp.amount;
      }
      completedReminders += await countCompletedRemindersLast7Days(uid);
      for (const h of await listHabits(uid)) {
        habitLines.push(`• ${h.name}: ${h.streak} day streak`);
      }
    }

    const lines = [
      "*Weekly Sunday Report (Last 7 Days):*",
      "",
      `• *Spent (Debit):* INR ${totalDebit.toFixed(2)}`,
      `• *Received (Credit):* INR ${totalCredit.toFixed(2)}`,
      `• *Reminders Completed:* ${completedReminders}`,
    ];
    if (habitLines.length > 0) {
      lines.push("", "*Habit Streaks:*", ...habitLines);
    }
    await notifyOwner(lines.join("\n"));
  } catch (err) {
    console.error("[Scheduler] sendWeeklyReport error:", err);
    await notifyBackgroundError("Weekly Report", err);
  }
}

async function sendToUserChannel(userId: string, text: string): Promise<void> {
  if (userId.startsWith("tg:")) {
    await sendTelegramMessage(userId.slice(3), text);
  } else {
    await sendWhatsAppMessage(text, userId);
  }
  await addMessage(userId, "model", text).catch(() => {});
}

async function checkExpiryAlerts(): Promise<void> {
  try {
    const todayMs = new Date(new Date().toISOString().slice(0, 10)).getTime();
    for (const item of await getAllPendingExpiryItems()) {
      const expMs = new Date(item.expiry_date).getTime();
      if (Number.isNaN(expMs)) continue;
      const daysLeft = Math.ceil((expMs - todayMs) / 86400_000);
      if (daysLeft <= item.remind_days_before) {
        try {
          const when =
            daysLeft < 0
              ? `expired ${Math.abs(daysLeft)} day(s) ago (${item.expiry_date})`
              : daysLeft === 0
                ? `expires today (${item.expiry_date})`
                : `expires in ${daysLeft} day(s) (${item.expiry_date})`;
          await sendToUserChannel(
            item.user_id,
            `📄 **Expiry Alert (${item.category}):** *${item.title}* ${when}.`
          );
          await markExpiryItemNotified(item.id);
        } catch (itemErr) {
          console.error(`[Scheduler] Failed expiry alert (${item.title}):`, itemErr);
        }
      }
    }
  } catch (err) {
    console.error("[Scheduler] checkExpiryAlerts error:", err);
    await notifyBackgroundError("Expiry Alerts", err);
  }
}

async function checkPriceWatches(): Promise<void> {
  try {
    for (const watch of await getAllActivePriceWatches()) {
      try {
        const res = await fetchProductPrice(watch.url);
        if (!res) continue;
        if (res.price <= watch.target_price) {
          await sendToUserChannel(
            watch.user_id,
            `🏷️ **Price Drop Alert!**\n*${watch.title}* is now **${watch.currency} ${res.price}** (your target: ${watch.currency} ${watch.target_price}).\n${watch.url}`
          );
          await updatePriceWatchLastPrice(watch.id, res.price, false);
        } else {
          await updatePriceWatchLastPrice(watch.id, res.price, true);
        }
      } catch (watchErr) {
        console.error(`[Scheduler] Failed price check (${watch.title}):`, watchErr);
      }
    }
  } catch (err) {
    console.error("[Scheduler] checkPriceWatches error:", err);
    await notifyBackgroundError("Price Watcher", err);
  }
}

async function sendDailyNewsDigests(): Promise<void> {
  try {
    const subs = await getAllActiveNewsSubscriptions();
    const byUser = new Map<string, string[]>();
    for (const s of subs) {
      const list = byUser.get(s.user_id) ?? [];
      list.push(s.topic);
      byUser.set(s.user_id, list);
    }

    for (const [userId, topics] of byUser) {
      try {
        const sections: string[] = ["📰 **Daily News & Job Digest**", ""];
        let count = 0;
        for (const topic of topics.slice(0, 4)) {
          const items = await fetchNewsHeadlines(topic, 3);
          if (items.length === 0) continue;
          sections.push(`**${topic}:**`);
          items.forEach((it, idx) => {
            sections.push(`${idx + 1}. ${it.title}`);
          });
          sections.push("");
          count += items.length;
        }
        if (count > 0) {
          await sendToUserChannel(userId, sections.join("\n").trim());
        }
      } catch (userErr) {
        console.error(`[Scheduler] Failed news digest (${userId}):`, userErr);
      }
    }
  } catch (err) {
    console.error("[Scheduler] sendDailyNewsDigests error:", err);
    await notifyBackgroundError("News Digest", err);
  }
}

export function startScheduler(): void {
  cron.schedule("* * * * *", () => {
    void checkDueReminders();
    void checkDailyHabits();
  });

  // Daily check at 09:00 for upcoming monthly bills & EMIs
  cron.schedule(
    "0 9 * * *",
    () => {
      void checkRecurringBills();
    },
    { timezone: config.timezone }
  );

  // Daily check at 09:15 for document & warranty expiries
  cron.schedule(
    "15 9 * * *",
    () => {
      void checkExpiryAlerts();
    },
    { timezone: config.timezone }
  );

  // Daily News & Job Digest at 08:30
  cron.schedule(
    "30 8 * * *",
    () => {
      void sendDailyNewsDigests();
    },
    { timezone: config.timezone }
  );

  // Product price drop check every 6 hours
  cron.schedule("0 */6 * * *", () => {
    void checkPriceWatches();
  });

  // Weekly Sunday Report at 20:30
  cron.schedule(
    "30 20 * * 0",
    () => {
      void sendWeeklyReport();
    },
    { timezone: config.timezone }
  );

  cron.schedule(`*/${config.gmailPollMinutes} * * * *`, () => {
    void checkNewEmails();
  });

  cron.schedule("*/5 * * * *", () => {
    void checkUpcomingCalendarEvents();
  });

  if (/^\d{2}:\d{2}$/.test(config.morningBriefTime)) {
    const [hour, minute] = config.morningBriefTime.split(":").map(Number);
    cron.schedule(
      `${minute} ${hour} * * *`,
      () => {
        void sendMorningBriefing();
      },
      { timezone: config.timezone }
    );
    console.log(
      `[Scheduler] Morning briefing scheduled daily at ${config.morningBriefTime} (${config.timezone})`
    );
  }

  if (/^\d{2}:\d{2}$/.test(config.eveningDigestTime)) {
    const [hour, minute] = config.eveningDigestTime.split(":").map(Number);
    cron.schedule(
      `${minute} ${hour} * * *`,
      () => {
        void sendEveningDigest();
      },
      { timezone: config.timezone }
    );
    console.log(
      `[Scheduler] Evening digest scheduled daily at ${config.eveningDigestTime} (${config.timezone})`
    );
  }

  console.log("[Scheduler] Background jobs started.");
}
