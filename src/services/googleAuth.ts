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
  if (!fs.existsSync(config.googleTokensPath)) {
    return null;
  }

  const client = createOAuthClient();
  const tokens = JSON.parse(fs.readFileSync(config.googleTokensPath, "utf8"));
  client.setCredentials(tokens);

  client.on("tokens", (newTokens) => {
    const merged = { ...tokens, ...newTokens };
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(config.googleTokensPath, JSON.stringify(merged, null, 2));
  });

  return client;
}
