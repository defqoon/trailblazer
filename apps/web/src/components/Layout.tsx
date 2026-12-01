import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { isNativeApp } from "../lib/healthConnect";
import { PROFILE_SKIP_KEY, useProfile } from "../lib/profile";

const tabs = [
  { to: "/", label: "Today", icon: "☀" },
  { to: "/plan", label: "Plan", icon: "▤" },
  { to: "/food", label: "Food", icon: "◍" },
  { to: "/profile", label: "Profile", icon: "◉" },
  { to: "/trends", label: "Trends", icon: "↗" },
];

export function Layout() {
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const profile = useProfile();

  // First-time / incomplete profile prompt: route once to Profile onboarding (unless skipped this session).
  useEffect(() => {
    if (!profile.data || profile.data.completed) return;
    if (location.pathname.startsWith("/profile")) return;
    try {
      if (sessionStorage.getItem(PROFILE_SKIP_KEY) === "1") return;
    } catch {
      /* ignore */
    }
    navigate("/profile?onboarding=1", { replace: true });
  }, [profile.data, location.pathname, navigate]);

  // In the Android app: quietly sync Health Connect on open and when returning to foreground (at most every 15 min).
  useEffect(() => {
    if (!isNativeApp()) return;
    const run = () => {
      import("../lib/healthConnect")
        .then((m) => m.autoSync())
        .then((r) => {
          if (r) {
            qc.invalidateQueries({ queryKey: ["health"] });
            qc.invalidateQueries({ queryKey: ["nutrition"] });
          }
        })
        .catch((e) => console.warn("Health Connect auto-sync failed", e));
    };
    run();
    const onVisibility = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [qc]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col">
      <header className="flex items-center justify-between px-4 pt-4 pb-2">
        <span className="text-lg font-semibold tracking-tight text-pine dark:text-emerald-200">
          Trailblazer
        </span>
        <div className="flex items-center gap-3">
          <NavLink
            to="/chat"
            className={({ isActive }) =>
              `inline-flex min-h-8 items-center gap-1 rounded-full border px-3 text-xs font-medium transition ${
                isActive
                  ? "border-pine bg-pine text-white"
                  : "border-pine/30 bg-pine/5 text-pine hover:bg-pine/10"
              }`
            }
          >
            <span aria-hidden>💬</span> Coach
          </NavLink>
          <NavLink to="/settings" className="text-sm text-rock" aria-label="Settings">
            Settings
          </NavLink>
        </div>
      </header>
      <main className="flex-1 px-4 pb-24">
        <Outlet />
      </main>
      <nav className="fixed inset-x-0 bottom-0 border-t border-black/10 bg-sand/95 backdrop-blur dark:border-white/10 dark:bg-neutral-950/95">
        <ul className="mx-auto grid max-w-2xl grid-cols-5 pb-[env(safe-area-inset-bottom)]">
          {tabs.map((t) => (
            <li key={t.to}>
              <NavLink
                to={t.to}
                end={t.to === "/"}
                className={({ isActive }) =>
                  `flex flex-col items-center gap-0.5 py-2 text-xs ${
                    isActive ? "text-pine font-semibold dark:text-emerald-200" : "text-rock"
                  }`
                }
              >
                <span aria-hidden className="text-lg leading-none">
                  {t.icon}
                </span>
                {t.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
