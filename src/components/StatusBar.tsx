/**
 * Status bar (SPEC §3 bottom): the last action/result message, the pack
 * lifecycle state, and the transport strategy that produced the current
 * atlas set. `role="status"` + `aria-live` announce changes to AT users.
 */

import { useAppState } from '../app/state/hooks';

export function StatusBar() {
  const { state } = useAppState();
  const { pack, ui } = state;

  const phase =
    pack.status === 'packing'
      ? 'Packing…'
      : pack.status === 'error'
        ? 'Pack failed'
        : pack.status === 'done'
          ? `Packed via ${state.pack.output?.strategy ?? 'worker'}`
          : 'Idle';

  return (
    <footer className="statusbar" role="status" aria-live="polite">
      <span className="status-message">{ui.statusMessage}</span>
      <span className={`status-phase status-phase-${pack.status}`}>{phase}</span>
    </footer>
  );
}