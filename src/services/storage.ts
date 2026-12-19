import { Preferences } from '@capacitor/preferences';
import {
  DEFAULT_SETTINGS,
  DAILY_LIMIT_OPTIONS,
  type AppSettings,
  type DailyLimitOption,
  type LanguageMode,
  type UsageStats,
} from '../types';

const API_KEY_STORAGE_KEY = 'toddler_vision_gemini_api_key';
const SETTINGS_STORAGE_KEY = 'toddler_vision_settings';
const USAGE_STORAGE_KEY = 'toddler_vision_usage_daily';

// In-memory fallback when localStorage is unavailable (never holds images)
let memoryUsageFallback: UsageStats | null = null;
let memoryKeyFallback = '';
let memorySettingsFallback: AppSettings = { ...DEFAULT_SETTINGS };

export function getLocalDateStamp(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function emptyUsage(date = getLocalDateStamp()): UsageStats {
  return {
    date,
    cloudCalls: 0,
    localModelHits: 0,
    cacheHits: 0,
  };
}

function safeLocalStorageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeLocalStorageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function safeLocalStorageRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage restrictions
  }
}

function sanitizeSettings(raw: Partial<AppSettings> | null | undefined): AppSettings {
  const mode = raw?.mode === 'offline' ? 'offline' : 'hybrid';
  const dailyLimit: DailyLimitOption = DAILY_LIMIT_OPTIONS.includes(
    raw?.dailyLimit as DailyLimitOption,
  )
    ? (raw!.dailyLimit as DailyLimitOption)
    : DEFAULT_SETTINGS.dailyLimit;
  const languageMode: LanguageMode =
    raw?.languageMode === 'ar' || raw?.languageMode === 'en' ? raw.languageMode : 'ar-en';
  const scanMode = raw?.scanMode === 'manual' ? 'manual' : 'auto';
  return { mode, dailyLimit, languageMode, scanMode };
}

export async function loadApiKey(): Promise<string> {
  try {
    const { value } = await Preferences.get({ key: API_KEY_STORAGE_KEY });
    if (typeof value === 'string') {
      const trimmed = value.trim();
      memoryKeyFallback = trimmed;
      return trimmed;
    }
  } catch {
    // Fall through to localStorage fallback
  }
  const fallback = safeLocalStorageGet(API_KEY_STORAGE_KEY);
  const trimmed = fallback ? fallback.trim() : memoryKeyFallback;
  memoryKeyFallback = trimmed;
  return trimmed;
}

export async function saveApiKey(rawKey: string): Promise<string> {
  const trimmed = rawKey.trim();
  memoryKeyFallback = trimmed;
  try {
    if (trimmed) {
      await Preferences.set({ key: API_KEY_STORAGE_KEY, value: trimmed });
    } else {
      await Preferences.remove({ key: API_KEY_STORAGE_KEY });
    }
  } catch {
    if (trimmed) {
      safeLocalStorageSet(API_KEY_STORAGE_KEY, trimmed);
    } else {
      safeLocalStorageRemove(API_KEY_STORAGE_KEY);
    }
  }
  return trimmed;
}

export async function clearApiKey(): Promise<void> {
  memoryKeyFallback = '';
  try {
    await Preferences.remove({ key: API_KEY_STORAGE_KEY });
  } catch {
    // Fall through to ensure localStorage fallback is cleared too
  }
  safeLocalStorageRemove(API_KEY_STORAGE_KEY);
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const { value } = await Preferences.get({ key: SETTINGS_STORAGE_KEY });
    if (value) {
      const parsed = sanitizeSettings(JSON.parse(value) as Partial<AppSettings>);
      memorySettingsFallback = parsed;
      return parsed;
    }
  } catch {
    // Fall through to localStorage fallback
  }
  const fallback = safeLocalStorageGet(SETTINGS_STORAGE_KEY);
  if (fallback) {
    try {
      const parsed = sanitizeSettings(JSON.parse(fallback) as Partial<AppSettings>);
      memorySettingsFallback = parsed;
      return parsed;
    } catch {
      // Ignore malformed stored settings
    }
  }
  return { ...memorySettingsFallback };
}

export async function saveSettings(next: AppSettings): Promise<AppSettings> {
  const clean = sanitizeSettings(next);
  memorySettingsFallback = clean;
  const serialized = JSON.stringify(clean);
  try {
    await Preferences.set({ key: SETTINGS_STORAGE_KEY, value: serialized });
  } catch {
    safeLocalStorageSet(SETTINGS_STORAGE_KEY, serialized);
  }
  return clean;
}

export function getTodayUsage(): UsageStats {
  const today = getLocalDateStamp();
  const raw = safeLocalStorageGet(USAGE_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<UsageStats>;
      if (parsed.date === today) {
        const stats: UsageStats = {
          date: today,
          cloudCalls: Math.max(0, Number(parsed.cloudCalls) || 0),
          localModelHits: Math.max(0, Number(parsed.localModelHits) || 0),
          cacheHits: Math.max(0, Number(parsed.cacheHits) || 0),
        };
        memoryUsageFallback = stats;
        return stats;
      }
    } catch {
      // Reset malformed stats cleanly
    }
  }
  if (memoryUsageFallback && memoryUsageFallback.date === today) {
    return { ...memoryUsageFallback };
  }
  const fresh = emptyUsage(today);
  memoryUsageFallback = fresh;
  safeLocalStorageSet(USAGE_STORAGE_KEY, JSON.stringify(fresh));
  return fresh;
}

function persistUsage(stats: UsageStats): UsageStats {
  memoryUsageFallback = stats;
  safeLocalStorageSet(USAGE_STORAGE_KEY, JSON.stringify(stats));
  return stats;
}

export function incrementCloudCalls(): UsageStats {
  const current = getTodayUsage();
  return persistUsage({
    ...current,
    cloudCalls: current.cloudCalls + 1,
  });
}

export function incrementLocalModelHits(): UsageStats {
  const current = getTodayUsage();
  return persistUsage({
    ...current,
    localModelHits: current.localModelHits + 1,
  });
}

export function incrementCacheHits(): UsageStats {
  const current = getTodayUsage();
  return persistUsage({
    ...current,
    cacheHits: current.cacheHits + 1,
  });
}
