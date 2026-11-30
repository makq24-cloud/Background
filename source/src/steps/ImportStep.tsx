import { useState, useEffect, useRef } from 'react';
import { Upload } from 'lucide-react';
import { AppState } from '../App';
import { loadImageFile, drawImageToCanvas, canvasToImageData, autoTrimEdges, releaseCanvas } from '../utils/imageUtils';

type Props = {
  state: AppState;
  updateState: (updates: Partial<AppState>) => void;
  goToStep: (step: number) => void;
};

/** True when every sampled pixel is fully transparent (a failed decode). */
function isBlank(img: ImageData): boolean {
  const d = img.data;
  const step = Math.max(4, Math.floor(d.length / 4 / 20000)) * 4;
  for (let i = 3; i < d.length; i += step) if (d[i] !== 0) return false;
  for (let i = 3; i < d.length; i += 4 * 997) if (d[i] !== 0) return false;
  return true;
}

export default function ImportStep({ state, updateState, goToStep }: Props) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const attemptedRef = useRef<string | null>(null);

  // Load a file and go straight to Trim — no "start queue" step. If several
  // files were picked they ride along as the batch queue.
  const loadAndAdvance = async (file: File, queue: File[], index: number) => {
    try {
      setLoading(true);
      setFailed(null);
      const img = await loadImageFile(file);
      // Strip any thin upscaler/edge residue before it reaches the platen —
      // a no-op for clean images.
      const tmp = drawImageToCanvas(img);
      const imageData = autoTrimEdges(canvasToImageData(tmp));
      releaseCanvas(tmp);
      // A phone that's short on memory can hand back a canvas that is
      // completely empty instead of the picture. Never carry on with that.
      if (isBlank(imageData)) throw new Error('the image came out blank (the phone may be low on memory)');
      updateState({
        sourceImage: imageData,
        croppedImage: imageData,
        canvasData: null,
        prealphaCanvas: null,
        queuedImages: queue,
        currentImageIndex: index,
        currentStep: 2,
      });
      goToStep(2);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (queue.length > 0) {
        // Batch: stay on this image and offer Retry / Skip instead of
        // silently stopping the batch.
        updateState({ queuedImages: queue, currentImageIndex: index });
        setFailed(msg);
      } else {
        alert('Failed to load image: ' + msg);
      }
    } finally {
      setLoading(false);
    }
  };

  // Mid-batch (after "Next Image", or after Resume) — auto-load the queued
  // file at the current index. Runs whenever the queue or index changes, not
  // only when this screen first appears (Resume happens while it's open).
  useEffect(() => {
    const next = state.queuedImages[state.currentImageIndex];
    if (!next || state.sourceImage || loading) return;
    const key = `${state.currentImageIndex}:${next.name}:${next.size}`;
    if (attemptedRef.current === key) return; // don't retry-loop a bad file
    attemptedRef.current = key;
    loadAndAdvance(next, state.queuedImages, state.currentImageIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.queuedImages, state.currentImageIndex, state.sourceImage]);

  const batch = state.queuedImages.length > 0;
  const current = state.queuedImages[state.currentImageIndex];
  const retry = () => {
    if (!current) return;
    attemptedRef.current = null;
    loadAndAdvance(current, state.queuedImages, state.currentImageIndex);
  };
  const goTo = (i: number) => {
    if (i < 0 || i >= state.queuedImages.length) return;
    setFailed(null);
    attemptedRef.current = null;
    updateState({ currentImageIndex: i });
  };
  const endBatch = () => {
    setFailed(null);
    attemptedRef.current = null;
    updateState({ queuedImages: [], currentImageIndex: 0 });
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    // One image: just process it. Several: queue them, start on the first.
    loadAndAdvance(files[0], files.length > 1 ? files : [], 0);
  };

  if (batch && (failed || !loading)) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3">
        <div className="w-full max-w-sm bg-gray-800 rounded-2xl p-5 space-y-3">
          <p className="text-sm text-gray-400">Image {state.currentImageIndex + 1} of {state.queuedImages.length}</p>
          <p className="font-semibold break-all">{current?.name ?? '—'}</p>
          {failed && (
            <p className="text-amber-300 text-sm">Couldn't load this image: {failed}.</p>
          )}
          <button onClick={retry} className="w-full py-3 bg-blue-600 hover:bg-blue-500 rounded-lg font-semibold">
            {failed ? 'Try again' : 'Load this image'}
          </button>
          <div className="flex gap-2">
            <button onClick={() => goTo(state.currentImageIndex - 1)} disabled={state.currentImageIndex === 0}
              className="flex-1 py-2.5 border border-gray-600 rounded-lg text-sm disabled:opacity-40">◀ Previous</button>
            <button onClick={() => goTo(state.currentImageIndex + 1)} disabled={state.currentImageIndex >= state.queuedImages.length - 1}
              className="flex-1 py-2.5 border border-gray-600 rounded-lg text-sm disabled:opacity-40">Skip ▶</button>
          </div>
          <button onClick={endBatch} className="w-full py-2 text-gray-400 text-sm">End batch</button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col items-center justify-center gap-3">
      <button
        onClick={() => inputRef.current?.click()}
        disabled={loading}
        className="w-full max-w-sm flex flex-col items-center gap-2 border-2 border-dashed border-gray-600 rounded-2xl px-6 py-12 bg-gray-800/50 hover:border-gray-500 active:bg-gray-800 transition disabled:opacity-50"
      >
        <Upload size={40} className="text-gray-300" />
        <span className="text-lg font-semibold">{loading ? 'Loading…' : 'Choose image'}</span>
        <span className="text-xs text-gray-400">Pick one — or several to batch</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={onPick}
        className="hidden"
      />
    </div>
  );
}
