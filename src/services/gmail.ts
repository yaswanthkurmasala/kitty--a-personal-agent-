import { convert as htmlToText } from "html-to-text";
import { google } from "googleapis";
import { getAuthorizedGoogleClient } from "./googleAuth.js";

export interface EmailSummaryInput {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  body: string;
}

function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64").toString("utf8");
}

function extractBody(payload: any): string {
  if (!payload) return "";

  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  if (payload.mimeType === "text/html" && payload.body?.data) {
    const html = decodeBase64Url(payload.body.data);
    return htmlToText(html, {
      wordwrap: false,
      selectors: [
        { selector: "a", options: { ignoreHref: true } },
        { selector: "img", format: "skip" },
      ],
    });
  }

  if (Array.isArray(payload.parts)) {
    // Prefer text/plain part first
    for (const part of payload.parts) {
      if (part.mimeType === "text/plain" && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    for (const part of payload.parts) {
      const nested = extractBody(part);
      if (nested) return nested;
    }
  }

  return "";
}

export async function fetchUnreadEmails(maxResults = 5): Promise<EmailSummaryInput[]> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) return [];

  const gmail = google.gmail({ version: "v1", auth });
  const listRes = await gmail.users.messages.list({
    userId: "me",
    q: "is:unread -category:promotions -category:social",
    maxResults,
  });

  const messageRefs = listRes.data.messages ?? [];
  const results: EmailSummaryInput[] = [];

  for (const ref of messageRefs) {
    if (!ref.id) continue;
    const msgRes = await gmail.users.messages.get({
      userId: "me",
      id: ref.id,
      format: "full",
    });

    const headers = msgRes.data.payload?.headers ?? [];
    const getHeader = (name: string) =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";

    const rawBody = extractBody(msgRes.data.payload) || msgRes.data.snippet || "";
    const cleanBody = rawBody.replace(/\s+/g, " ").trim().slice(0, 3000);

    results.push({
      id: ref.id,
      threadId: msgRes.data.threadId ?? "",
      from: getHeader("From"),
      subject: getHeader("Subject") || "(No Subject)",
      date: getHeader("Date"),
      snippet: msgRes.data.snippet ?? "",
      body: cleanBody,
    });
  }

  return results;
}

export async function searchEmails(query: string, maxResults = 5): Promise<EmailSummaryInput[]> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) {
    throw new Error("Gmail is not connected. Run `npm run auth:google` first.");
  }

  const gmail = google.gmail({ version: "v1", auth });
  const listRes = await gmail.users.messages.list({
    userId: "me",
    q: query,
    maxResults,
  });

  const messageRefs = listRes.data.messages ?? [];
  const results: EmailSummaryInput[] = [];

  for (const ref of messageRefs) {
    if (!ref.id) continue;
    const msgRes = await gmail.users.messages.get({
      userId: "me",
      id: ref.id,
      format: "full",
    });
    const headers = msgRes.data.payload?.headers ?? [];
    const getHeader = (name: string) =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
    const rawBody = extractBody(msgRes.data.payload) || msgRes.data.snippet || "";

    results.push({
      id: ref.id,
      threadId: msgRes.data.threadId ?? "",
      from: getHeader("From"),
      subject: getHeader("Subject") || "(No Subject)",
      date: getHeader("Date"),
      snippet: msgRes.data.snippet ?? "",
      body: rawBody.replace(/\s+/g, " ").trim().slice(0, 2000),
    });
  }

  return results;
}

export async function createGmailDraft(params: {
  to: string;
  subject: string;
  body: string;
  threadId?: string;
}): Promise<string> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) {
    throw new Error("Gmail is not connected. Run `npm run auth:google` first.");
  }

  const gmail = google.gmail({ version: "v1", auth });
  const safeTo = params.to.replace(/[\r\n]+/g, " ").trim();
  const safeSubject = params.subject.replace(/[\r\n]+/g, " ").trim();
  const rawLines = [
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    params.body,
  ];
  const raw = Buffer.from(rawLines.join("\r\n"))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const res = await gmail.users.drafts.create({
    userId: "me",
    requestBody: {
      message: {
        raw,
        threadId: params.threadId,
      },
    },
  });

  return res.data.id ?? "created";
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  body: string;
  threadId?: string;
}): Promise<string> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) {
    throw new Error("Gmail is not connected. Run `npm run auth:google` first.");
  }

  const gmail = google.gmail({ version: "v1", auth });
  const safeTo = params.to.replace(/[\r\n]+/g, " ").trim();
  const safeSubject = params.subject.replace(/[\r\n]+/g, " ").trim();
  const rawLines = [
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    params.body,
  ];
  const raw = Buffer.from(rawLines.join("\r\n"))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const res = await gmail.users.messages.send({
    userId: "me",
    requestBody: {
      raw,
      threadId: params.threadId,
    },
  });

  return res.data.id ?? "sent";
}

export async function markEmailAsRead(gmailId: string): Promise<void> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) throw new Error("Gmail is not connected.");
  const gmail = google.gmail({ version: "v1", auth });
  await gmail.users.messages.modify({
    userId: "me",
    id: gmailId,
    requestBody: { removeLabelIds: ["UNREAD"] },
  });
}

export async function archiveEmail(gmailId: string): Promise<void> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) throw new Error("Gmail is not connected.");
  const gmail = google.gmail({ version: "v1", auth });
  await gmail.users.messages.modify({
    userId: "me",
    id: gmailId,
    requestBody: { removeLabelIds: ["INBOX", "UNREAD"] },
  });
}
