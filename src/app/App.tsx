/**
 * App shell (SPEC §3): three-pane desktop layout — top bar, sprite list /
 * atlas preview / settings, status bar — wrapped in the state provider.
 *
 * The whole window is a drop target: files and folders dropped anywhere go
 * through `collectEntriesFromDataTransfer` (SPEC §4), with a visible
 * overlay while dragging.
 */

import { useEffect, useRef, useState } from 'react';
import { AppStateProvider } from './state/AppStateContext';
import { useAppState } from './state/hooks';
import { TopBar } from '../components/TopBar';
import { SpriteList } from '../components/SpriteList';
import { PreviewCanvas } from '../components/PreviewCanvas';
import { SettingsPanel } from '../components/SettingsPanel';
import { MemoryWarningBanner } from '../components/MemoryWarningBanner';
import { StatusBar } from '../components/StatusBar';
import { collectEntriesFromDataTransfer, type DataTransferLike } from '../core/ingest/acquisition';

export function App() {
  return (
    <AppStateProvider>
      <AppShell />
    </AppStateProvider>
  );
}

function AppShell() {
  const { actions } = useAppState();
  const [dragging, setDragging] = useState(false);
  // Enter/leave counter: child elements fire enter/leave as the pointer
  // moves between them, so only the zero-crossing matters.
  const dragDepth = useRef(0);

  useEffect(() => {
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (event: DragEvent) => {
      event.preventDefault();
      if (!hasFiles(event)) return;
      dragDepth.current += 1;
      setDragging(true);
    };

    const onDragLeave = (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };

    const onDragOver = (event: DragEvent) => {
      // Required for the drop to fire; allow dropping anywhere.
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };

    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const dataTransfer = event.dataTransfer;
      if (!dataTransfer) return;
      void (async () => {
        const inputs = await collectEntriesFromDataTransfer(
          dataTransfer as unknown as DataTransferLike,
        );
        await actions.importFiles(inputs);
      })();
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [actions]);

  return (
    <div className="app-shell">
      <TopBar />
      <main className="app-main">
        <SpriteList />
        <PreviewCanvas />
        <SettingsPanel />
      </main>
      <MemoryWarningBanner />
      <StatusBar />
      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <span>Drop images, folders, or ZIPs to import</span>
        </div>
      )}
    </div>
  );
}