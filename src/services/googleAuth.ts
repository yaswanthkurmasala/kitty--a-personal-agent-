import fs from "node:fs";
import { google } from "googleapis";
import { config, isGoogleConfigured } from "../config.js";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
];

export function createOAuthClient() {
  return new google.auth.OAuth2(
    config.googleClientId,
    config.googleClientSecret,
    config.googleRedirectUri
  );
}

let googleAuthPausedUntil = 0;
let lastTokenSnapshot = "";

export function isGoogleInvalidGrantError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid_grant|unauthorized_client|token has been expired or revoked/i.test(msg);
}

export function isGoogleAuthPaused(): boolean {
  return Date.now() < googleAuthPausedUntil;
}

export function markGoogleAuthPaused(hours = 12): void {
  const until = Date.now() + hours * 60 * 60 * 1000;
  if (until > googleAuthPausedUntil) {
    googleAuthPausedUntil = until;
    console.warn(
      `[GoogleAuth] Paused background Google sync for ${hours}h due to expired/revoked OAuth token (invalid_grant).`
    );
  }
}

export function getAuthorizedGoogleClient() {
  if (!isGoogleConfigured()) {
    return null;
  }

  let rawTokens = "";
  let tokens: Record<string, unknown> | null = null;
  try {
    if (process.env.GOOGLE_TOKENS_JSON) {
      rawTokens = process.env.GOOGLE_TOKENS_JSON;
      tokens = JSON.parse(rawTokens);
    } else if (fs.existsSync(config.googleTokensPath)) {
      rawTokens = fs.readFileSync(config.googleTokensPath, "utf8");
      tokens = JSON.parse(rawTokens);
    }
  } catch (err) {
    console.warn("[GoogleAuth] Failed to parse Google OAuth tokens:", err);
    return null;
  }

  if (!tokens) {
    return null;
  }

  // Auto-resume if tokens were refreshed/updated on disk
  if (rawTokens && rawTokens !== lastTokenSnapshot) {
    lastTokenSnapshot = rawTokens;
    googleAuthPausedUntil = 0;
  }

  const client = createOAuthClient();
  client.setCredentials(tokens);

  client.on("tokens", (newTokens) => {
    const merged = { ...tokens, ...newTokens };
    if (!process.env.GOOGLE_TOKENS_JSON) {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(config.googleTokensPath, JSON.stringify(merged, null, 2));
    }
  });

  return client;
}
