import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, types } from "pg";
import { config } from "../config.js";

// Parse Postgres BIGINT (int8, OID 20) as JS number to match SQLite & TS interfaces.
types.setTypeParser(20, (val: string) => Number(val));

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let sqliteDb: DatabaseSync | null = null;
let pgPool: Pool | null = null;

function usePostgres(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

function toPgSql(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function queryAll<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (pgPool) {
    const res = await pgPool.query(toPgSql(sql), params);
    return res.rows as T[];
  }
  const db = sqliteDb!;
  return db.prepare(sql).all(...(params as any[])) as unknown as T[];
}

async function queryOne<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await queryAll<T>(sql, params);
  return rows[0];
}

async function execute(
  sql: string,
  params: unknown[] = []
): Promise<{ changes: number; lastId?: number }> {
  if (pgPool) {
    const res = await pgPool.query(toPgSql(sql), params);
    const firstRow = res.rows?.[0] as { id?: number } | undefined;
    return {
      changes: res.rowCount ?? 0,
      lastId: firstRow?.id != null ? Number(firstRow.id) : undefined,
    };
  }
  const db = sqliteDb!;
  const cleanSql = sql.replace(/\s+RETURNING\s+id\s*$/i, "");
  const res = db.prepare(cleanSql).run(...(params as any[]));
  return {
    changes: Number(res.changes),
    lastId: res.lastInsertRowid != null ? Number(res.lastInsertRowid) : undefined,
  };
}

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

export interface HeldEmail {
  id: number;
  user_id: string;
  sender: string;
  subject: string;
  summary: string;
  delivered: number;
  created_at: string;
}

export interface VaultNote {
  id: number;
  user_id: string;
  title: string;
  content: string;
  updated_at: string;
}

export interface Habit {
  id: number;
  user_id: string;
  name: string;
  reminder_time: string;
  streak: number;
  last_completed_date: string | null;
  created_at: string;
}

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

export interface SplitExpense {
  id: number;
  user_id: string;
  person_name: string;
  amount: number;
  currency: string;
  direction: "owes_me" | "i_owe";
  description: string;
  settled: number;
  created_at: string;
}

export interface ExpiryItem {
  id: number;
  user_id: string;
  title: string;
  category: string;
  expiry_date: string;
  remind_days_before: number;
  notified: number;
  created_at: string;
}

export interface PriceWatch {
  id: number;
  user_id: string;
  title: string;
  url: string;
  target_price: number;
  last_price: number | null;
  currency: string;
  active: number;
  created_at: string;
}

export interface NewsSubscription {
  id: number;
  user_id: string;
  topic: string;
  active: number;
  created_at: string;
}

export interface StudyTopic {
  id: number;
  user_id: string;
  topic: string;
  notes: string;
  questions_asked: number;
  last_quizzed_at: string | null;
  created_at: string;
}

export async function initDatabase(): Promise<void> {
  if (usePostgres()) {
    if (pgPool) return;
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on("error", (err) => {
      console.error("[DB] Unexpected Postgres pool error:", err.message);
    });
    try {
      await pool.query("SELECT 1");
      await pool.query(`
        CREATE TABLE IF NOT EXISTS split_expenses (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'owner',
          person_name TEXT NOT NULL,
          amount DOUBLE PRECISION NOT NULL,
          currency TEXT NOT NULL DEFAULT 'INR',
          direction TEXT NOT NULL CHECK (direction IN ('owes_me', 'i_owe')),
          description TEXT NOT NULL DEFAULT '',
          settled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        CREATE TABLE IF NOT EXISTS expiry_items (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'owner',
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'document',
          expiry_date TEXT NOT NULL,
          remind_days_before INTEGER NOT NULL DEFAULT 30,
          notified INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        CREATE TABLE IF NOT EXISTS price_watches (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'owner',
          title TEXT NOT NULL,
          url TEXT NOT NULL,
          target_price DOUBLE PRECISION NOT NULL,
          last_price DOUBLE PRECISION,
          currency TEXT NOT NULL DEFAULT 'INR',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        );
        CREATE TABLE IF NOT EXISTS news_subscriptions (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'owner',
          topic TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          UNIQUE(user_id, topic)
        );
        CREATE TABLE IF NOT EXISTS study_topics (
          id SERIAL PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'owner',
          topic TEXT NOT NULL,
          notes TEXT NOT NULL,
          questions_asked INTEGER NOT NULL DEFAULT 0,
          last_quizzed_at TEXT,
          created_at TEXT NOT NULL DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          UNIQUE(user_id, topic)
        );
      `);
    } catch (err) {
      await pool.end().catch(() => {});
      throw err;
    }
    pgPool = pool;
    console.log("[DB] Connected to Supabase Postgres.");
    return;
  }

  if (sqliteDb) return;
  fs.mkdirSync(config.dataDir, { recursive: true });
  const dbPath = path.join(config.dataDir, "agent.sqlite");
  sqliteDb = new DatabaseSync(dbPath);
  sqliteDb.exec("PRAGMA journal_mode = WAL;");

  const localSchema = path.join(__dirname, "schema.sql");
  const schemaPath = fs.existsSync(localSchema)
    ? localSchema
    : path.resolve(process.cwd(), "src", "db", "schema.sql");
  const schema = fs.readFileSync(schemaPath, "utf8");

  const hasMessages = sqliteDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='messages'")
    .get();
  if (hasMessages) {
    const cols = sqliteDb.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "user_id")) {
      sqliteDb.exec("ALTER TABLE messages ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';");
      sqliteDb.exec("ALTER TABLE reminders ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';");
      sqliteDb.exec("DROP TABLE IF EXISTS preferences;");
    }
  }

  sqliteDb.exec(schema);

  // Migrate legacy reminders table whose CHECK constraint lacked 'done'
  const remTable = sqliteDb
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reminders'")
    .get() as { sql?: string } | undefined;
  if (remTable?.sql && !remTable.sql.includes("'done'")) {
    sqliteDb.exec(`
      BEGIN;
      CREATE TABLE reminders_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL DEFAULT 'owner',
        title TEXT NOT NULL,
        remind_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'done', 'cancelled')),
        source TEXT NOT NULL DEFAULT 'chat',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO reminders_new (id, user_id, title, remind_at, status, source, created_at)
        SELECT id, user_id, title, remind_at, status, source, created_at FROM reminders;
      DROP TABLE reminders;
      ALTER TABLE reminders_new RENAME TO reminders;
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (status, remind_at);
      CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders (user_id, status);
      COMMIT;
    `);
  }

  const expCols = sqliteDb.prepare("PRAGMA table_info(expenses)").all() as Array<{ name: string }>;
  if (expCols.length > 0 && !expCols.some((c) => c.name === "tx_type")) {
    sqliteDb.exec("ALTER TABLE expenses ADD COLUMN tx_type TEXT NOT NULL DEFAULT 'debit';");
  }
  if (expCols.length > 0 && !expCols.some((c) => c.name === "gmail_id")) {
    sqliteDb.exec("ALTER TABLE expenses ADD COLUMN gmail_id TEXT;");
    sqliteDb.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_user_gmail ON expenses (user_id, gmail_id);"
    );
  }

  const foodCols = sqliteDb.prepare("PRAGMA table_info(food_logs)").all() as Array<{ name: string }>;
  if (foodCols.length > 0) {
    if (!foodCols.some((c) => c.name === "protein_g"))
      sqliteDb.exec("ALTER TABLE food_logs ADD COLUMN protein_g REAL;");
    if (!foodCols.some((c) => c.name === "carbs_g"))
      sqliteDb.exec("ALTER TABLE food_logs ADD COLUMN carbs_g REAL;");
    if (!foodCols.some((c) => c.name === "fat_g"))
      sqliteDb.exec("ALTER TABLE food_logs ADD COLUMN fat_g REAL;");
  }

  console.log("[DB] Connected to local SQLite.");
}

export async function closeDatabase(): Promise<void> {
  if (pgPool) {
    const pool = pgPool;
    pgPool = null;
    await pool.end();
  }
  if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
}

export async function touchUser(userId: string, name?: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await execute(
    `INSERT INTO users (user_id, name, created_at, last_active_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       name = COALESCE(excluded.name, users.name),
       last_active_at = excluded.last_active_at`,
    [userId, name ?? null, nowIso, nowIso]
  );
}

// --- Chat Memory ---

export async function addMessage(
  userId: string,
  role: "user" | "model",
  content: string
): Promise<void> {
  await execute("INSERT INTO messages (user_id, role, content, created_at) VALUES (?, ?, ?, ?)", [
    userId,
    role,
    content,
    new Date().toISOString(),
  ]);
}

export async function getRecentMessages(userId: string, limit = 20): Promise<ChatMessage[]> {
  const rows = await queryAll<ChatMessage>(
    "SELECT id, user_id, role, content, created_at FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?",
    [userId, limit]
  );
  return rows.reverse();
}

export async function clearMessages(userId: string): Promise<void> {
  await execute("DELETE FROM messages WHERE user_id = ?", [userId]);
}

// --- Reminders ---

export async function createReminder(
  userId: string,
  title: string,
  remindAtIso: string,
  source = "chat"
): Promise<Reminder> {
  const res = await execute(
    "INSERT INTO reminders (user_id, title, remind_at, source, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
    [userId, title, remindAtIso, source, new Date().toISOString()]
  );
  return (await queryOne<Reminder>("SELECT * FROM reminders WHERE id = ?", [res.lastId]))!;
}

export async function listPendingReminders(userId: string): Promise<Reminder[]> {
  return queryAll<Reminder>(
    "SELECT * FROM reminders WHERE user_id = ? AND status = 'pending' ORDER BY remind_at ASC",
    [userId]
  );
}

export async function getDueReminders(nowIso: string): Promise<Reminder[]> {
  return queryAll<Reminder>(
    "SELECT * FROM reminders WHERE status = 'pending' AND remind_at <= ? ORDER BY remind_at ASC",
    [nowIso]
  );
}

export async function getLastSentReminder(userId: string): Promise<Reminder | undefined> {
  return queryOne<Reminder>(
    "SELECT * FROM reminders WHERE user_id = ? AND status = 'sent' ORDER BY id DESC LIMIT 1",
    [userId]
  );
}

export async function markReminderSent(id: number): Promise<void> {
  await execute("UPDATE reminders SET status = 'sent' WHERE id = ?", [id]);
}

export async function completeReminder(id: number, userId: string): Promise<boolean> {
  const res = await execute(
    "UPDATE reminders SET status = 'done' WHERE id = ? AND user_id = ? AND status IN ('pending', 'sent')",
    [id, userId]
  );
  return res.changes > 0;
}

export async function snoozeReminder(
  id: number,
  userId: string,
  newRemindAtIso: string
): Promise<Reminder | undefined> {
  const res = await execute(
    "UPDATE reminders SET status = 'pending', remind_at = ? WHERE id = ? AND user_id = ?",
    [newRemindAtIso, id, userId]
  );
  if (res.changes === 0) return undefined;
  return queryOne<Reminder>("SELECT * FROM reminders WHERE id = ?", [id]);
}

export async function cancelReminder(id: number, userId: string): Promise<boolean> {
  const res = await execute(
    "UPDATE reminders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'",
    [id, userId]
  );
  return res.changes > 0;
}

// --- User Preferences ---

export async function upsertPreference(
  userId: string,
  key: string,
  instruction: string
): Promise<Preference> {
  const nowIso = new Date().toISOString();
  await execute(
    `INSERT INTO preferences (user_id, key, instruction, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET instruction = excluded.instruction, updated_at = excluded.updated_at`,
    [userId, key, instruction, nowIso]
  );
  return (await queryOne<Preference>(
    "SELECT * FROM preferences WHERE user_id = ? AND key = ?",
    [userId, key]
  ))!;
}

export async function listPreferences(userId: string): Promise<Preference[]> {
  return queryAll<Preference>("SELECT * FROM preferences WHERE user_id = ? ORDER BY id ASC", [
    userId,
  ]);
}

export async function deletePreference(userId: string, key: string): Promise<boolean> {
  const res = await execute("DELETE FROM preferences WHERE user_id = ? AND key = ?", [userId, key]);
  return res.changes > 0;
}

// --- Email & Calendar Deduplication ---

export async function isEmailProcessed(gmailId: string): Promise<boolean> {
  const row = await queryOne("SELECT 1 FROM processed_emails WHERE gmail_id = ?", [gmailId]);
  return Boolean(row);
}

export async function markEmailProcessed(
  gmailId: string,
  subject: string,
  sender: string
): Promise<void> {
  await execute(
    "INSERT INTO processed_emails (gmail_id, subject, sender) VALUES (?, ?, ?) ON CONFLICT (gmail_id) DO NOTHING",
    [gmailId, subject, sender]
  );
}

export async function isCalendarEventNotified(eventId: string): Promise<boolean> {
  const row = await queryOne("SELECT 1 FROM notified_calendar_events WHERE event_id = ?", [
    eventId,
  ]);
  return Boolean(row);
}

export async function markCalendarEventNotified(
  eventId: string,
  eventStart: string
): Promise<void> {
  await execute(
    "INSERT INTO notified_calendar_events (event_id, event_start) VALUES (?, ?) ON CONFLICT (event_id) DO NOTHING",
    [eventId, eventStart]
  );
}

// --- Expenses ---

export async function recordExpense(params: {
  userId: string;
  gmailId?: string;
  txType?: "debit" | "credit";
  amount: number;
  currency?: string;
  merchant: string;
  category?: string;
  source?: string;
  occurredAt?: string;
}): Promise<Expense> {
  const nowIso = new Date().toISOString();
  const res = await execute(
    `INSERT INTO expenses (user_id, gmail_id, tx_type, amount, currency, merchant, category, source, occurred_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, gmail_id) DO NOTHING RETURNING id`,
    [
      params.userId,
      params.gmailId ?? null,
      params.txType || "debit",
      params.amount,
      params.currency || "INR",
      params.merchant,
      params.category || "general",
      params.source || "chat",
      params.occurredAt || nowIso,
      nowIso,
    ]
  );
  if (params.gmailId && res.changes === 0) {
    return (await queryOne<Expense>(
      "SELECT * FROM expenses WHERE user_id = ? AND gmail_id = ?",
      [params.userId, params.gmailId]
    ))!;
  }
  return (await queryOne<Expense>("SELECT * FROM expenses WHERE id = ?", [res.lastId]))!;
}

export async function listExpenses(userId: string, days = 30): Promise<Expense[]> {
  const sinceIso = new Date(Date.now() - Math.max(1, days) * 86400_000).toISOString();
  return queryAll<Expense>(
    `SELECT * FROM expenses
     WHERE user_id = ? AND occurred_at >= ?
     ORDER BY occurred_at DESC, id DESC`,
    [userId, sinceIso]
  );
}

// --- Held Emails ---

export async function queueHeldEmail(
  userId: string,
  sender: string,
  subject: string,
  summary: string
): Promise<void> {
  await execute(
    "INSERT INTO held_emails (user_id, sender, subject, summary) VALUES (?, ?, ?, ?)",
    [userId, sender, subject, summary]
  );
}

export async function popUndeliveredHeldEmails(userId: string): Promise<HeldEmail[]> {
  const rows = await queryAll<HeldEmail>(
    "SELECT * FROM held_emails WHERE user_id = ? AND delivered = 0 ORDER BY id ASC",
    [userId]
  );
  if (rows.length > 0) {
    await execute("UPDATE held_emails SET delivered = 1 WHERE user_id = ? AND delivered = 0", [
      userId,
    ]);
  }
  return rows;
}

// --- Personal Vault ---

export async function saveVaultNote(
  userId: string,
  title: string,
  content: string
): Promise<VaultNote> {
  const nowIso = new Date().toISOString();
  await execute(
    `INSERT INTO vault_notes (user_id, title, content, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, title) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    [userId, title.trim(), content.trim(), nowIso]
  );
  return (await queryOne<VaultNote>(
    "SELECT * FROM vault_notes WHERE user_id = ? AND title = ?",
    [userId, title.trim()]
  ))!;
}

export async function searchVaultNotes(userId: string, query?: string): Promise<VaultNote[]> {
  if (!query?.trim()) {
    return queryAll<VaultNote>(
      "SELECT * FROM vault_notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20",
      [userId]
    );
  }
  const like = `%${query.trim()}%`;
  return queryAll<VaultNote>(
    "SELECT * FROM vault_notes WHERE user_id = ? AND (LOWER(title) LIKE LOWER(?) OR LOWER(content) LIKE LOWER(?)) ORDER BY updated_at DESC LIMIT 10",
    [userId, like, like]
  );
}

export async function deleteVaultNote(userId: string, title: string): Promise<boolean> {
  const res = await execute(
    "DELETE FROM vault_notes WHERE user_id = ? AND LOWER(title) = LOWER(?)",
    [userId, title.trim()]
  );
  return res.changes > 0;
}

// --- Daily Habits & Streaks ---

export async function upsertHabit(
  userId: string,
  name: string,
  reminderTime: string
): Promise<Habit> {
  await execute(
    `INSERT INTO habits (user_id, name, reminder_time)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, name) DO UPDATE SET reminder_time = excluded.reminder_time`,
    [userId, name.trim(), reminderTime.trim()]
  );
  return (await queryOne<Habit>("SELECT * FROM habits WHERE user_id = ? AND name = ?", [
    userId,
    name.trim(),
  ]))!;
}

export async function completeHabit(
  userId: string,
  name: string,
  todayDate: string
): Promise<Habit | undefined> {
  const habit = await queryOne<Habit>(
    "SELECT * FROM habits WHERE user_id = ? AND LOWER(name) LIKE LOWER(?) LIMIT 1",
    [userId, `%${name.trim()}%`]
  );
  if (!habit) return undefined;
  if (habit.last_completed_date === todayDate) return habit;

  const newStreak = habit.streak + 1;
  await execute("UPDATE habits SET streak = ?, last_completed_date = ? WHERE id = ?", [
    newStreak,
    todayDate,
    habit.id,
  ]);
  return queryOne<Habit>("SELECT * FROM habits WHERE id = ?", [habit.id]);
}

export async function listHabits(userId: string): Promise<Habit[]> {
  return queryAll<Habit>("SELECT * FROM habits WHERE user_id = ? ORDER BY reminder_time ASC", [
    userId,
  ]);
}

export async function getHabitsDueAtTime(hhmm: string): Promise<Habit[]> {
  return queryAll<Habit>("SELECT * FROM habits WHERE reminder_time = ?", [hhmm]);
}

// --- Recurring Bills ---

export async function createRecurringBill(params: {
  userId: string;
  title: string;
  amount: number;
  currency?: string;
  dayOfMonth: number;
  remindDaysBefore?: number;
}): Promise<RecurringBill> {
  const res = await execute(
    `INSERT INTO recurring_bills (user_id, title, amount, currency, day_of_month, remind_days_before)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    [
      params.userId,
      params.title.trim(),
      params.amount,
      params.currency || "INR",
      Math.min(31, Math.max(1, params.dayOfMonth)),
      params.remindDaysBefore ?? 2,
    ]
  );
  return (await queryOne<RecurringBill>("SELECT * FROM recurring_bills WHERE id = ?", [
    res.lastId,
  ]))!;
}

export async function listRecurringBills(userId: string): Promise<RecurringBill[]> {
  return queryAll<RecurringBill>(
    "SELECT * FROM recurring_bills WHERE user_id = ? ORDER BY day_of_month ASC",
    [userId]
  );
}

export async function deleteRecurringBill(userId: string, id: number): Promise<boolean> {
  const res = await execute("DELETE FROM recurring_bills WHERE id = ? AND user_id = ?", [
    id,
    userId,
  ]);
  return res.changes > 0;
}

export async function getAllRecurringBills(): Promise<RecurringBill[]> {
  return queryAll<RecurringBill>("SELECT * FROM recurring_bills");
}

export async function markBillNotified(id: number, yearMonth: string): Promise<void> {
  await execute("UPDATE recurring_bills SET last_notified_month = ? WHERE id = ?", [
    yearMonth,
    id,
  ]);
}

export async function countCompletedRemindersLast7Days(userId: string): Promise<number> {
  const sinceIso = new Date(Date.now() - 7 * 86400_000).toISOString();
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM reminders
     WHERE user_id = ? AND status = 'done' AND created_at >= ?`,
    [userId, sinceIso]
  );
  return Number(row?.cnt ?? 0);
}

// --- Food & Meal Logs ---

export async function logFood(params: {
  userId: string;
  mealType?: string;
  items: string;
  caloriesEst?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
}): Promise<FoodLog> {
  const res = await execute(
    `INSERT INTO food_logs (user_id, meal_type, items, calories_est, protein_g, carbs_g, fat_g, logged_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [
      params.userId,
      params.mealType || "snack",
      params.items.trim(),
      params.caloriesEst ?? null,
      params.proteinG ?? null,
      params.carbsG ?? null,
      params.fatG ?? null,
      new Date().toISOString(),
    ]
  );
  return (await queryOne<FoodLog>("SELECT * FROM food_logs WHERE id = ?", [res.lastId]))!;
}

export async function listFoodLogs(userId: string, days = 7): Promise<FoodLog[]> {
  const sinceIso = new Date(Date.now() - Math.max(1, days) * 86400_000).toISOString();
  return queryAll<FoodLog>(
    `SELECT * FROM food_logs
     WHERE user_id = ? AND logged_at >= ?
     ORDER BY logged_at DESC, id DESC`,
    [userId, sinceIso]
  );
}

// --- Split Expenses ---

export async function addSplitExpense(params: {
  userId: string;
  personName: string;
  amount: number;
  currency?: string;
  direction: "owes_me" | "i_owe";
  description?: string;
}): Promise<SplitExpense> {
  const res = await execute(
    `INSERT INTO split_expenses (user_id, person_name, amount, currency, direction, description, settled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?) RETURNING id`,
    [
      params.userId,
      params.personName.trim(),
      params.amount,
      params.currency || "INR",
      params.direction,
      (params.description || "").trim(),
      new Date().toISOString(),
    ]
  );
  return (await queryOne<SplitExpense>("SELECT * FROM split_expenses WHERE id = ?", [res.lastId]))!;
}

export async function listSplitExpenses(userId: string, includeSettled = false): Promise<SplitExpense[]> {
  const sql = includeSettled
    ? "SELECT * FROM split_expenses WHERE user_id = ? ORDER BY id DESC"
    : "SELECT * FROM split_expenses WHERE user_id = ? AND settled = 0 ORDER BY id DESC";
  return queryAll<SplitExpense>(sql, [userId]);
}

export async function settleSplitExpense(userId: string, personName: string): Promise<number> {
  const res = await execute(
    `UPDATE split_expenses SET settled = 1
     WHERE user_id = ? AND settled = 0 AND LOWER(person_name) LIKE LOWER(?)`,
    [userId, `%${personName.trim()}%`]
  );
  return res.changes;
}

// --- Document & Warranty Expiry Tracker ---

export async function addExpiryItem(params: {
  userId: string;
  title: string;
  category?: string;
  expiryDate: string;
  remindDaysBefore?: number;
}): Promise<ExpiryItem> {
  const res = await execute(
    `INSERT INTO expiry_items (user_id, title, category, expiry_date, remind_days_before, notified, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?) RETURNING id`,
    [
      params.userId,
      params.title.trim(),
      (params.category || "document").trim(),
      params.expiryDate.trim(),
      params.remindDaysBefore ?? 30,
      new Date().toISOString(),
    ]
  );
  return (await queryOne<ExpiryItem>("SELECT * FROM expiry_items WHERE id = ?", [res.lastId]))!;
}

export async function listExpiryItems(userId: string): Promise<ExpiryItem[]> {
  return queryAll<ExpiryItem>(
    "SELECT * FROM expiry_items WHERE user_id = ? ORDER BY expiry_date ASC, id ASC",
    [userId]
  );
}

export async function getAllPendingExpiryItems(): Promise<ExpiryItem[]> {
  return queryAll<ExpiryItem>("SELECT * FROM expiry_items WHERE notified = 0");
}

export async function markExpiryItemNotified(id: number): Promise<void> {
  await execute("UPDATE expiry_items SET notified = 1 WHERE id = ?", [id]);
}

export async function deleteExpiryItem(userId: string, titleOrId: string): Promise<number> {
  const numericId = Number(titleOrId);
  if (Number.isInteger(numericId) && numericId > 0) {
    const res = await execute("DELETE FROM expiry_items WHERE user_id = ? AND id = ?", [
      userId,
      numericId,
    ]);
    return res.changes;
  }
  const res = await execute(
    "DELETE FROM expiry_items WHERE user_id = ? AND LOWER(title) LIKE LOWER(?)",
    [userId, `%${titleOrId.trim()}%`]
  );
  return res.changes;
}

// --- Product Price Drop Watcher ---

export async function addPriceWatch(params: {
  userId: string;
  title: string;
  url: string;
  targetPrice: number;
  lastPrice?: number | null;
  currency?: string;
}): Promise<PriceWatch> {
  const res = await execute(
    `INSERT INTO price_watches (user_id, title, url, target_price, last_price, currency, active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?) RETURNING id`,
    [
      params.userId,
      params.title.trim(),
      params.url.trim(),
      params.targetPrice,
      params.lastPrice ?? null,
      params.currency || "INR",
      new Date().toISOString(),
    ]
  );
  return (await queryOne<PriceWatch>("SELECT * FROM price_watches WHERE id = ?", [res.lastId]))!;
}

export async function listPriceWatches(userId: string): Promise<PriceWatch[]> {
  return queryAll<PriceWatch>(
    "SELECT * FROM price_watches WHERE user_id = ? AND active = 1 ORDER BY id DESC",
    [userId]
  );
}

export async function getAllActivePriceWatches(): Promise<PriceWatch[]> {
  return queryAll<PriceWatch>("SELECT * FROM price_watches WHERE active = 1");
}

export async function updatePriceWatchLastPrice(
  id: number,
  lastPrice: number,
  active = true
): Promise<void> {
  await execute("UPDATE price_watches SET last_price = ?, active = ? WHERE id = ?", [
    lastPrice,
    active ? 1 : 0,
    id,
  ]);
}

export async function removePriceWatch(userId: string, titleOrId: string): Promise<number> {
  const numericId = Number(titleOrId);
  if (Number.isInteger(numericId) && numericId > 0) {
    const res = await execute("DELETE FROM price_watches WHERE user_id = ? AND id = ?", [
      userId,
      numericId,
    ]);
    return res.changes;
  }
  const res = await execute(
    "DELETE FROM price_watches WHERE user_id = ? AND LOWER(title) LIKE LOWER(?)",
    [userId, `%${titleOrId.trim()}%`]
  );
  return res.changes;
}

// --- Custom Daily News & Job Digest ---

export async function subscribeNewsTopic(userId: string, topic: string): Promise<NewsSubscription> {
  const cleanTopic = topic.trim();
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO news_subscriptions (user_id, topic, active, created_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(user_id, topic) DO UPDATE SET active = 1`,
    [userId, cleanTopic, now]
  );
  return (await queryOne<NewsSubscription>(
    "SELECT * FROM news_subscriptions WHERE user_id = ? AND topic = ?",
    [userId, cleanTopic]
  ))!;
}

export async function listNewsTopics(userId: string): Promise<NewsSubscription[]> {
  return queryAll<NewsSubscription>(
    "SELECT * FROM news_subscriptions WHERE user_id = ? AND active = 1 ORDER BY id ASC",
    [userId]
  );
}

export async function getAllActiveNewsSubscriptions(): Promise<NewsSubscription[]> {
  return queryAll<NewsSubscription>("SELECT * FROM news_subscriptions WHERE active = 1");
}

export async function unsubscribeNewsTopic(userId: string, topic: string): Promise<number> {
  const res = await execute(
    "DELETE FROM news_subscriptions WHERE user_id = ? AND LOWER(topic) LIKE LOWER(?)",
    [userId, `%${topic.trim()}%`]
  );
  return res.changes;
}

// --- Study & Interview Quiz Coach ---

export async function upsertStudyTopic(
  userId: string,
  topic: string,
  notes: string
): Promise<StudyTopic> {
  const cleanTopic = topic.trim();
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO study_topics (user_id, topic, notes, questions_asked, created_at)
     VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(user_id, topic) DO UPDATE SET notes = excluded.notes`,
    [userId, cleanTopic, notes.trim(), now]
  );
  return (await queryOne<StudyTopic>(
    "SELECT * FROM study_topics WHERE user_id = ? AND topic = ?",
    [userId, cleanTopic]
  ))!;
}

export async function listStudyTopics(userId: string): Promise<StudyTopic[]> {
  return queryAll<StudyTopic>("SELECT * FROM study_topics WHERE user_id = ? ORDER BY id DESC", [
    userId,
  ]);
}

export async function markStudyTopicQuizzed(id: number): Promise<void> {
  await execute(
    "UPDATE study_topics SET questions_asked = questions_asked + 1, last_quizzed_at = ? WHERE id = ?",
    [new Date().toISOString(), id]
  );
}
