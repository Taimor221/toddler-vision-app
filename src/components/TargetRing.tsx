import { EyeOff, Moon, Sparkles, WifiOff, HelpCircle, Clock } from 'lucide-react';
import type { FeedbackBadge, ScanMode } from '../types';

interface TargetRingProps {
  sizePx: number;
  isBusy: boolean;
  scanMode: ScanMode;
  holdProgress: number; // 0..1 during 2s auto-hold
  feedback: FeedbackBadge;
}

const FEEDBACK_META: Record<
  Exclude<FeedbackBadge, null>,
  { icon: typeof Moon; bg: string; label: string }
> = {
  dark: { icon: Moon, bg: 'bg-indigo-500/85', label: 'Too dark' },
  blurry: { icon: Sparkles, bg: 'bg-amber-500/85', label: 'Hold steady' },
  privacy: { icon: EyeOff, bg: 'bg-emerald-500/85', label: 'Privacy gate' },
  unclear: { icon: HelpCircle, bg: 'bg-sky-500/85', label: 'Try again' },
  offline: { icon: WifiOff, bg: 'bg-slate-600/85', label: 'Offline' },
  limit: { icon: Clock, bg: 'bg-orange-500/85', label: 'Daily limit' },
};

export function TargetRing({
  sizePx,
  isBusy,
  scanMode,
  holdProgress,
  feedback,
}: TargetRingProps) {
  const meta = feedback ? FEEDBACK_META[feedback] : null;
  const Icon = meta?.icon;
  const clampedProgress = Math.max(0, Math.min(1, holdProgress));
  const showProgressRing = scanMode === 'auto' && !isBusy && clampedProgress > 0;
  const dashOffset = 100 * (1 - clampedProgress);

  return (
    <div
      className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center"
      style={{ width: sizePx, height: sizePx }}
      aria-hidden="true"
    >
      {/* Translucent center crop frame matching Stage 1's 75% crop zone */}
      <div
        className={`relative h-full w-full rounded-[2.5rem] border-[3px] transition-all duration-300 ${
          isBusy
            ? 'border-amber-300/90 shadow-[0_0_32px_rgba(252,211,77,0.55),0_0_0_9999px_rgba(2,6,23,0.22)]'
            : 'border-white/50 shadow-[0_0_0_9999px_rgba(2,6,23,0.20)]'
        }`}
      >
        {/* Glowing 2-second Auto-Hold progress border */}
        {scanMode === 'auto' && !isBusy && (
          <svg
            className={`absolute -inset-[4px] h-[calc(100%+8px)] w-[calc(100%+8px)] transition-opacity duration-150 ${
              showProgressRing ? 'opacity-100' : 'opacity-0'
            }`}
            viewBox="0 0 100 100"
            style={{
              filter: showProgressRing
                ? 'drop-shadow(0 0 6px rgba(251, 191, 36, 0.85))'
                : 'none',
            }}
          >
            <rect
              x="1.8"
              y="1.8"
              width="96.4"
              height="96.4"
              rx="14"
              ry="14"
              pathLength={100}
              fill="none"
              stroke={clampedProgress >= 0.85 ? '#34d399' : '#fbbf24'}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeDasharray={100}
              strokeDashoffset={dashOffset}
              style={{
                transition:
                  clampedProgress > 0
                    ? 'stroke-dashoffset 240ms linear, stroke 200ms ease'
                    : 'stroke-dashoffset 120ms ease-out',
              }}
            />
          </svg>
        )}

        {/* Subtle high-contrast corner accents for easy toddler aiming */}
        <span className="absolute -left-[3px] -top-[3px] h-10 w-10 rounded-tl-[2.5rem] border-l-[5px] border-t-[5px] border-white/95" />
        <span className="absolute -right-[3px] -top-[3px] h-10 w-10 rounded-tr-[2.5rem] border-r-[5px] border-t-[5px] border-white/95" />
        <span className="absolute -bottom-[3px] -left-[3px] h-10 w-10 rounded-bl-[2.5rem] border-b-[5px] border-l-[5px] border-white/95" />
        <span className="absolute -bottom-[3px] -right-[3px] h-10 w-10 rounded-br-[2.5rem] border-b-[5px] border-r-[5px] border-white/95" />
        {/* Tiny center dot */}
        <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/40" />
      </div>

      {/* Gentle non-verbal feedback bubble on reject / no-match */}
      {meta && Icon && (
        <div
          key={feedback}
          className={`animate-feedback-bounce fixed left-1/2 top-1/2 flex h-24 w-24 items-center justify-center rounded-full text-white shadow-2xl backdrop-blur-md ${meta.bg}`}
          role="status"
          aria-label={meta.label}
        >
          <Icon className="h-12 w-12" strokeWidth={2.4} />
        </div>
      )}
    </div>
  );
}
