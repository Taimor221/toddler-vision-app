import { EyeOff, Moon, Sparkles, WifiOff, HelpCircle, Clock } from 'lucide-react';
import type { FeedbackBadge } from '../types';

interface TargetRingProps {
  sizePx: number;
  isBusy: boolean;
  feedback: FeedbackBadge;
}

const FEEDBACK_META: Record<Exclude<FeedbackBadge, null>, { icon: typeof Moon; bg: string; label: string }> = {
  dark: { icon: Moon, bg: 'bg-indigo-500/85', label: 'Too dark' },
  blurry: { icon: Sparkles, bg: 'bg-amber-500/85', label: 'Hold steady' },
  privacy: { icon: EyeOff, bg: 'bg-emerald-500/85', label: 'Privacy gate' },
  unclear: { icon: HelpCircle, bg: 'bg-sky-500/85', label: 'Try again' },
  offline: { icon: WifiOff, bg: 'bg-slate-600/85', label: 'Offline' },
  limit: { icon: Clock, bg: 'bg-orange-500/85', label: 'Daily limit' },
};

export function TargetRing({ sizePx, isBusy, feedback }: TargetRingProps) {
  const meta = feedback ? FEEDBACK_META[feedback] : null;
  const Icon = meta?.icon;

  return (
    <div
      className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center"
      style={{ width: sizePx, height: sizePx }}
      aria-hidden="true"
    >
      {/* Translucent center crop frame matching Stage 1's 40% crop zone */}
      <div
        className={`relative h-full w-full rounded-[2rem] border-[3px] transition-all duration-300 ${
          isBusy
            ? 'border-amber-300/90 shadow-[0_0_28px_rgba(252,211,77,0.45)]'
            : 'border-white/55 shadow-[0_0_0_9999px_rgba(2,6,23,0.22)]'
        }`}
      >
        {/* Subtle high-contrast corner accents for easy toddler aiming */}
        <span className="absolute -left-[3px] -top-[3px] h-8 w-8 rounded-tl-[2rem] border-l-[5px] border-t-[5px] border-white/95" />
        <span className="absolute -right-[3px] -top-[3px] h-8 w-8 rounded-tr-[2rem] border-r-[5px] border-t-[5px] border-white/95" />
        <span className="absolute -bottom-[3px] -left-[3px] h-8 w-8 rounded-bl-[2rem] border-b-[5px] border-l-[5px] border-white/95" />
        <span className="absolute -bottom-[3px] -right-[3px] h-8 w-8 rounded-br-[2rem] border-b-[5px] border-r-[5px] border-white/95" />
        {/* Tiny center dot */}
        <span className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/50" />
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
