import fs from "node:fs";
import http from "node:http";
import { config, isGoogleConfigured } from "../src/config.js";
import { createOAuthClient, GOOGLE_SCOPES } from "../src/services/googleAuth.js";

async function main(): Promise<void> {
  if (!isGoogleConfigured()) {
    console.error(
      "Error: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env first."
    );
    process.exit(1);
  }

  const oauth2Client = createOAuthClient();
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GOOGLE_SCOPES,
  });

  const redirectUrl = new URL(config.googleRedirectUri);
  const port = Number(redirectUrl.port) || 3000;

  const server = http.createServer(async (req, res) => {
    if (!req.url?.startsWith(redirectUrl.pathname)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const reqUrl = new URL(req.url, config.googleRedirectUri);
    const code = reqUrl.searchParams.get("code");
    if (!code) {
      res.writeHead(400);
      res.end("Missing authorization code.");
      return;
    }

    try {
      const { tokens } = await oauth2Client.getToken(code);
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(config.googleTokensPath, JSON.stringify(tokens, null, 2));

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<h2>Google connected! You can close this tab and return to your terminal.</h2>");
      console.log(`\n[Google OAuth] Tokens saved to ${config.googleTokensPath}`);
      server.close();
      process.exit(0);
    } catch (err) {
      console.error("[Google OAuth] Failed to exchange code:", err);
      res.writeHead(500);
      res.end("Authentication failed. Check terminal logs.");
      server.close();
      process.exit(1);
    }
  });

  server.listen(port, () => {
    console.log("\nOpen this URL in your browser to authorize Gmail & Google Calendar:\n");
    console.log(authUrl);
    console.log(`\nWaiting for callback on ${config.googleRedirectUri} ...`);
  });
}

void main();
