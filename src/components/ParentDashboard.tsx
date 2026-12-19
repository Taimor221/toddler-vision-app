import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type { KeyTestResult } from '../services/gemini';
import {
  DAILY_LIMIT_OPTIONS,
  type AppSettings,
  type DailyLimitOption,
  type LanguageMode,
  type ModelLoadState,
  type UsageStats,
} from '../types';

interface ParentDashboardProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  hasSavedKey: boolean;
  onSaveApiKey: (key: string) => Promise<void>;
  onClearApiKey: () => Promise<void>;
  onTestApiKey: (candidateKey?: string) => Promise<KeyTestResult>;
  usage: UsageStats;
  modelState: ModelLoadState;
  isOnline: boolean;
  lastScanStatus: string;
}

const LANGUAGE_MODES: Array<{ value: LanguageMode; label: string }> = [
  { value: 'ar-en', label: 'Arabic + English (Default)' },
  { value: 'ar', label: 'Arabic Only' },
  { value: 'en', label: 'English Only' },
];

export function ParentDashboard({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  hasSavedKey,
  onSaveApiKey,
  onClearApiKey,
  onTestApiKey,
  usage,
  modelState,
  isOnline,
  lastScanStatus,
}: ParentDashboardProps) {
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; tone: 'info' | 'ok' | 'error' } | null>(null);
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [isTestingKey, setIsTestingKey] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setKeyInput('');
      setShowKey(false);
      setStatusMessage(null);
      setIsTestingKey(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const effectiveOffline = settings.mode === 'offline' || !hasSavedKey;
  const totalLocalHits = usage.localModelHits + usage.cacheHits;
  const usagePct = Math.min(100, Math.round((usage.cloudCalls / settings.dailyLimit) * 100));

  async function handleSaveKey() {
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setStatusMessage({ text: 'Enter a Gemini API key first.', tone: 'error' });
      return;
    }
    setIsSavingKey(true);
    try {
      await onSaveApiKey(trimmed);
      setKeyInput('');
      setShowKey(false);
      setStatusMessage({ text: 'API key saved locally on this device.', tone: 'ok' });
    } finally {
      setIsSavingKey(false);
    }
  }

  async function handleTestKey() {
    const candidate = keyInput.trim() || undefined;
    if (!candidate && !hasSavedKey) {
      setStatusMessage({ text: 'Enter or save a Gemini API key first.', tone: 'error' });
      return;
    }
    setIsTestingKey(true);
    setStatusMessage({ text: 'Testing API key...', tone: 'info' });
    try {
      const result = await onTestApiKey(candidate);
      setStatusMessage({
        text: result.message,
        tone: result.ok ? 'ok' : 'error',
      });
    } finally {
      setIsTestingKey(false);
    }
  }

  async function handleClearKey() {
    setIsSavingKey(true);
    try {
      await onClearApiKey();
      setKeyInput('');
      setShowKey(false);
      setStatusMessage({
        text: 'API key cleared. Running in 100% Offline Only mode.',
        tone: 'info',
      });
    } finally {
      setIsSavingKey(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="parent-dashboard-title"
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl border border-slate-700/80 bg-slate-900 p-5 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3.5">
          <div>
            <h2 id="parent-dashboard-title" className="text-xl font-bold text-white">
              Parent Dashboard
            </h2>
            <p className="text-xs text-slate-400">
              Runtime config &amp; daily API budget
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close parent dashboard"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-800 text-slate-200 hover:bg-slate-700 active:scale-95"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Privacy & status badges */}
        <div className="mt-4 flex flex-col gap-2">
          <div className="flex items-center gap-2.5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>Zero images stored — all frames stay in RAM only and EXIF is stripped.</span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="flex items-center gap-2 rounded-xl bg-slate-800/80 px-3 py-2">
              <Cpu
                className={`h-4 w-4 shrink-0 ${
                  modelState.status === 'ready'
                    ? 'text-emerald-400'
                    : modelState.status === 'error'
                      ? 'text-rose-400'
                      : 'text-amber-400'
                }`}
              />
              <span className="truncate text-slate-200">
                {modelState.status === 'ready'
                  ? `Local AI (${modelState.delegate})`
                  : modelState.status === 'error'
                    ? 'Model Error'
                    : 'Loading AI...'}
              </span>
            </div>
            <div className="flex items-center gap-2 rounded-xl bg-slate-800/80 px-3 py-2">
              {isOnline ? (
                <Globe className="h-4 w-4 shrink-0 text-sky-400" />
              ) : (
                <WifiOff className="h-4 w-4 shrink-0 text-slate-400" />
              )}
              <span className="text-slate-200">{isOnline ? 'Online' : 'Offline'}</span>
            </div>
          </div>
        </div>

        {/* Usage Counters */}
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-3.5">
            <p className="text-xs font-medium text-slate-400">Cloud API Today</p>
            <p className="mt-1 text-2xl font-extrabold text-white">
              {usage.cloudCalls}{' '}
              <span className="text-base font-semibold text-slate-400">
                / {settings.dailyLimit}
              </span>
            </p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-all ${
                  usagePct >= 90 ? 'bg-rose-500' : usagePct >= 65 ? 'bg-amber-400' : 'bg-sky-400'
                }`}
                style={{ width: `${usagePct}%` }}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-3.5">
            <p className="text-xs font-medium text-slate-400">Local Hits (0 Cost)</p>
            <p className="mt-1 text-2xl font-extrabold text-emerald-400">{totalLocalHits}</p>
            <p className="mt-1.5 text-[11px] text-slate-400">
              Model: {usage.localModelHits} · Dedup: {usage.cacheHits}
            </p>
          </div>
        </div>

        {/* Last Scan Status debug line (read-only) */}
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px]">
          <span className="shrink-0 font-semibold text-slate-400">Last Scan Status:</span>
          <span className="truncate font-mono text-sky-200" title={lastScanStatus}>
            {lastScanStatus}
          </span>
        </div>

        {/* Gemini API Key Input */}
        <section className="mt-5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="gemini-api-key-input"
              className="flex items-center gap-1.5 text-sm font-semibold text-slate-200"
            >
              <KeyRound className="h-4 w-4 text-amber-400" />
              Gemini API Key
            </label>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                hasSavedKey
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {hasSavedKey ? (
                <>
                  <CheckCircle2 className="h-3 w-3" />
                  Saved
                </>
              ) : (
                'Not set'
              )}
            </span>
          </div>

          <div className="relative mt-2">
            <input
              id="gemini-api-key-input"
              type={showKey ? 'text' : 'password'}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="AQ...."
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowKey((prev) => !prev)}
              aria-label={showKey ? 'Hide key input' : 'Show key input'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>

          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              disabled={isSavingKey || isTestingKey || !keyInput.trim()}
              onClick={handleSaveKey}
              className="flex-1 rounded-xl bg-sky-500 px-3 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              Save
            </button>
            <button
              type="button"
              disabled={isSavingKey || isTestingKey || (!hasSavedKey && !keyInput.trim())}
              onClick={handleTestKey}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isTestingKey && <Loader2 className="h-4 w-4 animate-spin" />}
              Test Key
            </button>
            <button
              type="button"
              disabled={isSavingKey || isTestingKey || (!hasSavedKey && !keyInput)}
              onClick={handleClearKey}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-sm font-semibold text-rose-200 hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" />
              Clear
            </button>
          </div>

          {statusMessage && (
            <p
              className={`mt-2 break-words text-xs ${
                statusMessage.tone === 'ok'
                  ? 'text-emerald-300'
                  : statusMessage.tone === 'error'
                    ? 'text-rose-300'
                    : 'text-sky-300'
              }`}
              role="status"
            >
              {statusMessage.text}
            </p>
          )}
          {!hasSavedKey && (
            <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              No key saved — automatically running in <strong>100% Offline Only</strong> mode (Stages 1–3).
            </p>
          )}
        </section>

        {/* Scan Trigger Mode */}
        <section className="mt-5">
          <p className="text-sm font-semibold text-slate-200">Scan Trigger</p>
          <div className="mt-2 grid grid-cols-2 gap-2 rounded-2xl bg-slate-950 p-1.5">
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, scanMode: 'auto' })}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition ${
                settings.scanMode === 'auto'
                  ? 'bg-amber-400 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Auto-Hold 2s (Default)
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, scanMode: 'manual' })}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition ${
                settings.scanMode === 'manual'
                  ? 'bg-sky-500 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Manual Button
            </button>
          </div>
        </section>

        {/* Hybrid vs Offline Toggle */}
        <section className="mt-5">
          <p className="text-sm font-semibold text-slate-200">Recognition Mode</p>
          <div className="mt-2 grid grid-cols-2 gap-2 rounded-2xl bg-slate-950 p-1.5">
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, mode: 'hybrid' })}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition ${
                settings.mode === 'hybrid'
                  ? 'bg-sky-500 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Hybrid Mode
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, mode: 'offline' })}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition ${
                settings.mode === 'offline'
                  ? 'bg-emerald-500 text-slate-950 shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              100% Offline Only
            </button>
          </div>
          {effectiveOffline && settings.mode === 'hybrid' ? (
            <p className="mt-1.5 text-[11px] text-slate-400">
              Effective mode right now: Offline Only (until a key is saved).
            </p>
          ) : (
            settings.mode === 'hybrid' && (
              <p className="mt-1.5 text-[11px] text-slate-400">
                Cloud-First when online &amp; under limit; Stage 3 local 79-word AI runs offline.
              </p>
            )
          )}
        </section>

        {/* Daily API Limit */}
        <section className="mt-5">
          <p className="text-sm font-semibold text-slate-200">Daily API Limit</p>
          <div className="mt-2 grid grid-cols-4 gap-2">
            {DAILY_LIMIT_OPTIONS.map((limit: DailyLimitOption) => (
              <button
                key={limit}
                type="button"
                onClick={() => onUpdateSettings({ ...settings, dailyLimit: limit })}
                className={`rounded-xl border py-2 text-sm font-bold transition ${
                  settings.dailyLimit === limit
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                    : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                }`}
              >
                {limit}
              </button>
            ))}
          </div>
        </section>

        {/* Language Mode Selector */}
        <section className="mt-5">
          <p className="text-sm font-semibold text-slate-200">Language Mode</p>
          <div className="mt-2 flex flex-col gap-2">
            {LANGUAGE_MODES.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onUpdateSettings({ ...settings, languageMode: opt.value })}
                className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-sm font-semibold transition ${
                  settings.languageMode === opt.value
                    ? 'border-emerald-400 bg-emerald-500/15 text-emerald-100'
                    : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                }`}
              >
                <span>{opt.label}</span>
                {settings.languageMode === opt.value && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                )}
              </button>
            ))}
          </div>
        </section>

        <p className="mt-5 text-center text-[11px] text-slate-500">
          Daily counter resets locally on {usage.date} midnight · BlazeFace + EfficientDet-Lite2 + Cairo bundled locally
        </p>
      </div>
    </div>
  );
}
