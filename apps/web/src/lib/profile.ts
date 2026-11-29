import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BasicProfileUpdate, DexaScanDto, DexaScanValues, ProfileDto } from "@trailblazer/shared";
import { api, ApiError } from "./api";

export const PROFILE_SKIP_KEY = "trailblazer.profileOnboardingSkipped";

export function useProfile() {
  return useQuery({
    queryKey: ["profile"],
    queryFn: () => api<ProfileDto>("/profile"),
  });
}

export function useSaveProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: BasicProfileUpdate) =>
      api<ProfileDto>("/profile", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["plan"] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
  });
}

/** Center-crop and compress an avatar photo client-side (512×512 JPEG). */
async function compressAvatar(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    const sx = Math.floor((bitmap.width - side) / 2);
    const sy = Math.floor((bitmap.height - side) / 2);
    const out = Math.min(512, side);
    const canvas = document.createElement("canvas");
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, out, out);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], "avatar.jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export function useUploadAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File): Promise<ProfileDto> => {
      const compressed = await compressAvatar(file);
      const form = new FormData();
      form.append("file", compressed);
      const res = await fetch("/api/profile/avatar", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      if (!res.ok) throw new ApiError(res.status, await res.text());
      return res.json() as Promise<ProfileDto>;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profile"] }),
  });
}

export function useUploadDexa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (file: File): Promise<{ scan: DexaScanDto }> => {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/dexa/upload", {
        method: "POST",
        body: form,
        credentials: "same-origin",
      });
      if (!res.ok) throw new ApiError(res.status, await res.text());
      return res.json() as Promise<{ scan: DexaScanDto }>;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
  });
}

export function useConfirmDexa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, values }: { id: number; values: DexaScanValues }) =>
      api<{ scan: DexaScanDto }>(`/dexa/${id}`, {
        method: "PATCH",
        body: JSON.stringify(values),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
  });
}

export function useCreateManualDexa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: DexaScanValues) =>
      api<{ scan: DexaScanDto }>("/dexa/manual", {
        method: "POST",
        body: JSON.stringify(values),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
  });
}

export function useDeleteDexa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api<{ ok: boolean }>(`/dexa/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
  });
}
