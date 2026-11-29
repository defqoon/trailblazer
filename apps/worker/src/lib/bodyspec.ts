export interface ParsedBodySpecScan {
  scanDate: string;
  sourceUrl: string;
  fatMassKg: number | null;
  leanMassKg: number | null;
  boneMassKg: number | null;
  weightKg: number | null;
  totalFatPct: number | null;
  visceralFatG: number | null;
  boneDensityTScore: number | null;
  bmrKcal: number | null;
  regions: Record<string, unknown> | null;
  extracted: Record<string, unknown>;
}

const BODYSPEC_GRAPHQL_URL = "https://www.bodyspec.com/graphql";
const LB_TO_G = 453.59237;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Extract the 32-char hex share/cache ID from a BodySpec shared DEXA URL
 * (e.g. https://www.bodyspec.com/shared-dexa/68ecc7009d7a4c138927b40ba1b8ddfc) or a bare ID.
 */
export function extractBodySpecCacheId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[0-9a-f]{32}$/i.test(trimmed)) return trimmed.toLowerCase();
  try {
    const u = new URL(trimmed);
    if (!u.hostname.endsWith("bodyspec.com")) return null;
    const m = u.pathname.match(/\/(?:shared-dexa|report-dexa|iframe-dexa|appview-dexa)\/([0-9a-f]{32})/i);
    return m?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

/**
 * Parse BodySpec's RMR_ESTIMATE string, e.g.:
 * "HTW_FFM#2151#CNH_FFM#2110#DLZ_HWG#1971#MSJ_FFM#1855"
 * Selects Cunningham (CNH_FFM) as primary RMR, falling back to mean if absent.
 */
export function parseBodySpecRmr(raw: string): { cunninghamKcal: number | null; all: Record<string, number> } {
  const tokens = raw.split("#").filter(Boolean);
  const all: Record<string, number> = {};
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const key = tokens[i]!;
    const val = Number(tokens[i + 1]);
    if (Number.isFinite(val) && val >= 800 && val <= 4500) {
      all[key] = Math.round(val);
    }
  }
  const values = Object.values(all);
  const cunninghamKcal =
    all.CNH_FFM ?? (values.length ? Math.round(values.reduce((s, n) => s + n, 0) / values.length) : null);
  return { cunninghamKcal, all };
}

const BODYSPEC_QUERY = `query ($cache: ID!) {
  reports {
    dexa(cache: $cache) {
      id
      error
      summary {
        start {
          full: time(fmt: "2006-01-02")
        }
        fat: fatGrams
        lean: leanGrams
        bone: boneGrams
      }
      sections {
        metric
        results {
          start {
            date
          }
          age
          value
          parse: string
          percentile
        }
      }
    }
  }
}`;

interface BodySpecGraphQLResponse {
  data?: {
    reports?: {
      dexa?: {
        id?: string;
        error?: string | null;
        summary?: Array<{
          start?: { full?: string };
          fat?: number;
          lean?: number;
          bone?: number;
        }>;
        sections?: Array<{
          metric?: string;
          results?: Array<{
            start?: { date?: string };
            age?: number;
            value?: number;
            parse?: string;
            percentile?: number;
          }>;
        }>;
      } | null;
    };
  };
  errors?: Array<{ message?: string }>;
}

export async function fetchBodySpecReport(
  cacheId: string,
  fetchFn: typeof fetch = fetch,
): Promise<ParsedBodySpecScan[]> {
  const res = await fetchFn(BODYSPEC_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Trailblazer/1.0",
    },
    body: JSON.stringify({
      query: BODYSPEC_QUERY,
      variables: { cache: cacheId },
    }),
  });

  if (!res.ok) {
    throw new Error(`BodySpec returned HTTP ${res.status}`);
  }

  const json = (await res.json()) as BodySpecGraphQLResponse;
  if (json.errors?.length) {
    throw new Error(`BodySpec GraphQL error: ${json.errors[0]?.message ?? "unknown"}`);
  }

  const dexa = json.data?.reports?.dexa;
  if (!dexa || dexa.error) {
    throw new Error(dexa?.error || "BodySpec shared report not found or not public.");
  }

  const sourceUrl = `https://www.bodyspec.com/shared-dexa/${cacheId}`;
  const byDate = new Map<string, ParsedBodySpecScan>();

  const ensureScan = (date: string): ParsedBodySpecScan => {
    let scan = byDate.get(date);
    if (!scan) {
      scan = {
        scanDate: date,
        sourceUrl,
        fatMassKg: null,
        leanMassKg: null,
        boneMassKg: null,
        weightKg: null,
        totalFatPct: null,
        visceralFatG: null,
        boneDensityTScore: null,
        bmrKcal: null,
        regions: null,
        extracted: { provider: "bodyspec", cacheId },
      };
      byDate.set(date, scan);
    }
    return scan;
  };

  for (const s of dexa.summary ?? []) {
    const date = s.start?.full;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const scan = ensureScan(date);
    const fatKg = typeof s.fat === "number" && s.fat >= 0 ? round2(s.fat / 1000) : null;
    const leanKg = typeof s.lean === "number" && s.lean > 0 ? round2(s.lean / 1000) : null;
    const boneKg = typeof s.bone === "number" && s.bone > 0 ? round2(s.bone / 1000) : null;
    scan.fatMassKg = fatKg;
    scan.leanMassKg = leanKg;
    scan.boneMassKg = boneKg;
    if (fatKg != null && leanKg != null) {
      scan.weightKg = round1(fatKg + leanKg + (boneKg ?? 0));
    }
  }

  for (const sec of dexa.sections ?? []) {
    const metric = sec.metric ?? "";
    for (const r of sec.results ?? []) {
      const date = r.start?.date;
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const scan = ensureScan(date);

      if (metric === "BODY_FAT_PCT" && typeof r.value === "number" && r.value > 0) {
        scan.totalFatPct = round1(r.value);
      } else if (metric === "VAT_MASS" && typeof r.value === "number" && r.value >= 0) {
        // BodySpec reports VAT_MASS in lbs
        scan.visceralFatG = Math.round(r.value * LB_TO_G);
      } else if (metric === "BONE_DENSITY" && typeof r.value === "number" && r.value > 0) {
        scan.extracted.bmdGCm2 = round2(r.value);
        if (typeof r.percentile === "number" && r.percentile >= 0 && r.percentile <= 100) {
          scan.extracted.bmdPercentile = r.percentile;
        }
      } else if (metric === "RMR_ESTIMATE" && typeof r.parse === "string" && r.parse) {
        const { cunninghamKcal, all } = parseBodySpecRmr(r.parse);
        scan.bmrKcal = cunninghamKcal;
        scan.extracted.rmrFormulas = all;
        scan.extracted.rmrFormulaUsed = "CNH_FFM";
      } else if (metric === "REGIONAL_COMP" && typeof r.parse === "string" && r.parse) {
        try {
          scan.regions = { ...(scan.regions ?? {}), regional: JSON.parse(r.parse) };
        } catch {
          /* ignore malformed JSON */
        }
      } else if (metric === "SYMMETRY_COMP" && typeof r.parse === "string" && r.parse) {
        try {
          scan.regions = { ...(scan.regions ?? {}), symmetry: JSON.parse(r.parse) };
        } catch {
          /* ignore malformed JSON */
        }
      } else if (metric === "LEAN_MASS_INDEX" && typeof r.value === "number" && r.value > 0) {
        scan.extracted.leanMassIndex = round2(r.value);
      } else if (metric === "ALMI" && typeof r.value === "number" && r.value > 0) {
        scan.extracted.almi = round2(r.value);
      }
    }
  }

  const scans = [...byDate.values()].sort((a, b) => b.scanDate.localeCompare(a.scanDate));
  if (scans.length === 0) {
    throw new Error("No DEXA scan data found in that BodySpec link.");
  }
  return scans;
}
