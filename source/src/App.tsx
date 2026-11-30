import { useState, useEffect, useRef } from 'react';
import { ChevronLeft } from 'lucide-react';
import ImportStep from './steps/ImportStep';
import CropStep from './steps/CropStep';
import PlatenStep from './steps/PlatenStep';
import AlphaStep from './steps/AlphaStep';
import ExportStep from './steps/ExportStep';
import { loadSession, saveSession, clearSession, PersistedSession } from './utils/persistence';

export type AppState = {
  currentStep: number;
  sourceImage: ImageData | null;
  croppedImage: ImageData | null;
  platenDimensions: { width: number; height: number } | null;
  platenName: string;
  /** Where the art landed on the platen canvas, and its resize factor. */
  artPlacement: { x: number; y: number; w: number; h: number; scale: number } | null;
  canvasData: ImageData | null;
  prealphaCanvas: ImageData | null;
  alphaSettings: {
    targetColor: [number, number, number];
    alphaBase: number;
    alphaContrast: number;
  };
  alphaUserTuned: boolean;
  /** % of the image that was invisible film and got cleared (already-transparent path). */
  cleanedInvisible?: number | null;
  queuedImages: File[];
  currentImageIndex: number;
};

// The forced flow is four steps. Trim and Touch-Up are on-demand detours
// reached by a button — most images never need them.
//   1 Import · 2 Platen · 3 Background · 4 Export · 5 Trim · 6 Touch-Up
const MAIN_STEPS = ['Import', 'Platen', 'Background', 'Export'];
const STEP_LABEL: Record<number, string> = {
  1: 'Import', 2: 'Platen', 3: 'Background', 4: 'Export', 5: 'Trim',
};
// Which of the 4 progress dots is lit for a given step (detours map to their host).
const DOT_INDEX: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 1 };

const INITIAL_STATE: AppState = {
  currentStep: 1,
  sourceImage: null,
  croppedImage: null,
  platenDimensions: null,
  platenName: '',
  artPlacement: null,
  canvasData: null,
  prealphaCanvas: null,
  alphaSettings: {
    targetColor: [255, 255, 255],
    alphaBase: 10,
    alphaContrast: 15,
  },
  alphaUserTuned: false,
  queuedImages: [],
  currentImageIndex: 0,
};

function App() {
  const [state, setState] = useState<AppState>(INITIAL_STATE);
  const [resumable, setResumable] = useState<PersistedSession | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const hydratedRef = useRef(false);
  const mainRef = useRef<HTMLElement>(null);

  // ── Auto-update ───────────────────────────────────────────────────────────
  // A home-screen web app keeps the version it first loaded in memory and
  // never re-fetches it. Whenever the app is opened or brought back to the
  // front, ask the server which build is current (bypassing every cache). If
  // it differs: reload straight away when nothing is in progress, otherwise
  // offer a one-tap reload so no work is lost.
  const [updateReady, setUpdateReady] = useState<string | null>(null);
  useEffect(() => {
    const running = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')
      ?.getAttribute('src')?.split('/').pop();
    if (!running) return;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}?check=${Date.now()}`, { cache: 'no-store' });
        const html = await res.text();
        const live = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/)?.[1];
        if (live && live !== running) setUpdateReady(live);
      } catch { /* offline: try again next time */ }
      busy = false;
    };
    check();
    const onVis = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', check);
    const t = window.setInterval(check, 10 * 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', check);
      window.clearInterval(t);
    };
  }, []);
  useEffect(() => {
    // Nothing loaded yet: safe to reload without asking.
    // Only try once per new version, so a stale cache can never loop.
    let tried: string | null = null;
    try { tried = sessionStorage.getItem('updateTried'); } catch { /* ignore */ }
    if (updateReady && tried !== updateReady &&
        state.currentStep === 1 && state.queuedImages.length === 0 && !state.sourceImage) {
      applyUpdate(updateReady);
    }
  }, [updateReady, state.currentStep, state.queuedImages.length, state.sourceImage]);

  // Load the new version from a fresh URL so no cache can hand back the old one.
  function applyUpdate(live: string) {
    try { sessionStorage.setItem('updateTried', live); } catch { /* ignore */ }
    window.location.replace(`${import.meta.env.BASE_URL}?v=${encodeURIComponent(live)}`);
  }

  // Each step is its own screen — reset scroll to the top on every step
  // change so a step never opens scrolled halfway down.
  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [state.currentStep]);

  // Check for a resumable session on first mount. Don't auto-apply — the
  // user might want a clean slate. Show a banner on the import screen instead.
  useEffect(() => {
    let cancelled = false;
    loadSession().then(s => {
      if (cancelled) return;
      if (s) setResumable(s);
      hydratedRef.current = true;
    });
    return () => { cancelled = true; };
  }, []);

  // Debounced save of just the lightweight metadata + queued files.
  // Large ImageData buffers (canvasData etc.) are intentionally NOT persisted.
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      if (state.queuedImages.length === 0) {
        // Nothing meaningful to resume — keep storage clean.
        clearSession();
      } else {
        saveSession({
          currentStep: state.currentStep,
          currentImageIndex: state.currentImageIndex,
          alphaSettings: state.alphaSettings,
          platenDimensions: state.platenDimensions,
          platenName: state.platenName,
          queuedImages: state.queuedImages,
          alphaUserTuned: state.alphaUserTuned,
        });
      }
    }, 600);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [
    state.currentStep,
    state.currentImageIndex,
    state.alphaSettings,
    state.platenDimensions,
    state.platenName,
    state.queuedImages,
    state.alphaUserTuned,
  ]);

  const goToStep = (step: number) => {
    setState(prev => ({ ...prev, currentStep: step }));
  };

  const goBack = () => {
    // Trim returns to Platen; Touch-Up returns to Export; otherwise step back.
    if (state.currentStep === 5) { goToStep(2); return; }
    if (state.currentStep > 1) goToStep(state.currentStep - 1);
  };

  const updateState = (updates: Partial<AppState>) => {
    setState(prev => ({ ...prev, ...updates }));
  };

  const resumeSession = () => {
    if (!resumable) return;
    // Resume metadata, but always restart at step 1 so ImportStep re-loads
    // the current file fresh — we never persisted the heavy ImageData.
    setState({
      ...INITIAL_STATE,
      currentImageIndex: resumable.currentImageIndex,
      alphaSettings: resumable.alphaSettings,
      platenDimensions: resumable.platenDimensions,
      platenName: resumable.platenName,
      queuedImages: resumable.queuedImages,
      alphaUserTuned: resumable.alphaUserTuned,
    });
    setResumable(null);
  };

  const discardSession = () => {
    setResumable(null);
    clearSession();
  };

  return (
    <div className="h-[100dvh] bg-gray-900 text-gray-100 flex flex-col overflow-hidden">
      {updateReady && (
        <button onClick={() => applyUpdate(updateReady)}
          className="w-full bg-blue-600 text-white text-sm font-semibold py-2 px-4"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.5rem)' }}>
          New version available — tap to update (your queue is saved)
        </button>
      )}
      <header
        className="bg-gray-800 border-b border-gray-700 px-4 sm:px-6"
        style={{
          // Pad the top by the iOS safe area (the status bar / notch height
          // in standalone PWA mode) so content doesn't render under it.
          paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.625rem)',
          paddingBottom: '0.625rem',
        }}
      >
        <div className="max-w-7xl mx-auto flex items-center gap-3">
          {state.currentStep > 1 ? (
            <button
              onClick={goBack}
              aria-label="Back"
              className="p-1.5 -ml-1.5 rounded-lg hover:bg-gray-700 active:bg-gray-600 transition shrink-0"
            >
              <ChevronLeft size={24} />
            </button>
          ) : (
            <div className="w-[33px] shrink-0" />
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            {MAIN_STEPS.map((_, i) => {
              const active = i === DOT_INDEX[state.currentStep];
              const done = i < DOT_INDEX[state.currentStep];
              return (
                <div
                  key={i}
                  className={`h-2 rounded-full transition-all ${
                    active
                      ? 'w-6 bg-blue-500'
                      : done
                        ? 'w-2 bg-blue-500/60'
                        : 'w-2 bg-gray-600'
                  }`}
                />
              );
            })}
          </div>

          <div className="flex-1 text-center font-semibold truncate">
            {STEP_LABEL[state.currentStep]}
            {state.currentStep === 1 && (
              <div className="text-[11px] font-normal text-gray-400 leading-tight">Version {new Date(__BUILD_TIME__).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
            )}
          </div>

          {state.queuedImages.length > 0 ? (
            <div className="text-xs text-blue-300 bg-blue-900/30 border border-blue-700/40 rounded-lg px-2 py-1 tabular-nums shrink-0">
              {state.currentImageIndex + 1} / {state.queuedImages.length}
            </div>
          ) : (
            <div className="w-[33px] shrink-0" />
          )}
        </div>
      </header>

      {resumable && state.currentStep === 1 && state.queuedImages.length === 0 && (
        <div className="bg-blue-900/30 border-b border-blue-700/40 px-4 py-2 sm:px-6">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 flex-wrap">
            <div className="text-sm">
              <span className="font-semibold">Resume previous session?</span>{' '}
              <span className="text-gray-300">
                {resumable.queuedImages.length} file{resumable.queuedImages.length === 1 ? '' : 's'}, was on #{resumable.currentImageIndex + 1}.
              </span>
            </div>
            <div className="flex gap-2 shrink-0">
              <button onClick={resumeSession} className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 rounded-lg text-sm font-medium transition">Resume</button>
              <button onClick={discardSession} className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium transition">Discard</button>
            </div>
          </div>
        </div>
      )}

      <main
        ref={mainRef}
        className="flex-1 overflow-auto"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        <div className="max-w-3xl mx-auto p-3 h-full">
          {state.currentStep === 1 && (
            <ImportStep state={state} updateState={updateState} goToStep={goToStep} />
          )}
          {state.currentStep === 2 && (
            <PlatenStep state={state} updateState={updateState} goToStep={goToStep} />
          )}
          {state.currentStep === 3 && (
            <AlphaStep state={state} updateState={updateState} goToStep={goToStep} />
          )}
          {state.currentStep === 4 && (
            <ExportStep state={state} updateState={updateState} goToStep={goToStep} />
          )}
          {state.currentStep === 5 && (
            <CropStep state={state} updateState={updateState} goToStep={goToStep} />
          )}
        </div>
      </main>
    </div>
  );
}

export default App;