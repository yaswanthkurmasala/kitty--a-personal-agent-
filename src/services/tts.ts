import { GoogleGenAI } from "@google/genai";
import { config } from "../config.js";

let aiClient: GoogleGenAI | null = null;

function getAi(): GoogleGenAI {
  if (!aiClient) {
    aiClient = new GoogleGenAI({ apiKey: config.geminiApiKey });
  }
  return aiClient;
}

function wrapPcmAsWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitDepth = 16): Buffer {
  const byteRate = (sampleRate * channels * bitDepth) / 8;
  const blockAlign = (channels * bitDepth) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export async function synthesizeVoiceReply(text: string): Promise<Buffer | null> {
  if (!text.trim()) return null;

  try {
    const ai = getAi();
    const cleanText = text.replace(/[*_`#]/g, "").slice(0, 1200);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("TTS request timed out after 20s")), 20_000);
    });
    const res = await Promise.race([
      ai.models.generateContent({
        model: "gemini-2.5-flash-preview-tts",
        contents: cleanText,
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: "Aoede",
              },
            },
          },
        },
      }),
      timeoutPromise,
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    const parts = res.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      const inline = (part as { inlineData?: { data?: string; mimeType?: string } }).inlineData;
      if (inline?.data) {
        const raw = Buffer.from(inline.data, "base64");
        if (inline.mimeType?.includes("wav") || inline.mimeType?.includes("ogg")) {
          return raw;
        }
        return wrapPcmAsWav(raw);
      }
    }
    return null;
  } catch (err) {
    console.warn("[TTS] Voice synthesis skipped/failed, falling back to text:", err);
    return null;
  }
}
