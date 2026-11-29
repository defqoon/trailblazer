import { dexaScanValuesSchema, type DexaScanValues } from "@trailblazer/shared";
import type { Env } from "../env";
import { AiNotConfiguredError } from "./foodAi";

export interface ExtractedDexaResult {
  values: DexaScanValues;
  raw: Record<string, unknown>;
}

const DEXA_RESPONSE_SCHEMA = {
  type: "OBJECT",
  required: ["scanDate"],
  properties: {
    scanDate: { type: "STRING", description: "Scan date in YYYY-MM-DD format" },
    totalFatPct: { type: "NUMBER", nullable: true, description: "Total body fat percentage (0-70)" },
    fatMassKg: { type: "NUMBER", nullable: true, description: "Total fat mass in kg (convert from g or lbs if needed)" },
    leanMassKg: { type: "NUMBER", nullable: true, description: "Total lean tissue mass in kg (convert from g or lbs if needed)" },
    boneMassKg: { type: "NUMBER", nullable: true, description: "Total bone mineral content (BMC) in kg (convert from g or lbs if needed)" },
    visceralFatG: { type: "NUMBER", nullable: true, description: "Visceral adipose tissue (VAT) mass in grams" },
    boneDensityTScore: { type: "NUMBER", nullable: true, description: "Total body BMD T-score" },
    bmrKcal: { type: "NUMBER", nullable: true, description: "Resting Metabolic Rate (RMR / BMR) in kcal/day if printed on the report" },
  },
};

const SYSTEM_PROMPT = `You are extracting body composition metrics from a DEXA scan report (PDF or photo).
- Always convert masses to kilograms (e.g. if the report shows grams like 58420 g, return 58.42; if pounds, multiply by 0.45359237).
- Keep visceralFatG in grams (if shown in kg, multiply by 1000).
- Return null for any field not clearly present on the report — never guess or fabricate values.
- For scanDate, extract the scan/exam date in YYYY-MM-DD format (if missing, return today's date).`;

function numOrNull(v: unknown, min: number, max: number): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

export async function extractDexaWithGemini(
  env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODEL">,
  fileBase64: string,
  mimeType: string,
  fetchFn: typeof fetch = fetch,
): Promise<ExtractedDexaResult> {
  if (!env.GEMINI_API_KEY) throw new AiNotConfiguredError();
  const model = env.GEMINI_MODEL || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: "user",
          parts: [
            { text: "Extract all available DEXA scan body composition metrics from this document." },
            { inline_data: { mime_type: mimeType, data: fileBase64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: DEXA_RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gemini DEXA extraction error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!jsonText) throw new Error("Gemini returned an empty response for DEXA extraction");
  const raw = JSON.parse(jsonText) as Record<string, unknown>;

  const today = new Date().toISOString().slice(0, 10);
  const scanDate =
    typeof raw.scanDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.scanDate) ? raw.scanDate : today;

  const values = dexaScanValuesSchema.parse({
    scanDate,
    totalFatPct: numOrNull(raw.totalFatPct, 2, 70),
    fatMassKg: numOrNull(raw.fatMassKg, 0, 150),
    leanMassKg: numOrNull(raw.leanMassKg, 15, 150),
    boneMassKg: numOrNull(raw.boneMassKg, 0.5, 15),
    visceralFatG: numOrNull(raw.visceralFatG, 0, 10000),
    boneDensityTScore: numOrNull(raw.boneDensityTScore, -6, 6),
    bmrKcal: numOrNull(raw.bmrKcal, 800, 4500),
  });

  return { values, raw };
}
