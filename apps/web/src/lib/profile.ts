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
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profile"] }),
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
