import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let db: DatabaseSync;

export interface ChatMessage {
  id: number;
  user_id: string;
  role: "user" | "model";
  content: string;
  created_at: string;
}

export interface Reminder {
  id: number;
  user_id: string;
  title: string;
  remind_at: string;
  status: "pending" | "sent" | "done" | "cancelled";
  source: string;
  created_at: string;
}

export interface Preference {
  id: number;
  user_id: string;
  key: string;
  instruction: string;
  updated_at: string;
}

export function initDatabase(): DatabaseSync {
  if (db) return db;

  fs.mkdirSync(config.dataDir, { recursive: true });
  const dbPath = path.join(config.dataDir, "agent.sqlite");
  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");

  const localSchema = path.join(__dirname, "schema.sql");
  const schemaPath = fs.existsSync(localSchema)
    ? localSchema
    : path.resolve(process.cwd(), "src", "db", "schema.sql");
  const schema = fs.readFileSync(schemaPath, "utf8");

  // Lightweight migration if upgrading an existing single-user DB
  const hasMessages = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='messages'")
    .get();
  if (hasMessages) {
    const cols = db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "user_id")) {
      db.exec("ALTER TABLE messages ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';");
      db.exec("ALTER TABLE reminders ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';");
      db.exec("DROP TABLE IF EXISTS preferences;");
    }
  }

  db.exec(schema);

  // Add tx_type / gmail_id columns to existing expenses table if upgrading
  const expCols = db.prepare("PRAGMA table_info(expenses)").all() as Array<{ name: string }>;
  if (expCols.length > 0 && !expCols.some((c) => c.name === "tx_type")) {
    db.exec("ALTER TABLE expenses ADD COLUMN tx_type TEXT NOT NULL DEFAULT 'debit';");
  }
  if (expCols.length > 0 && !expCols.some((c) => c.name === "gmail_id")) {
    db.exec("ALTER TABLE expenses ADD COLUMN gmail_id TEXT;");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_user_gmail ON expenses (user_id, gmail_id);");
  }

  // Add nutrition macro columns to existing food_logs table if upgrading
  const foodCols = db.prepare("PRAGMA table_info(food_logs)").all() as Array<{ name: string }>;
  if (foodCols.length > 0) {
    if (!foodCols.some((c) => c.name === "protein_g")) db.exec("ALTER TABLE food_logs ADD COLUMN protein_g REAL;");
    if (!foodCols.some((c) => c.name === "carbs_g")) db.exec("ALTER TABLE food_logs ADD COLUMN carbs_g REAL;");
    if (!foodCols.some((c) => c.name === "fat_g")) db.exec("ALTER TABLE food_logs ADD COLUMN fat_g REAL;");
  }

  return db;
}

function getDb(): DatabaseSync {
  return db ?? initDatabase();
}

export function touchUser(userId: string, name?: string): void {
  getDb()
    .prepare(
      `INSERT INTO users (user_id, name, last_active_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         name = COALESCE(excluded.name, users.name),
         last_active_at = datetime('now')`
    )
    .run(userId, name ?? null);
}

// --- Chat Memory (per user) ---

export function addMessage(userId: string, role: "user" | "model", content: string): void {
  getDb()
    .prepare("INSERT INTO messages (user_id, role, content) VALUES (?, ?, ?)")
    .run(userId, role, content);
}

export function getRecentMessages(userId: string, limit = 20): ChatMessage[] {
  const rows = getDb()
    .prepare(
      "SELECT id, user_id, role, content, created_at FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?"
    )
    .all(userId, limit) as unknown as ChatMessage[];
  return rows.reverse();
}

export function clearMessages(userId: string): void {
  getDb().prepare("DELETE FROM messages WHERE user_id = ?").run(userId);
}

// --- Reminders (per user) ---

export function createReminder(
  userId: string,
  title: string,
  remindAtIso: string,
  source = "chat"
): Reminder {
  const result = getDb()
    .prepare("INSERT INTO reminders (user_id, title, remind_at, source) VALUES (?, ?, ?, ?)")
    .run(userId, title, remindAtIso, source);
  return getDb()
    .prepare("SELECT * FROM reminders WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as unknown as Reminder;
}

export function listPendingReminders(userId: string): Reminder[] {
  return getDb()
    .prepare(
      "SELECT * FROM reminders WHERE user_id = ? AND status = 'pending' ORDER BY remind_at ASC"
    )
    .all(userId) as unknown as Reminder[];
}

export function getDueReminders(nowIso: string): Reminder[] {
  return getDb()
    .prepare("SELECT * FROM reminders WHERE status = 'pending' AND remind_at <= ? ORDER BY remind_at ASC")
    .all(nowIso) as unknown as Reminder[];
}

export function getLastSentReminder(userId: string): Reminder | undefined {
  return getDb()
    .prepare(
      "SELECT * FROM reminders WHERE user_id = ? AND status = 'sent' ORDER BY id DESC LIMIT 1"
    )
    .get(userId) as unknown as Reminder | undefined;
}

export function markReminderSent(id: number): void {
  getDb().prepare("UPDATE reminders SET status = 'sent' WHERE id = ?").run(id);
}

export function completeReminder(id: number, userId: string): boolean {
  const result = getDb()
    .prepare(
      "UPDATE reminders SET status = 'done' WHERE id = ? AND user_id = ? AND status IN ('pending', 'sent')"
    )
    .run(id, userId);
  return Number(result.changes) > 0;
}

export function snoozeReminder(id: number, userId: string, newRemindAtIso: string): Reminder | undefined {
  const result = getDb()
    .prepare(
      "UPDATE reminders SET status = 'pending', remind_at = ? WHERE id = ? AND user_id = ?"
    )
    .run(newRemindAtIso, id, userId);
  if (Number(result.changes) === 0) return undefined;
  return getDb().prepare("SELECT * FROM reminders WHERE id = ?").get(id) as unknown as Reminder;
}

export function cancelReminder(id: number, userId: string): boolean {
  const result = getDb()
    .prepare("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'")
    .run(id, userId);
  return Number(result.changes) > 0;
}

// --- User Preferences (per user) ---

export function upsertPreference(userId: string, key: string, instruction: string): Preference {
  getDb()
    .prepare(
      `INSERT INTO preferences (user_id, key, instruction, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, key) DO UPDATE SET instruction = excluded.instruction, updated_at = datetime('now')`
    )
    .run(userId, key, instruction);
  return getDb()
    .prepare("SELECT * FROM preferences WHERE user_id = ? AND key = ?")
    .get(userId, key) as unknown as Preference;
}

export function listPreferences(userId: string): Preference[] {
  return getDb()
    .prepare("SELECT * FROM preferences WHERE user_id = ? ORDER BY id ASC")
    .all(userId) as unknown as Preference[];
}

export function deletePreference(userId: string, key: string): boolean {
  const result = getDb()
    .prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?")
    .run(userId, key);
  return Number(result.changes) > 0;
}

// --- Email & Calendar Deduplication ---

export function isEmailProcessed(gmailId: string): boolean {
  const row = getDb()
    .prepare("SELECT 1 FROM processed_emails WHERE gmail_id = ?")
    .get(gmailId);
  return Boolean(row);
}

export function markEmailProcessed(gmailId: string, subject: string, sender: string): void {
  getDb()
    .prepare(
      "INSERT OR IGNORE INTO processed_emails (gmail_id, subject, sender) VALUES (?, ?, ?)"
    )
    .run(gmailId, subject, sender);
}

export function isCalendarEventNotified(eventId: string): boolean {
  const row = getDb()
    .prepare("SELECT 1 FROM notified_calendar_events WHERE event_id = ?")
    .get(eventId);
  return Boolean(row);
}

export function markCalendarEventNotified(eventId: string, eventStart: string): void {
  getDb()
    .prepare(
      "INSERT OR IGNORE INTO notified_calendar_events (event_id, event_start) VALUES (?, ?)"
    )
    .run(eventId, eventStart);
}

// --- Expenses (per user) ---

export interface Expense {
  id: number;
  user_id: string;
  gmail_id: string | null;
  tx_type: "debit" | "credit";
  amount: number;
  currency: string;
  merchant: string;
  category: string;
  source: string;
  occurred_at: string;
  created_at: string;
}

export function recordExpense(params: {
  userId: string;
  gmailId?: string;
  txType?: "debit" | "credit";
  amount: number;
  currency?: string;
  merchant: string;
  category?: string;
  source?: string;
  occurredAt?: string;
}): Expense {
  const res = getDb()
    .prepare(
      `INSERT INTO expenses (user_id, gmail_id, tx_type, amount, currency, merchant, category, source, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
       ON CONFLICT(user_id, gmail_id) DO NOTHING`
    )
    .run(
      params.userId,
      params.gmailId ?? null,
      params.txType || "debit",
      params.amount,
      params.currency || "INR",
      params.merchant,
      params.category || "general",
      params.source || "chat",
      params.occurredAt ?? null
    );
  if (params.gmailId && Number(res.changes) === 0) {
    return getDb()
      .prepare("SELECT * FROM expenses WHERE user_id = ? AND gmail_id = ?")
      .get(params.userId, params.gmailId) as unknown as Expense;
  }
  return getDb()
    .prepare("SELECT * FROM expenses WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as unknown as Expense;
}

export function listExpenses(userId: string, days = 30): Expense[] {
  return getDb()
    .prepare(
      `SELECT * FROM expenses
       WHERE user_id = ? AND occurred_at >= datetime('now', ?)
       ORDER BY occurred_at DESC, id DESC`
    )
    .all(userId, `-${Math.max(1, days)} days`) as unknown as Expense[];
}

// --- Held Emails for Quiet Hours / Evening Digest ---

export interface HeldEmail {
  id: number;
  user_id: string;
  sender: string;
  subject: string;
  summary: string;
  delivered: number;
  created_at: string;
}

export function queueHeldEmail(
  userId: string,
  sender: string,
  subject: string,
  summary: string
): void {
  getDb()
    .prepare("INSERT INTO held_emails (user_id, sender, subject, summary) VALUES (?, ?, ?, ?)")
    .run(userId, sender, subject, summary);
}

export function popUndeliveredHeldEmails(userId: string): HeldEmail[] {
  const rows = getDb()
    .prepare("SELECT * FROM held_emails WHERE user_id = ? AND delivered = 0 ORDER BY id ASC")
    .all(userId) as unknown as HeldEmail[];
  if (rows.length > 0) {
    getDb()
      .prepare("UPDATE held_emails SET delivered = 1 WHERE user_id = ? AND delivered = 0")
      .run(userId);
  }
  return rows;
}

// --- Personal Vault (Notes & Passwords) ---

export interface VaultNote {
  id: number;
  user_id: string;
  title: string;
  content: string;
  updated_at: string;
}

export function saveVaultNote(userId: string, title: string, content: string): VaultNote {
  getDb()
    .prepare(
      `INSERT INTO vault_notes (user_id, title, content, updated_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, title) DO UPDATE SET content = excluded.content, updated_at = datetime('now')`
    )
    .run(userId, title.trim(), content.trim());
  return getDb()
    .prepare("SELECT * FROM vault_notes WHERE user_id = ? AND title = ?")
    .get(userId, title.trim()) as unknown as VaultNote;
}

export function searchVaultNotes(userId: string, query?: string): VaultNote[] {
  if (!query?.trim()) {
    return getDb()
      .prepare("SELECT * FROM vault_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20")
      .all(userId) as unknown as VaultNote[];
  }
  const like = `%${query.trim()}%`;
  return getDb()
    .prepare(
      "SELECT * FROM vault_notes WHERE user_id = ? AND (title LIKE ? OR content LIKE ?) ORDER BY updated_at DESC LIMIT 10"
    )
    .all(userId, like, like) as unknown as VaultNote[];
}

export function deleteVaultNote(userId: string, title: string): boolean {
  const res = getDb()
    .prepare("DELETE FROM vault_notes WHERE user_id = ? AND LOWER(title) = LOWER(?)")
    .run(userId, title.trim());
  return Number(res.changes) > 0;
}

// --- Daily Habits & Streaks ---

export interface Habit {
  id: number;
  user_id: string;
  name: string;
  reminder_time: string;
  streak: number;
  last_completed_date: string | null;
  created_at: string;
}

export function upsertHabit(userId: string, name: string, reminderTime: string): Habit {
  getDb()
    .prepare(
      `INSERT INTO habits (user_id, name, reminder_time)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, name) DO UPDATE SET reminder_time = excluded.reminder_time`
    )
    .run(userId, name.trim(), reminderTime.trim());
  return getDb()
    .prepare("SELECT * FROM habits WHERE user_id = ? AND name = ?")
    .get(userId, name.trim()) as unknown as Habit;
}

export function completeHabit(userId: string, name: string, todayDate: string): Habit | undefined {
  const habit = getDb()
    .prepare("SELECT * FROM habits WHERE user_id = ? AND LOWER(name) LIKE LOWER(?) LIMIT 1")
    .get(userId, `%${name.trim()}%`) as unknown as Habit | undefined;
  if (!habit) return undefined;

  if (habit.last_completed_date === todayDate) {
    return habit;
  }

  const newStreak = habit.streak + 1;
  getDb()
    .prepare("UPDATE habits SET streak = ?, last_completed_date = ? WHERE id = ?")
    .run(newStreak, todayDate, habit.id);

  return getDb().prepare("SELECT * FROM habits WHERE id = ?").get(habit.id) as unknown as Habit;
}

export function listHabits(userId: string): Habit[] {
  return getDb()
    .prepare("SELECT * FROM habits WHERE user_id = ? ORDER BY reminder_time ASC")
    .all(userId) as unknown as Habit[];
}

export function getHabitsDueAtTime(hhmm: string): Habit[] {
  return getDb()
    .prepare("SELECT * FROM habits WHERE reminder_time = ?")
    .all(hhmm) as unknown as Habit[];
}

// --- Recurring Monthly Bills & EMIs ---

export interface RecurringBill {
  id: number;
  user_id: string;
  title: string;
  amount: number;
  currency: string;
  day_of_month: number;
  remind_days_before: number;
  last_notified_month: string | null;
  created_at: string;
}

export function createRecurringBill(params: {
  userId: string;
  title: string;
  amount: number;
  currency?: string;
  dayOfMonth: number;
  remindDaysBefore?: number;
}): RecurringBill {
  const res = getDb()
    .prepare(
      `INSERT INTO recurring_bills (user_id, title, amount, currency, day_of_month, remind_days_before)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.userId,
      params.title.trim(),
      params.amount,
      params.currency || "INR",
      Math.min(31, Math.max(1, params.dayOfMonth)),
      params.remindDaysBefore ?? 2
    );
  return getDb()
    .prepare("SELECT * FROM recurring_bills WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as unknown as RecurringBill;
}

export function listRecurringBills(userId: string): RecurringBill[] {
  return getDb()
    .prepare("SELECT * FROM recurring_bills WHERE user_id = ? ORDER BY day_of_month ASC")
    .all(userId) as unknown as RecurringBill[];
}

export function deleteRecurringBill(userId: string, id: number): boolean {
  const res = getDb()
    .prepare("DELETE FROM recurring_bills WHERE id = ? AND user_id = ?")
    .run(id, userId);
  return Number(res.changes) > 0;
}

export function getAllRecurringBills(): RecurringBill[] {
  return getDb()
    .prepare("SELECT * FROM recurring_bills")
    .all() as unknown as RecurringBill[];
}

export function markBillNotified(id: number, yearMonth: string): void {
  getDb()
    .prepare("UPDATE recurring_bills SET last_notified_month = ? WHERE id = ?")
    .run(yearMonth, id);
}

export function countCompletedRemindersLast7Days(userId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) as cnt FROM reminders
       WHERE user_id = ? AND status = 'done' AND created_at >= datetime('now', '-7 days')`
    )
    .get(userId) as unknown as { cnt: number };
  return row?.cnt ?? 0;
}

// --- Food & Meal Logs ---

export interface FoodLog {
  id: number;
  user_id: string;
  meal_type: string;
  items: string;
  calories_est: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  logged_at: string;
}

export function logFood(params: {
  userId: string;
  mealType?: string;
  items: string;
  caloriesEst?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
}): FoodLog {
  const res = getDb()
    .prepare(
      `INSERT INTO food_logs (user_id, meal_type, items, calories_est, protein_g, carbs_g, fat_g)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.userId,
      params.mealType || "snack",
      params.items.trim(),
      params.caloriesEst ?? null,
      params.proteinG ?? null,
      params.carbsG ?? null,
      params.fatG ?? null
    );
  return getDb()
    .prepare("SELECT * FROM food_logs WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as unknown as FoodLog;
}

export function listFoodLogs(userId: string, days = 7): FoodLog[] {
  return getDb()
    .prepare(
      `SELECT * FROM food_logs
       WHERE user_id = ? AND logged_at >= datetime('now', ?)
       ORDER BY logged_at DESC, id DESC`
    )
    .all(userId, `-${Math.max(1, days)} days`) as unknown as FoodLog[];
}
