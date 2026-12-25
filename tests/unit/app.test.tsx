/**
 * WP5 app-shell unit tests (SPEC §3): the shell renders the heading, the
 * three panes, the status bar, and the import entry points — all inside the
 * state provider. Heavy pack/decode paths never run here (no sprites).
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';

// Vitest runs without `globals: true`, so RTL's auto-cleanup never registers;
// do it explicitly or the DOM accumulates across tests.
afterEach(cleanup);

describe('App shell (WP5)', () => {
  it('renders the sprite-maker heading', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'sprite-maker' })).toBeDefined();
  });

  it('renders the three panes and the status bar', () => {
    render(<App />);
    expect(screen.getByRole('region', { name: 'Sprite list' })).toBeDefined();
    expect(screen.getByRole('region', { name: 'Atlas preview' })).toBeDefined();
    expect(screen.getByRole('complementary', { name: 'Packing settings' })).toBeDefined();
    // Settings `<output>` elements also map to role=status, so verify the
    // status bar among all of them.
    const statuses = screen.getAllByRole('status');
    expect(statuses.some((el) => el.classList.contains('statusbar'))).toBe(true);
  });

  it('exposes the import menu, export, and project actions', () => {
    render(<App />);
    expect(screen.getByRole('button', { name: 'Import sprites' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Export ZIP' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Save project' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Load project' })).toBeDefined();
    // Preset selector is a placeholder until WP6.
    expect(screen.getByRole('combobox', { name: 'Atlas preset' })).toBeDefined();
  });

  it('shows the empty-state hints when no sprites are loaded', () => {
    render(<App />);
    expect(screen.getByText(/No sprites yet/)).toBeDefined();
    expect(screen.getByText(/Pack output appears here/)).toBeDefined();
  });

  it('Export ZIP is disabled before anything is packed', () => {
    render(<App />);
    expect((screen.getByRole('button', { name: 'Export ZIP' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});