import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  FoodClarificationTurn,
  FoodEntryCreate,
  FoodEntryDto,
  FoodEntryUpdate,
  FoodEstimateResponseDto,
  FoodPresetsResponseDto,
  FoodTranscribeResponseDto,
  ManualWeight,
  MealType,
  NutritionDayDto,
  NutritionSettings,
} from "@trailblazer/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";

/** Local YYYY-MM-DD date string. */
export function localIsoDate(d = new Date()): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function shiftIsoDate(date: string, deltaDays: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

export function useNutritionDay(date: string) {
  const tzOffsetMin = new Date().getTimezoneOffset();
  return useQuery({
    queryKey: ["nutrition", "day", date],
    queryFn: () =>
      api<NutritionDayDto>(`/nutrition/day?date=${encodeURIComponent(date)}&tzOffsetMin=${tzOffsetMin}`),
    refetchInterval: (q) =>
      q.state.data?.entries.some((e) => e.status === "estimating") ? 2000 : false,
  });
}

export function useSaveNutritionSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: NutritionSettings) =>
      api<{ settings: NutritionSettings }>("/nutrition/settings", {
        method: "PUT",
        body: JSON.stringify(settings),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["nutrition"] }),
  });
}

/** Compress a food photo client-side (max 1024px, JPEG ~0.82) so mobile uploads are fast. */
export async function compressFoodPhoto(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) return file;
    return new File([blob], "meal.jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export interface EstimateFoodParams {
  description: string;
  meal?: MealType;
  photo?: File | null;
  photoKey?: string | null;
  clarifications?: FoodClarificationTurn[];
}

export function useEstimateFood() {
  return useMutation({
    mutationFn: async (params: EstimateFoodParams): Promise<FoodEstimateResponseDto> => {
      const payload = {
        description: params.description,
        meal: params.meal,
        photoKey: params.photoKey ?? null,
        clarifications: params.clarifications ?? [],
      };
      if (params.photo) {
        const compressed = await compressFoodPhoto(params.photo);
        const form = new FormData();
        form.append("payload", JSON.stringify(payload));
        form.append("photo", compressed);
        const res = await fetch("/api/food/estimate", {
          method: "POST",
          body: form,
          credentials: "same-origin",
        });
        if (!res.ok) throw new ApiError(res.status, await res.text());
        return res.json() as Promise<FoodEstimateResponseDto>;
      }
      return api<FoodEstimateResponseDto>("/food/estimate", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
  });
}

export function useFoodPresets(meal?: MealType, q?: string) {
  const params = new URLSearchParams();
  if (meal) params.set("meal", meal);
  if (q?.trim()) params.set("q", q.trim());
  const qs = params.toString();
  return useQuery({
    queryKey: ["food", "presets", meal ?? null, q?.trim() ?? ""],
    queryFn: () => api<FoodPresetsResponseDto>(`/food/presets${qs ? `?${qs}` : ""}`),
  });
}

export function useSaveFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (entry: FoodEntryCreate) =>
      api<{ entry: FoodEntryDto }>("/food/entries", {
        method: "POST",
        body: JSON.stringify(entry),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["food", "presets"] });
    },
  });
}

export function useUpdateFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: FoodEntryUpdate }) =>
      api<{ entry: FoodEntryDto }>(`/food/entries/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["food", "presets"] });
    },
  });
}

export function useDeleteFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<{ ok: boolean }>(`/food/entries/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["food", "presets"] });
    },
  });
}

export interface LogFoodAsyncParams {
  description: string;
  meal?: MealType;
  photo?: File | null;
  eatenAt?: string;
  date?: string;
}

export function useLogFoodAsync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (params: LogFoodAsyncParams): Promise<{ entry: FoodEntryDto }> => {
      const payload = {
        description: params.description,
        meal: params.meal,
        eatenAt: params.eatenAt,
        date: params.date,
      };
      if (params.photo) {
        const compressed = await compressFoodPhoto(params.photo);
        const form = new FormData();
        form.append("payload", JSON.stringify(payload));
        form.append("photo", compressed);
        const res = await fetch("/api/food/log-async", {
          method: "POST",
          body: form,
          credentials: "same-origin",
        });
        if (!res.ok) throw new ApiError(res.status, await res.text());
        return res.json() as Promise<{ entry: FoodEntryDto }>;
      }
      return api<{ entry: FoodEntryDto }>("/food/log-async", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["food", "presets"] });
      qc.invalidateQueries({ queryKey: ["ai", "usage"] });
    },
  });
}

export function useClarifyFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, answers }: { id: number; answers: FoodClarificationTurn[] }) =>
      api<{ entry: FoodEntryDto }>(`/food/entries/${id}/clarify`, {
        method: "POST",
        body: JSON.stringify({ answers }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["ai", "usage"] });
    },
  });
}

export function useRetryFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) =>
      api<{ entry: FoodEntryDto }>(`/food/entries/${id}/retry`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["ai", "usage"] });
    },
  });
}

export function useAcceptFoodEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) =>
      api<{ entry: FoodEntryDto }>(`/food/entries/${id}/accept`, { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["nutrition"] }),
  });
}

export function useLogWeight() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ManualWeight) =>
      api<{ ok: boolean; measuredAt: string }>("/health/weight", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });
}

export function useImportRenphoCsv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (csv: string) =>
      api<{ ok: boolean; imported: number }>("/health/weight/import-csv", {
        method: "POST",
        body: JSON.stringify({ csv }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["nutrition"] });
      qc.invalidateQueries({ queryKey: ["health"] });
    },
  });
}

type SpeechRecognitionResultLike = ArrayLike<{ transcript: string }> & { isFinal?: boolean };

type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { resultIndex?: number; results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};

async function transcribeAudioBlob(blob: Blob): Promise<string> {
  const mime = blob.type || "audio/webm";
  const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
  const form = new FormData();
  form.append("audio", new File([blob], `dictation.${ext}`, { type: mime }));
  const res = await fetch("/api/food/transcribe", {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });
  if (!res.ok) throw new ApiError(res.status, await res.text());
  const data = (await res.json()) as FoodTranscribeResponseDto;
  return data.transcript.trim();
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t));
}

/**
 * Browser/WebView speech-to-text helper:
 * - Uses Web Speech API with live interim results when available.
 * - Falls back to MediaRecorder -> POST /api/food/transcribe (Gemini audio)
 *   on browsers/WebViews where Web Speech API is unavailable.
 */
export function useSpeechDictation(onTranscript: (text: string) => void) {
  const ctor: SpeechRecognitionCtor | undefined =
    typeof window !== "undefined"
      ? ((window as unknown as Record<string, SpeechRecognitionCtor>).SpeechRecognition ??
        (window as unknown as Record<string, SpeechRecognitionCtor>).webkitSpeechRecognition)
      : undefined;

  const canRecord =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";

  // Android WebView exposes webkitSpeechRecognition but fails without prompting for mic permission;
  // getUserMedia triggers BridgeWebChromeClient.onPermissionRequest -> Android system mic dialog.
  const isAndroidWebView =
    typeof navigator !== "undefined" && navigator.userAgent.includes("TrailblazerAndroid");

  const mode: "speech" | "recorder" | "none" =
    isAndroidWebView && canRecord
      ? "recorder"
      : ctor
        ? "speech"
        : canRecord
          ? "recorder"
          : "none";

  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback(() => {
    if (recRef.current) {
      recRef.current.stop();
      recRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setListening(false);
    setInterimText("");
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = pickRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onerror = () => {
        stopStream();
        mediaRecorderRef.current = null;
        setListening(false);
        setError("Could not record audio.");
      };
      recorder.onstop = () => {
        const recordedType = recorder.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: recordedType });
        chunksRef.current = [];
        mediaRecorderRef.current = null;
        stopStream();
        setListening(false);

        if (blob.size === 0) return;
        setTranscribing(true);
        void transcribeAudioBlob(blob)
          .then((text) => {
            if (text) onTranscriptRef.current(text);
            else setError("Didn't catch that — try speaking a bit closer to the mic.");
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : "Audio transcription failed");
          })
          .finally(() => setTranscribing(false));
      };

      recorder.start();
      setListening(true);
    } catch (err) {
      stopStream();
      const denied = err instanceof DOMException && err.name === "NotAllowedError";
      setError(
        denied
          ? "Microphone permission denied — allow microphone access in system settings."
          : "Voice recording unavailable here.",
      );
      setListening(false);
    }
  }, [stopStream]);

  const toggle = useCallback(() => {
    if (mode === "none" || transcribing) return;
    if (listening) {
      stop();
      return;
    }
    setError(null);
    setInterimText("");

    if (mode === "speech" && ctor) {
      try {
        const rec = new ctor();
        rec.lang = navigator.language || "en-US";
        rec.continuous = false;
        rec.interimResults = true;
        rec.onresult = (ev) => {
          const finals: string[] = [];
          const interims: string[] = [];
          const startIdx = ev.resultIndex ?? 0;
          for (let i = startIdx; i < ev.results.length; i++) {
            const item = ev.results[i];
            const t = item?.[0]?.transcript?.trim();
            if (!t) continue;
            if (item?.isFinal) finals.push(t);
            else interims.push(t);
          }
          setInterimText(interims.join(" "));
          if (finals.length) {
            onTranscriptRef.current(finals.join(" "));
          }
        };
        rec.onerror = (ev) => {
          recRef.current = null;
          setInterimText("");
          if (
            canRecord &&
            (ev.error === "not-allowed" || ev.error === "service-not-allowed" || ev.error === "audio-capture")
          ) {
            void startRecording();
            return;
          }
          setError(ev.error === "not-allowed" ? "Microphone permission denied" : `Voice error: ${ev.error}`);
          setListening(false);
        };
        rec.onend = () => {
          recRef.current = null;
          setListening(false);
          setInterimText("");
        };
        recRef.current = rec;
        rec.start();
        setListening(true);
      } catch {
        if (canRecord) {
          void startRecording();
          return;
        }
        setError("Voice dictation unavailable here — you can use your keyboard mic.");
        setListening(false);
      }
      return;
    }

    void startRecording();
  }, [canRecord, ctor, listening, mode, startRecording, stop, transcribing]);

  useEffect(
    () => () => {
      recRef.current?.stop();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
      stopStream();
    },
    [stopStream],
  );

  return { supported: mode !== "none", mode, listening, transcribing, interimText, error, toggle };
}
