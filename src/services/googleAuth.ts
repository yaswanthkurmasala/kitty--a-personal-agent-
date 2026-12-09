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

export function getAuthorizedGoogleClient() {
  if (!isGoogleConfigured()) {
    return null;
  }

  let tokens: Record<string, unknown> | null = null;
  try {
    if (process.env.GOOGLE_TOKENS_JSON) {
      tokens = JSON.parse(process.env.GOOGLE_TOKENS_JSON);
    } else if (fs.existsSync(config.googleTokensPath)) {
      tokens = JSON.parse(fs.readFileSync(config.googleTokensPath, "utf8"));
    }
  } catch (err) {
    console.warn("[GoogleAuth] Failed to parse Google OAuth tokens:", err);
    return null;
  }

  if (!tokens) {
    return null;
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
