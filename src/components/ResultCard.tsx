import { Volume2 } from 'lucide-react';
import type { ActiveSpeechLang, DetectedWord, LanguageMode } from '../types';

interface ResultCardProps {
  word: DetectedWord;
  activeSpeechLang: ActiveSpeechLang;
  languageMode: LanguageMode;
  isLeaving: boolean;
}

export function ResultCard({
  word,
  activeSpeechLang,
  languageMode,
  isLeaving,
}: ResultCardProps) {
  const showArabic = (languageMode === 'ar-en' || languageMode === 'ar') && Boolean(word.ar);
  const showEnglish = (languageMode === 'ar-en' || languageMode === 'en') && Boolean(word.en);
  // Safety fallback if the chosen language field is empty
  const fallbackArabic = !showArabic && !showEnglish && Boolean(word.ar);
  const fallbackEnglish = !showArabic && !showEnglish && Boolean(word.en);

  const renderArabic = showArabic || fallbackArabic;
  const renderEnglish = showEnglish || fallbackEnglish;

  const isArActive = activeSpeechLang === 'ar';
  const isEnActive = activeSpeechLang === 'en';

  return (
    <div
      className={`pointer-events-none fixed left-1/2 top-[44%] z-30 w-[86vw] max-w-sm rounded-[2.5rem] bg-white/95 px-6 py-7 text-center text-slate-900 shadow-[0_24px_70px_rgba(0,0,0,0.5)] backdrop-blur-md border-4 border-white ${
        isLeaving ? 'animate-fade-out-card' : 'animate-pop-in'
      }`}
      role="status"
      aria-live="polite"
    >
      <div className="mb-3 text-[5.25rem] leading-none drop-shadow-sm select-none" aria-hidden="true">
        {word.e || '✨'}
      </div>

      {renderArabic && (
        <div
          dir="rtl"
          className={`mx-auto flex items-center justify-center gap-3 rounded-3xl px-5 py-3 transition-all duration-300 ${
            isArActive
              ? 'scale-[1.05] bg-emerald-100 ring-4 ring-emerald-400 shadow-lg shadow-emerald-200/70'
              : 'bg-slate-100/80'
          }`}
        >
          <span className="font-arabic text-5xl font-extrabold leading-[1.45] text-slate-900">
            {word.ar}
          </span>
          {isArActive && (
            <Volume2
              className="animate-speaker-wave h-8 w-8 shrink-0 text-emerald-600"
              strokeWidth={2.5}
              aria-hidden="true"
            />
          )}
        </div>
      )}

      {renderEnglish && (
        <div
          dir="ltr"
          className={`mx-auto mt-3 flex items-center justify-center gap-3 rounded-3xl px-5 py-2.5 transition-all duration-300 ${
            isEnActive
              ? 'scale-[1.05] bg-sky-100 ring-4 ring-sky-400 shadow-lg shadow-sky-200/70'
              : 'bg-slate-100/80'
          }`}
        >
          <span className="text-4xl font-extrabold tracking-tight text-slate-800">
            {word.en}
          </span>
          {isEnActive && (
            <Volume2
              className="animate-speaker-wave h-8 w-8 shrink-0 text-sky-600"
              strokeWidth={2.5}
              aria-hidden="true"
            />
          )}
        </div>
      )}
    </div>
  );
}
