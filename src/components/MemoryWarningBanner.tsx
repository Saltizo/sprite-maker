/**
 * Memory-pressure warning banner (SPEC §2-J6): shown when the imported set
 * approaches atlas capacity or the browser's raw-texture memory ceiling.
 * Dismissable; re-arms automatically on import or settings changes (the
 * reducer resets `memoryWarningDismissed`).
 *
 * WP7 (SPEC §4): when the memory heuristic stays quiet but the pixel-budget
 * report exceeds its threshold — typical for large multi-bin sets — the
 * banner falls back to the budget notice so the warning is never lost.
 *
 * The trigger logic lives in `app/state/memory.ts` (pure + unit-tested);
 * this component only renders the current verdict.
 */

import { useMemo } from 'react';
import { useAppState } from '../app/state/hooks';
import { computeMemoryPressureWarning, computePixelBudgetNotice } from '../app/state/memory';

export function MemoryWarningBanner() {
  const { state, actions } = useAppState();

  const warning = useMemo(
    () => computeMemoryPressureWarning(state.sprites, state.settings),
    [state.sprites, state.settings],
  );

  // WP7: when the memory-pressure heuristic stays quiet (e.g. a large set
  // packed multi-bin under the raw-memory ceiling), still surface the §4
  // pixel-budget warning so large-set users see the capacity notice.
  const budgetNotice = useMemo(
    () => (warning ? null : computePixelBudgetNotice(state.sprites, state.settings)),
    [state.sprites, state.settings, warning],
  );

  const active = warning ?? budgetNotice;

  if (!active || state.ui.memoryWarningDismissed) return null;

  return (
    <div
      className="memory-banner"
      data-testid="memory-warning-banner"
      role="status"
      aria-live="polite"
    >
      <span className="memory-banner-icon" aria-hidden="true">
        ⚠
      </span>
      <span className="memory-banner-text">{active.message}</span>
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
