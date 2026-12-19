import { useCallback, useEffect, useRef, useState } from 'react';
import { CameraOff, Lock, RefreshCw } from 'lucide-react';
import { ParentDashboard } from './components/ParentDashboard';
import { ResultCard } from './components/ResultCard';
import { ShutterButton } from './components/ShutterButton';
import { TargetRing } from './components/TargetRing';
import {
  BUTTON_COOLDOWN_MS,
  CARD_HOLD_AFTER_SPEECH_MS,
  playSoftRejectSound,
  playSoftTapChime,
  speakBilingualSequence,
  unlockAudio,
} from './services/audio';
import { testGeminiApiKey } from './services/gemini';
import {
  AUTO_SCAN_SCENE_CHANGE_SIMILARITY,
  CROP_RATIO,
  MIN_BRIGHTNESS,
  computeGridMeanAbsDiff,
  computeHashSimilarity,
  sampleLiveSceneHash,
  sampleMotionGrid,
} from './services/imageUtils';
import { clearRamFrameCache, runRecognitionPipeline } from './services/pipeline';
import {
  clearApiKey,
  getTodayUsage,
  loadApiKey,
  loadSettings,
  saveApiKey,
  saveSettings,
} from './services/storage';
import { ensureVisionModelsLoaded, subscribeModelState } from './services/vision';
import {
  DEFAULT_SETTINGS,
  type ActiveSpeechLang,
  type AppSettings,
  type DetectedWord,
  type FeedbackBadge,
  type ModelLoadState,
  type UsageStats,
} from './types';

const PARENT_LONG_PRESS_MS = 3000;
const FEEDBACK_DISPLAY_MS = 1250;
const REJECT_COOLDOWN_MS = 450;
const AUTO_REJECT_COOLDOWN_MS = 1500;
const AUTO_COOLDOWN_MS = 1500;
const AUTO_SAMPLE_INTERVAL_MS = 250;
const AUTO_HOLD_TARGET_MS = 2000;
const STEADY_DIFF_THRESHOLD = 12;

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const cardHideTimerRef = useRef<number | null>(null);
  const cardClearTimerRef = useRef<number | null>(null);
  const cooldownTimerRef = useRef<number | null>(null);
  const isLockedRef = useRef(false);

  // Auto-hold steadiness & Table-Idle anti-waste refs (RAM-only, zero image persistence)
  const prevMotionGridRef = useRef<Float32Array | null>(null);
  const steadyMsRef = useRef(0);
  const lastScannedHashRef = useRef<bigint | null>(null);
  const awaitingSceneChangeRef = useRef(false);

  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'error'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [ringSizePx, setRingSizePx] = useState<number>(() =>
    Math.round(Math.min(window.innerWidth, window.innerHeight) * CROP_RATIO),
  );

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [apiKey, setApiKey] = useState<string>('');
  const [usage, setUsage] = useState<UsageStats>(() => getTodayUsage());
  const [modelState, setModelState] = useState<ModelLoadState>({
    status: 'idle',
    faceReady: false,
    objectReady: false,
    delegate: null,
  });
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isCooldown, setIsCooldown] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [activeSpeechLang, setActiveSpeechLang] = useState<ActiveSpeechLang>(null);
  const [cardWord, setCardWord] = useState<DetectedWord | null>(null);
  const [cardLeaving, setCardLeaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackBadge>(null);
  const [lastScanStatus, setLastScanStatus] = useState<string>('No scans yet');

  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [isHoldingCorner, setIsHoldingCorner] = useState(false);

  const buttonDisabled = isProcessing || isSpeaking || isCooldown || cameraState !== 'ready';

  const resetAutoHoldState = useCallback((clearSceneGuard = false) => {
    prevMotionGridRef.current = null;
    steadyMsRef.current = 0;
    setHoldProgress(0);
    if (clearSceneGuard) {
      lastScannedHashRef.current = null;
      awaitingSceneChangeRef.current = false;
    }
  }, []);

  const updateTargetRingSize = useCallback(() => {
    const video = videoRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
      setRingSizePx(Math.round(Math.min(vw, vh) * CROP_RATIO));
      return;
    }
    // Account for `object-cover` scaling so the visual frame matches Stage 1's exact 75% crop
    const scale = Math.max(vw / video.videoWidth, vh / video.videoHeight);
    const cropSourcePx = Math.min(video.videoWidth, video.videoHeight) * CROP_RATIO;
    const renderedPx = Math.round(cropSourcePx * scale);
    setRingSizePx(Math.max(180, Math.min(renderedPx, Math.min(vw, vh) - 24)));
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    resetAutoHoldState(true);
    setCameraState('starting');
    setCameraError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraState('error');
      setCameraError('Camera is not available on this device.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {
          // Some WebViews resolve play() after loadedmetadata
        });
      }
      setCameraState('ready');
      updateTargetRingSize();
    } catch {
      setCameraState('error');
      setCameraError('Please allow camera access so Peek & Say can spot toys and objects.');
    }
  }, [resetAutoHoldState, stopCamera, updateTargetRingSize]);

  // Initial load: settings, runtime API key, local AI warm-up, camera, network listeners
  useEffect(() => {
    let mounted = true;

    Promise.all([loadSettings(), loadApiKey()]).then(([loadedSettings, loadedKey]) => {
      if (!mounted) return;
      setSettings(loadedSettings);
      setApiKey(loadedKey);
      setUsage(getTodayUsage());
    });

    const unsubscribe = subscribeModelState((state) => {
      if (mounted) setModelState(state);
    });

    ensureVisionModelsLoaded().catch(() => {
      // Errors surface via modelState; Stage 2 fails closed if models aren't ready
    });

    startCamera();

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const handleFirstTouch = () => unlockAudio();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('resize', updateTargetRingSize);
    window.addEventListener('pointerdown', handleFirstTouch, { passive: true });

    return () => {
      mounted = false;
      unsubscribe();
      stopCamera();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('resize', updateTargetRingSize);
      window.removeEventListener('pointerdown', handleFirstTouch);
      if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
      if (cardHideTimerRef.current) window.clearTimeout(cardHideTimerRef.current);
      if (cardClearTimerRef.current) window.clearTimeout(cardClearTimerRef.current);
      if (cooldownTimerRef.current) window.clearTimeout(cooldownTimerRef.current);
    };
  }, [startCamera, stopCamera, updateTargetRingSize]);

  // Refresh daily usage counters whenever the parent opens the dashboard
  useEffect(() => {
    if (dashboardOpen) {
      setUsage(getTodayUsage());
    }
  }, [dashboardOpen]);

  const showFeedback = useCallback((badge: FeedbackBadge) => {
    if (feedbackTimerRef.current) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setFeedback(badge);
    if (badge) {
      feedbackTimerRef.current = window.setTimeout(() => {
        setFeedback(null);
      }, FEEDBACK_DISPLAY_MS);
    }
  }, []);

  const scheduleCooldownUnlock = useCallback((ms: number) => {
    if (cooldownTimerRef.current) {
      window.clearTimeout(cooldownTimerRef.current);
    }
    setIsCooldown(true);
    cooldownTimerRef.current = window.setTimeout(() => {
      setIsCooldown(false);
      isLockedRef.current = false;
    }, ms);
  }, []);

  const executeRecognition = useCallback(
    async (triggeredSceneHash: bigint | null) => {
      const video = videoRef.current;
      if (!video || isLockedRef.current || cameraState !== 'ready' || dashboardOpen) {
        return;
      }

      isLockedRef.current = true;
      steadyMsRef.current = 0;
      setHoldProgress(0);
      unlockAudio();
      playSoftTapChime();

      if (cardHideTimerRef.current) window.clearTimeout(cardHideTimerRef.current);
      if (cardClearTimerRef.current) window.clearTimeout(cardClearTimerRef.current);
      setCardWord(null);
      setCardLeaving(false);
      setFeedback(null);
      setIsProcessing(true);

      const isAuto = settings.scanMode === 'auto';

      try {
        const outcome = await runRecognitionPipeline({
          video,
          settings,
          apiKey,
          onUsageUpdate: (stats) => setUsage(stats),
        });

        setLastScanStatus(outcome.debugStatus);
        setIsProcessing(false);

        if (outcome.status === 'rejected_quality') {
          const badge: FeedbackBadge = outcome.reason === 'too_dark' ? 'dark' : 'blurry';
          playSoftRejectSound(badge);
          showFeedback(badge);
          if (isAuto && outcome.reason === 'too_dark' && triggeredSceneHash !== null) {
            lastScannedHashRef.current = triggeredSceneHash;
            awaitingSceneChangeRef.current = true;
          }
          scheduleCooldownUnlock(isAuto ? AUTO_REJECT_COOLDOWN_MS : REJECT_COOLDOWN_MS);
          return;
        }

        if (outcome.status === 'rejected_privacy') {
          playSoftRejectSound('privacy');
          showFeedback('privacy');
          if (isAuto && triggeredSceneHash !== null) {
            lastScannedHashRef.current = triggeredSceneHash;
            awaitingSceneChangeRef.current = true;
          }
          scheduleCooldownUnlock(isAuto ? AUTO_REJECT_COOLDOWN_MS : REJECT_COOLDOWN_MS);
          return;
        }

        if (outcome.status === 'no_match') {
          playSoftRejectSound('unclear');
          if (outcome.reason === 'offline') {
            showFeedback('offline');
          } else if (outcome.reason === 'limit_reached') {
            showFeedback('limit');
          } else {
            showFeedback('unclear');
          }
          if (isAuto && triggeredSceneHash !== null) {
            lastScannedHashRef.current = triggeredSceneHash;
            awaitingSceneChangeRef.current = true;
          }
          scheduleCooldownUnlock(isAuto ? AUTO_REJECT_COOLDOWN_MS : REJECT_COOLDOWN_MS);
          return;
        }

        // Recognized (Stage 3, Stage 4, or Stage 5)
        if (isAuto && triggeredSceneHash !== null) {
          lastScannedHashRef.current = triggeredSceneHash;
          awaitingSceneChangeRef.current = true;
        }

        setCardWord(outcome.word);
        setCardLeaving(false);
        setIsSpeaking(true);

        await speakBilingualSequence(outcome.word, {
          cocoKey: outcome.label,
          settings,
          apiKey,
          onUsageUpdate: (stats) => setUsage(stats),
          onActiveLangChange: (lang) => setActiveSpeechLang(lang),
        });

        setIsSpeaking(false);
        setActiveSpeechLang(null);

        // Cooldown: 1500ms in Auto-Hold mode (Table-Idle Guard), 1000ms in Manual mode
        scheduleCooldownUnlock(isAuto ? AUTO_COOLDOWN_MS : BUTTON_COOLDOWN_MS);

        // Overlay card stays visible until 1.5s after speech finishes, then fades out smoothly
        cardHideTimerRef.current = window.setTimeout(() => {
          setCardLeaving(true);
          cardClearTimerRef.current = window.setTimeout(() => {
            setCardWord(null);
            setCardLeaving(false);
          }, 320);
        }, CARD_HOLD_AFTER_SPEECH_MS);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Pipeline error';
        setLastScanStatus(`Error: ${message}`);
        setIsProcessing(false);
        setIsSpeaking(false);
        setActiveSpeechLang(null);
        playSoftRejectSound('unclear');
        showFeedback('unclear');
        if (isAuto && triggeredSceneHash !== null) {
          lastScannedHashRef.current = triggeredSceneHash;
          awaitingSceneChangeRef.current = true;
        }
        scheduleCooldownUnlock(isAuto ? AUTO_REJECT_COOLDOWN_MS : REJECT_COOLDOWN_MS);
      }
    },
    [apiKey, cameraState, dashboardOpen, scheduleCooldownUnlock, settings, showFeedback],
  );

  // Keep latest callback ref so the 250ms interval never restarts on every speech tick
  const executeRecognitionRef = useRef(executeRecognition);
  useEffect(() => {
    executeRecognitionRef.current = executeRecognition;
  }, [executeRecognition]);

  // 2-Second Steady Auto-Scan loop (default mode) with Table-Idle Anti-Waste Guard
  useEffect(() => {
    if (cameraState !== 'ready' || settings.scanMode !== 'auto' || dashboardOpen) {
      resetAutoHoldState(settings.scanMode !== 'auto');
      return;
    }

    const timerId = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || video.videoWidth <= 0 || video.videoHeight <= 0 || isLockedRef.current) {
        prevMotionGridRef.current = null;
        steadyMsRef.current = 0;
        setHoldProgress((prev) => (prev === 0 ? prev : 0));
        return;
      }

      let sample;
      let liveHash: bigint;
      try {
        sample = sampleMotionGrid(video);
        liveHash = sampleLiveSceneHash(video);
      } catch {
        return;
      }

      // Table-Idle Protection: stay dormant until scene changes (dHash similarity < 80%)
      if (awaitingSceneChangeRef.current && lastScannedHashRef.current !== null) {
        const sim = computeHashSimilarity(liveHash, lastScannedHashRef.current);
        if (sim >= AUTO_SCAN_SCENE_CHANGE_SIMILARITY) {
          prevMotionGridRef.current = sample.grid;
          steadyMsRef.current = 0;
          setHoldProgress((prev) => (prev === 0 ? prev : 0));
          return;
        }
        // Significant scene change detected — re-arm auto-scan
        awaitingSceneChangeRef.current = false;
        steadyMsRef.current = 0;
        prevMotionGridRef.current = sample.grid;
        setHoldProgress(0);
        return;
      }

      // Avoid auto-triggering when covered or face-down on a dark table
      if (sample.avgBrightness < MIN_BRIGHTNESS) {
        prevMotionGridRef.current = sample.grid;
        steadyMsRef.current = 0;
        setHoldProgress((prev) => (prev === 0 ? prev : 0));
        return;
      }

      const prevGrid = prevMotionGridRef.current;
      prevMotionGridRef.current = sample.grid;
      if (!prevGrid) {
        steadyMsRef.current = 0;
        setHoldProgress(0);
        return;
      }

      const diff = computeGridMeanAbsDiff(sample.grid, prevGrid);
      if (diff <= STEADY_DIFF_THRESHOLD) {
        steadyMsRef.current += AUTO_SAMPLE_INTERVAL_MS;
        const nextProgress = Math.min(1, steadyMsRef.current / AUTO_HOLD_TARGET_MS);
        setHoldProgress(nextProgress);

        if (steadyMsRef.current >= AUTO_HOLD_TARGET_MS) {
          steadyMsRef.current = 0;
          setHoldProgress(0);
          executeRecognitionRef.current(liveHash);
        }
      } else {
        steadyMsRef.current = 0;
        setHoldProgress((prev) => (prev === 0 ? prev : 0));
      }
    }, AUTO_SAMPLE_INTERVAL_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [cameraState, dashboardOpen, resetAutoHoldState, settings.scanMode]);

  const handleManualShutterPress = useCallback(() => {
    executeRecognition(null);
  }, [executeRecognition]);

  // Hidden 3-second long-press handler on top-left corner
  const startCornerLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
    }
    setIsHoldingCorner(true);
    longPressTimerRef.current = window.setTimeout(() => {
      setIsHoldingCorner(false);
      setDashboardOpen(true);
    }, PARENT_LONG_PRESS_MS);
  }, []);

  const cancelCornerLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    setIsHoldingCorner(false);
  }, []);

  const handleUpdateSettings = useCallback(
    async (next: AppSettings) => {
      setSettings(next);
      if (next.scanMode !== settings.scanMode) {
        resetAutoHoldState(true);
      }
      await saveSettings(next);
    },
    [resetAutoHoldState, settings.scanMode],
  );

  const handleSaveApiKey = useCallback(async (rawKey: string) => {
    const saved = await saveApiKey(rawKey);
    setApiKey(saved);
    clearRamFrameCache();
  }, []);

  const handleClearApiKey = useCallback(async () => {
    await clearApiKey();
    setApiKey('');
    clearRamFrameCache();
  }, []);

  const handleTestApiKey = useCallback(
    async (candidateKey?: string) => {
      return testGeminiApiKey(candidateKey ?? apiKey);
    },
    [apiKey],
  );

  const effectiveOffline = settings.mode === 'offline' || !apiKey;

  return (
    <main className="relative h-full w-full overflow-hidden bg-slate-950 select-none">
      {/* Full-screen rear camera preview (frames stay strictly in RAM) */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={updateTargetRingSize}
        className="h-full w-full object-cover"
      />

      {/* Camera unavailable / permission fallback */}
      {cameraState === 'error' && (
        <div className="fixed inset-0 z-10 flex flex-col items-center justify-center bg-slate-950 px-8 text-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-slate-800 text-amber-300">
            <CameraOff className="h-10 w-10" />
          </div>
          <p className="mt-5 max-w-xs text-lg font-bold text-white">Camera needed</p>
          <p className="mt-2 max-w-xs text-sm text-slate-300">{cameraError}</p>
          <button
            type="button"
            onClick={startCamera}
            className="mt-6 inline-flex items-center gap-2 rounded-full bg-amber-400 px-6 py-3 text-base font-bold text-slate-950 shadow-lg active:scale-95"
          >
            <RefreshCw className="h-5 w-5" />
            Try Again
          </button>
        </div>
      )}

      {/* Large 75% center crop target ring with glowing 2s Auto-Hold progress border */}
      {cameraState === 'ready' && (
        <TargetRing
          sizePx={ringSizePx}
          isBusy={isProcessing || isSpeaking}
          scanMode={settings.scanMode}
          holdProgress={holdProgress}
          feedback={feedback}
        />
      )}

      {/* Subtle top-right tiny offline dot (non-intrusive for parent glance) */}
      {effectiveOffline && cameraState === 'ready' && (
        <div
          className="safe-area-top pointer-events-none fixed right-3 top-0 z-10"
          aria-hidden="true"
        >
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400/75 ring-2 ring-slate-950/50" />
        </div>
      )}

      {/* Hidden Parent Dashboard trigger: 3-second long-press on top-left corner */}
      <div
        role="button"
        tabIndex={-1}
        aria-label="Hold 3 seconds for parent settings"
        onPointerDown={startCornerLongPress}
        onPointerUp={cancelCornerLongPress}
        onPointerCancel={cancelCornerLongPress}
        onPointerLeave={cancelCornerLongPress}
        onContextMenu={(e) => e.preventDefault()}
        className="safe-area-top fixed left-0 top-0 z-40 flex h-20 w-20 items-start justify-start pl-3 pt-1 touch-none"
      >
        <div className="relative flex h-9 w-9 items-center justify-center">
          <Lock
            className={`h-4 w-4 transition-opacity duration-200 ${
              isHoldingCorner ? 'text-white opacity-90' : 'text-white opacity-20'
            }`}
          />
          {isHoldingCorner && (
            <svg className="absolute inset-0 h-9 w-9 -rotate-90" viewBox="0 0 36 36">
              <circle
                cx="18"
                cy="18"
                r="15"
                fill="none"
                stroke="rgba(255,255,255,0.9)"
                strokeWidth="2.5"
                strokeDasharray="94.25"
                strokeDashoffset="94.25"
                strokeLinecap="round"
              >
                <animate
                  attributeName="stroke-dashoffset"
                  from="94.25"
                  to="0"
                  dur={`${PARENT_LONG_PRESS_MS}ms`}
                  fill="freeze"
                />
              </circle>
            </svg>
          )}
        </div>
      </div>

      {/* Large Bilingual Overlay Card */}
      {cardWord && (
        <ResultCard
          word={cardWord}
          activeSpeechLang={activeSpeechLang}
          languageMode={settings.languageMode}
          isLeaving={cardLeaving}
        />
      )}

      {/* Optional manual shutter button (hidden by default in Auto-Hold 2s mode) */}
      {cameraState === 'ready' && settings.scanMode === 'manual' && (
        <ShutterButton
          disabled={buttonDisabled}
          isProcessing={isProcessing}
          isSpeaking={isSpeaking}
          onPress={handleManualShutterPress}
        />
      )}

      {/* Hidden Parent Dashboard Modal */}
      <ParentDashboard
        isOpen={dashboardOpen}
        onClose={() => setDashboardOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        hasSavedKey={Boolean(apiKey)}
        onSaveApiKey={handleSaveApiKey}
        onClearApiKey={handleClearApiKey}
        onTestApiKey={handleTestApiKey}
        usage={usage}
        modelState={modelState}
        isOnline={isOnline}
        lastScanStatus={lastScanStatus}
      />
    </main>
  );
}
