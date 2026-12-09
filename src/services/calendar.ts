import { google } from "googleapis";
import { config } from "../config.js";
import { getAuthorizedGoogleClient } from "./googleAuth.js";

export interface CalendarEventItem {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
}

export async function listUpcomingCalendarEvents(
  timeMinIso: string,
  timeMaxIso: string,
  maxResults = 10
): Promise<CalendarEventItem[]> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) return [];

  const calendar = google.calendar({ version: "v3", auth });
  const res = await calendar.events.list({
    calendarId: "primary",
    timeMin: timeMinIso,
    timeMax: timeMaxIso,
    singleEvents: true,
    orderBy: "startTime",
    maxResults,
  });

  return (res.data.items ?? []).map((item) => ({
    id: item.id ?? "",
    summary: item.summary ?? "(Untitled Event)",
    start: item.start?.dateTime ?? item.start?.date ?? "",
    end: item.end?.dateTime ?? item.end?.date ?? "",
    location: item.location ?? undefined,
    description: item.description ?? undefined,
  }));
}

export async function createCalendarEvent(params: {
  summary: string;
  startIso: string;
  endIso?: string;
  location?: string;
  description?: string;
}): Promise<CalendarEventItem> {
  const auth = getAuthorizedGoogleClient();
  if (!auth) {
    throw new Error("Google Calendar is not connected. Run `npm run auth:google` first.");
  }

  const startDate = new Date(params.startIso);
  if (Number.isNaN(startDate.getTime())) {
    throw new Error(`Invalid calendar event start time: ${params.startIso}`);
  }
  const endDate = params.endIso
    ? new Date(params.endIso)
    : new Date(startDate.getTime() + 60 * 60 * 1000);
  if (Number.isNaN(endDate.getTime())) {
    throw new Error(`Invalid calendar event end time: ${params.endIso}`);
  }

  const calendar = google.calendar({ version: "v3", auth });
  const res = await calendar.events.insert({
    calendarId: "primary",
    requestBody: {
      summary: params.summary,
      location: params.location,
      description: params.description,
      start: {
        dateTime: startDate.toISOString(),
        timeZone: config.timezone,
      },
      end: {
        dateTime: endDate.toISOString(),
        timeZone: config.timezone,
      },
    },
  });

  return {
    id: res.data.id ?? "",
    summary: res.data.summary ?? params.summary,
    start: res.data.start?.dateTime ?? startDate.toISOString(),
    end: res.data.end?.dateTime ?? endDate.toISOString(),
    location: res.data.location ?? undefined,
  };
}
