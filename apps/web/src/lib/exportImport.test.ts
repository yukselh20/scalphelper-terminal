import { defaultWorkspace, defaultWorkspaceFile, templatePane, type WorkspaceFile } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { exportFileName, exportText, readImport } from './exportImport';

const file = (): WorkspaceFile => {
  let n = 0;
  return defaultWorkspaceFile(() => `id${++n}`);
};

describe('exportFileName', () => {
  it('names the file after the day', () => {
    expect(exportFileName(new Date(2026, 10, 16, 23, 59))).toBe('scalphelper-workspace-2026-11-16.json');
    expect(exportFileName(new Date(2027, 0, 5))).toBe('scalphelper-workspace-2027-01-05.json');
  });
});

describe('export and import', () => {
  it('round-trips the whole file', () => {
    const original = { ...file(), rev: 7 };
    const text = exportText(original);
    expect(text).toContain('\n  "version": 2');
    const read = readImport(text);
    expect(read).toEqual({ ok: true, file: original });
  });

  it('refuses text that is not JSON', () => {
    expect(readImport('hello')).toEqual({ ok: false, error: 'Not a JSON file' });
  });

  it('refuses a 2a workspace with a sentence naming the problem', () => {
    const read = readImport(JSON.stringify(defaultWorkspace(() => 'x')));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error).toMatch(/version/);
  });

  it('refuses a tab with 17 panes, naming where', () => {
    const f = file();
    const state = f.layouts[0]!.state;
    const tab = state.tabs[0]!;
    let n = 0;
    const panes = Array.from({ length: 17 }, () => templatePane('1m', () => `p${++n}`));
    const big = { ...f, layouts: [{ ...f.layouts[0]!, state: { ...state, tabs: [{ ...tab, panes }] } }] };
    const read = readImport(JSON.stringify(big));
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error).toMatch(/panes/);
  });

  it('keeps a symbol Binance does not list and an indicator it does not know', () => {
    const f = file();
    const state = f.layouts[0]!.state;
    const tab = state.tabs[0]!;
    const pane = { ...tab.panes[0]!, indicators: [...tab.panes[0]!.indicators, { id: 'future-1', defId: 'from-a-later-version', params: {}, visible: true }] };
    const odd = { ...f, layouts: [{ ...f.layouts[0]!, state: { ...state, tabs: [{ ...tab, symbolId: 'NOSUCHUSDT_PERP', panes: [pane, ...tab.panes.slice(1)] }] } }] };
    const read = readImport(JSON.stringify(odd));
    expect(read.ok).toBe(true);
    if (read.ok) {
      const t = read.file.layouts[0]!.state.tabs[0]!;
      expect(t.symbolId).toBe('NOSUCHUSDT_PERP');
      expect(t.panes[0]!.indicators.at(-1)!.defId).toBe('from-a-later-version');
    }
  });
});
