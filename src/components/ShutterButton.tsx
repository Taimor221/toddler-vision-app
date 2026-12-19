import { Camera, Loader2, Volume2 } from 'lucide-react';

interface ShutterButtonProps {
  disabled: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  onPress: () => void;
}

export function ShutterButton({
  disabled,
  isProcessing,
  isSpeaking,
  onPress,
}: ShutterButtonProps) {
  return (
    <div className="safe-area-bottom fixed bottom-0 left-0 right-0 z-20 flex justify-center pointer-events-none">
      <button
        type="button"
        disabled={disabled}
        onClick={onPress}
        aria-label={isProcessing ? 'Checking object' : isSpeaking ? 'Speaking word' : 'Identify object'}
        className={`pointer-events-auto relative flex h-24 w-24 items-center justify-center rounded-full border-[6px] transition-all duration-200 focus:outline-none ${
          disabled
            ? 'cursor-not-allowed border-white/60 bg-slate-200/80 text-slate-600 shadow-lg scale-95'
            : 'animate-gentle-pulse cursor-pointer border-amber-300 bg-white text-slate-900 shadow-[0_12px_36px_rgba(0,0,0,0.45)] active:scale-90'
        }`}
      >
        {isProcessing ? (
          <Loader2 className="h-11 w-11 animate-ring-spin text-amber-500" strokeWidth={2.8} />
        ) : isSpeaking ? (
          <Volume2 className="animate-speaker-wave h-11 w-11 text-emerald-600" strokeWidth={2.6} />
        ) : (
          <Camera className="h-11 w-11 text-slate-900" strokeWidth={2.5} />
        )}
      </button>
    </div>
  );
}
