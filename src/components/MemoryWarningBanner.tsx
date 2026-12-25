/**
 * Memory-pressure warning banner (SPEC §2-J6): shown when the imported set
 * approaches atlas capacity or the browser's raw-texture memory ceiling.
 * Dismissable; re-arms automatically on import or settings changes (the
 * reducer resets `memoryWarningDismissed`).
 *
 * The trigger logic lives in `app/state/memory.ts` (pure + unit-tested);
 * this component only renders the current verdict.
 */

import { useMemo } from 'react';
import { useAppState } from '../app/state/hooks';
import { computeMemoryPressureWarning } from '../app/state/memory';

export function MemoryWarningBanner() {
  const { state, actions } = useAppState();

  const warning = useMemo(
    () => computeMemoryPressureWarning(state.sprites, state.settings),
    [state.sprites, state.settings],
  );

  if (!warning || state.ui.memoryWarningDismissed) return null;

  return (
    <div className="memory-banner" role="status" aria-live="polite">
      <span className="memory-banner-icon" aria-hidden="true">
        ⚠
      </span>
      <span className="memory-banner-text">{warning.message}</span>
      <button
        type="button"
        className="btn btn-small memory-banner-dismiss"
        aria-label="Dismiss memory warning"
        onClick={actions.dismissMemoryWarning}
      >
        ✕
      </button>
    </div>
  );
}
