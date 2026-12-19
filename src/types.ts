export type LanguageMode = 'ar-en' | 'ar' | 'en';

export type AppMode = 'hybrid' | 'offline';

export type ScanMode = 'auto' | 'manual';

export type DailyLimitOption = 10 | 25 | 40 | 100;

export interface DetectedWord {
  ar: string;
  en: string;
  e: string;
}

export interface AppSettings {
  mode: AppMode;
  dailyLimit: DailyLimitOption;
  languageMode: LanguageMode;
  scanMode: ScanMode;
}

export interface UsageStats {
  date: string;
  cloudCalls: number;
  localModelHits: number;
  cacheHits: number;
}

export type ActiveSpeechLang = 'ar' | 'en' | null;

export type PipelineStage = 1 | 2 | 3 | 4 | 5;

export type FeedbackBadge =
  | 'dark'
  | 'blurry'
  | 'privacy'
  | 'unclear'
  | 'offline'
  | 'limit'
  | null;

export type PipelineOutcome =
  | {
      status: 'recognized';
      stage: 3 | 4 | 5;
      word: DetectedWord;
      label?: string;
      score?: number;
      debugStatus: string;
    }
  | {
      status: 'rejected_quality';
      reason: 'too_dark' | 'too_blurry';
      brightness: number;
      sharpness: number;
      sharpBlocks: number;
      debugStatus: string;
    }
  | {
      status: 'rejected_privacy';
      faceCount: number;
      debugStatus: string;
    }
  | {
      status: 'no_match';
      reason:
        | 'offline'
        | 'no_key'
        | 'limit_reached'
        | 'unclear'
        | 'cache_unclear'
        | 'network_error'
        | 'api_error';
      detail?: string;
      debugStatus: string;
    };

export interface ModelLoadState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  faceReady: boolean;
  objectReady: boolean;
  delegate: 'GPU' | 'CPU' | null;
  error?: string;
}

export const DAILY_LIMIT_OPTIONS: readonly DailyLimitOption[] = [10, 25, 40, 100];

export const DEFAULT_SETTINGS: AppSettings = {
  mode: 'hybrid',
  dailyLimit: 40,
  languageMode: 'ar-en',
  scanMode: 'auto',
};
