import { Capacitor } from "@capacitor/core";
import type { NutritionSettings } from "@trailblazer/shared";

interface LocalNotificationsPlugin {
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
  createChannel?(channel: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    visibility?: number;
  }): Promise<void>;
  schedule(opts: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      channelId?: string;
      schedule?: { at?: Date; on?: { weekday: number; hour: number; minute: number }; repeats?: boolean };
    }>;
  }): Promise<void>;
  cancel(opts: { notifications: Array<{ id: number }> }): Promise<void>;
}

const CALORIE_ALERT_ID = 4101;
const WEIGH_IN_REMINDER_ID = 4102;
const TEST_NOTIFICATION_ID = 4103;
const CALORIE_CHANNEL_ID = "calorie-alerts";
const ALERT_SENT_PREFIX = "trailblazer.calorieAlert.";
let channelReady = false;

function plugin(): LocalNotificationsPlugin | null {
  if (!Capacitor.isNativePlatform()) return null;
  const plugins = (window as unknown as { Capacitor?: { Plugins?: { LocalNotifications?: LocalNotificationsPlugin } } })
    .Capacitor?.Plugins;
  return plugins?.LocalNotifications ?? null;
}

async function ensureAndroidChannel(p: LocalNotificationsPlugin): Promise<void> {
  if (channelReady || typeof p.createChannel !== "function") return;
  try {
    await p.createChannel({
      id: CALORIE_CHANNEL_ID,
      name: "Calorie Alerts",
      description: "Alerts when approaching or reaching your daily calorie target",
      importance: 4, // IMPORTANCE_HIGH for heads-up banner
      visibility: 1, // VISIBILITY_PUBLIC
    });
    channelReady = true;
  } catch {
    /* ignore on platforms without channels */
  }
}

async function deliverNotification(id: number, title: string, body: string): Promise<boolean> {
  const p = plugin();
  if (p) {
    try {
      const perm = await p.checkPermissions();
      if (perm.display !== "granted") return false;
      await ensureAndroidChannel(p);
      // Omit `schedule` so Capacitor delivers immediately via NotificationManager without AlarmManager.
      await p.schedule({
        notifications: [{ id, title, body, channelId: CALORIE_CHANNEL_ID }],
      });
      return true;
    } catch {
      return false;
    }
  }

  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.ready;
        if (typeof reg.showNotification === "function") {
          await reg.showNotification(title, { body, tag: `trailblazer-${id}` });
          return true;
        }
      }
    } catch {
      /* fall through to direct Notification constructor */
    }
    try {
      new Notification(title, { body });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function notificationPermission(): Promise<"granted" | "denied" | "prompt" | "unsupported"> {
  const p = plugin();
  if (p) {
    try {
      const res = await p.checkPermissions();
      return res.display === "granted" ? "granted" : res.display === "denied" ? "denied" : "prompt";
    } catch {
      return "unsupported";
    }
  }
  if (typeof Notification !== "undefined") {
    return Notification.permission === "default" ? "prompt" : Notification.permission;
  }
  return "unsupported";
}

export async function requestNotificationPermission(): Promise<boolean> {
  const p = plugin();
  if (p) {
    try {
      const res = await p.requestPermissions();
      return res.display === "granted";
    } catch {
      return false;
    }
  }
  if (typeof Notification !== "undefined") {
    const res = await Notification.requestPermission();
    return res === "granted";
  }
  return false;
}

/**
 * Fire a once-per-day notification when approaching or exceeding today's calorie budget.
 * Uses native Android LocalNotifications in Capacitor, or Web Notification API if granted.
 */
export async function maybeNotifyCalorieLimit(params: {
  date: string;
  remainingKcal: number;
  alertTriggered: boolean;
  enabled: boolean;
}): Promise<void> {
  if (!params.enabled || !params.alertTriggered) return;
  const key = `${ALERT_SENT_PREFIX}${params.date}`;
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    return;
  }

  const title =
    params.remainingKcal < 0
      ? "Daily calorie budget reached"
      : `${Math.round(params.remainingKcal)} kcal left for today`;
  const body =
    params.remainingKcal < 0
      ? "You're slightly over today's target — keep evening snacks light and reset tomorrow."
      : "You're close to today's calorie target. Good moment to pause snacking or pick something light.";

  const sent = await deliverNotification(CALORIE_ALERT_ID, title, body);
  if (sent) {
    try {
      localStorage.setItem(key, "1");
    } catch {
      /* ignore storage errors */
    }
  }
}

export async function sendTestCalorieNotification(): Promise<boolean> {
  const perm = await notificationPermission();
  if (perm !== "granted") {
    const ok = await requestNotificationPermission();
    if (!ok) return false;
  }
  return deliverNotification(
    TEST_NOTIFICATION_ID,
    "Calorie alerts are enabled",
    "Trailblazer will notify you when you get close to your daily calorie target.",
  );
}

/**
 * Schedule or cancel the gentle weekly weigh-in reminder on Android.
 * Capacitor weekday uses 1 = Sunday … 7 = Saturday; our schema uses 0 = Monday … 6 = Sunday.
 */
export async function syncWeeklyWeighInReminder(settings: NutritionSettings): Promise<void> {
  const p = plugin();
  if (!p) return;
  try {
    await p.cancel({ notifications: [{ id: WEIGH_IN_REMINDER_ID }] });
    if (!settings.weighInReminderEnabled) return;
    const perm = await p.checkPermissions();
    if (perm.display !== "granted") return;

    const [hourStr, minStr] = settings.weighInReminderTime.split(":");
    const hour = Number(hourStr) || 8;
    const minute = Number(minStr) || 30;
    // Map 0=Mon..5=Sat,6=Sun -> Capacitor 1=Sun,2=Mon..7=Sat
    const capWeekday = settings.weighInReminderDay === 6 ? 1 : settings.weighInReminderDay + 2;

    await p.schedule({
      notifications: [
        {
          id: WEIGH_IN_REMINDER_ID,
          title: "Weekly weigh-in check",
          body: "Quick morning weigh-in to keep your weekly trend accurate — no daily stress.",
          schedule: { on: { weekday: capWeekday, hour, minute }, repeats: true },
        },
      ],
    });
  } catch {
    /* ignore native scheduling errors */
  }
}
