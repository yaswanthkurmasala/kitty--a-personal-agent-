import { config } from "../config.js";

export interface WeatherForecast {
  city: string;
  currentTempC: number;
  maxTempC: number;
  minTempC: number;
  rainChancePct: number;
  summary: string;
}

function describeWeatherCode(code: number): string {
  if (code === 0) return "Clear sky";
  if (code <= 3) return "Partly cloudy";
  if (code <= 48) return "Foggy";
  if (code <= 67) return "Rainy";
  if (code <= 77) return "Snowy";
  if (code <= 82) return "Rain showers";
  if (code >= 95) return "Thunderstorms";
  return "Cloudy";
}

export async function getWeatherForCity(
  cityInput?: string,
  coords?: { latitude: number; longitude: number; label?: string }
): Promise<WeatherForecast | null> {
  const city = (cityInput || config.weatherCity || "Hyderabad").trim();

  try {
    let latitude: number;
    let longitude: number;
    let placeName: string;

    if (coords) {
      latitude = coords.latitude;
      longitude = coords.longitude;
      placeName = coords.label || "Your Location";
    } else {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
      const geoRes = await fetch(geoUrl, { signal: AbortSignal.timeout(8000) });
      if (!geoRes.ok) return null;
      const geoJson = (await geoRes.json()) as {
        results?: Array<{ name: string; latitude: number; longitude: number }>;
      };
      const place = geoJson.results?.[0];
      if (!place) return null;
      latitude = place.latitude;
      longitude = place.longitude;
      placeName = place.name;
    }

    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
      `&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=${encodeURIComponent(config.timezone)}&forecast_days=1`;
    const wRes = await fetch(forecastUrl, { signal: AbortSignal.timeout(8000) });
    if (!wRes.ok) return null;
    const wJson = (await wRes.json()) as {
      current?: { temperature_2m?: number; weather_code?: number };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };

    const currentTempC = Math.round(wJson.current?.temperature_2m ?? 0);
    const maxTempC = Math.round(wJson.daily?.temperature_2m_max?.[0] ?? currentTempC);
    const minTempC = Math.round(wJson.daily?.temperature_2m_min?.[0] ?? currentTempC);
    const rainChancePct = Math.round(wJson.daily?.precipitation_probability_max?.[0] ?? 0);
    const desc = describeWeatherCode(wJson.current?.weather_code ?? 0);

    return {
      city: placeName,
      currentTempC,
      maxTempC,
      minTempC,
      rainChancePct,
      summary: `${placeName}: ${desc}, ${currentTempC}°C (High ${maxTempC}°C / Low ${minTempC}°C, Rain ${rainChancePct}%)`,
    };
  } catch (err) {
    console.warn("[Weather] Failed to fetch weather:", err);
    return null;
  }
}
