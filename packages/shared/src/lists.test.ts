import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FUTURES_LIST_ID,
  SIGNALS_LIST_ID,
  addList,
  appendToList,
  clearList,
  deleteList,
  parseSymbolPaste,
  removeFromList,
  renameList,
  setActiveList,
} from './lists';
import type { SymbolInfo } from './types';
import { FILE_LIMITS, defaultWorkspaceFile, type WorkspaceFile } from './workspaceFile';

// The trading perpetuals of the recorded exchangeInfo, plus a few coins the recording does not
// have (THE, AGT, 1000000MOG) and a USDC contract to check that USDT wins.
const exchangeInfo = JSON.parse(readFileSync(join(process.cwd(), 'fixtures', 'exchangeInfo.json'), 'utf8'));
const info = (symbol: string, base: string, quote = 'USDT'): SymbolInfo => ({ id: `${symbol}_PERP`, exchange: 'binance', base, quote, priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const SYMBOLS: SymbolInfo[] = [
  info('BTCUSDC', 'BTC', 'USDC'),
  ...exchangeInfo.symbols
    .filter((s: any) => s.status === 'TRADING' && s.quoteAsset === 'USDT' && String(s.contractType).endsWith('PERPETUAL'))
    .map((s: any) => info(s.symbol, s.baseAsset)),
  info('THEUSDT', 'THE'),
  info('AGTUSDT', 'AGT'),
  info('1000000MOGUSDT', '1000000MOG'),
];
const parse = (text: string) => parseSymbolPaste(text, SYMBOLS);

describe('parseSymbolPaste', () => {
  it('matches base assets separated by commas', () => {
    expect(parse('THE, WLD, AGT')).toEqual({ ids: ['THEUSDT_PERP', 'WLDUSDT_PERP', 'AGTUSDT_PERP'], notFound: [] });
  });
  it('matches Binance symbols and their common spellings', () => {
    for (const text of ['THEUSDT', 'the/usdt', 'THEUSDT.P', 'THE/USDT.P', 'theusdt_perp']) expect(parse(text).ids, text).toEqual(['THEUSDT_PERP']);
    expect(parse('WLD-PERP').ids).toEqual(['WLDUSDT_PERP']);
    expect(parse('WLDUSDT_PERP').ids).toEqual(['WLDUSDT_PERP']);
  });
  it('finds coins listed with a 1000 or 1000000 prefix', () => {
    expect(parse('PEPE').ids).toEqual(['1000PEPEUSDT_PERP']);
    expect(parse('1000PEPE').ids).toEqual(['1000PEPEUSDT_PERP']);
    expect(parse('1000PEPEUSDT').ids).toEqual(['1000PEPEUSDT_PERP']);
    expect(parse('MOG').ids).toEqual(['1000000MOGUSDT_PERP']);
  });
  it('splits on new lines, tabs, spaces and semicolons', () => {
    expect(parse('THE\nWLD\tSOL;ETH  AGT\r\nBTC').ids).toEqual(['THEUSDT_PERP', 'WLDUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP', 'AGTUSDT_PERP', 'BTCUSDT_PERP']);
  });
  it('takes the USDT contract when a base asset has more than one', () => {
    expect(parse('BTC').ids).toEqual(['BTCUSDT_PERP']);
    expect(parse('BTCUSDC').ids).toEqual(['BTCUSDC_PERP']);
  });
  it('reads symbols pasted from a chat message', () => {
    expect(parse('$THE').ids).toEqual(['THEUSDT_PERP']);
    expect(parse('#wld').ids).toEqual(['WLDUSDT_PERP']);
    expect(parse('pepe,').ids).toEqual(['1000PEPEUSDT_PERP']);
    expect(parse('BTC.').ids).toEqual(['BTCUSDT_PERP']);
    expect(parse('(SOL) ETH!? AGT:').ids).toEqual(['SOLUSDT_PERP', 'ETHUSDT_PERP', 'AGTUSDT_PERP']);
  });
  it('gives each coin once, in pasted order', () => {
    expect(parse('THE THE THEUSDT')).toEqual({ ids: ['THEUSDT_PERP'], notFound: [] });
    expect(parse('WLD THE wld').ids).toEqual(['WLDUSDT_PERP', 'THEUSDT_PERP']);
  });
  it('gives nothing for an empty paste', () => {
    expect(parse('')).toEqual({ ids: [], notFound: [] });
    expect(parse(' , ')).toEqual({ ids: [], notFound: [] });
  });
  it('lists what matches nothing, as typed and once each', () => {
    expect(parse('XYZ THE $ xyz XYZ')).toEqual({ ids: ['THEUSDT_PERP'], notFound: ['XYZ', '$', 'xyz'] });
    expect(parse('OMG').notFound).toEqual(['OMG']); // settling, not in the symbol list
  });
});

function ids() {
  let n = 0;
  return () => `id${++n}`;
}
const isFile = (value: WorkspaceFile | { error: string }): value is WorkspaceFile => !('error' in value);
const must = (value: WorkspaceFile | { error: string }): WorkspaceFile => {
  if (!isFile(value)) throw new Error(value.error);
  return value;
};
const signals = (file: WorkspaceFile) => file.lists.find((l) => l.id === SIGNALS_LIST_ID)!;

describe('list actions', () => {
  it('appends in order, skipping ids already in the list', () => {
    const file = defaultWorkspaceFile(ids());
    const one = appendToList(file, SIGNALS_LIST_ID, ['A_PERP', 'B_PERP']);
    const two = appendToList(one, SIGNALS_LIST_ID, ['B_PERP', 'C_PERP', 'A_PERP']);
    expect(signals(two).symbols).toEqual(['A_PERP', 'B_PERP', 'C_PERP']);
    expect(appendToList(two, SIGNALS_LIST_ID, ['C_PERP'])).toBe(two);
    expect(appendToList(two, 'nope', ['D_PERP'])).toBe(two);
  });
  it('stops at 2,000 symbols', () => {
    const file = defaultWorkspaceFile(ids());
    const full = appendToList(file, SIGNALS_LIST_ID, Array.from({ length: 1999 }, (_, i) => `S${i}_PERP`));
    const capped = appendToList(full, SIGNALS_LIST_ID, ['X_PERP', 'Y_PERP']);
    expect(signals(capped).symbols).toHaveLength(FILE_LIMITS.listSymbols);
    expect(signals(capped).symbols.at(-1)).toBe('X_PERP');
  });
  it('removes one symbol and clears a list', () => {
    const file = appendToList(defaultWorkspaceFile(ids()), SIGNALS_LIST_ID, ['A_PERP', 'B_PERP']);
    expect(signals(removeFromList(file, SIGNALS_LIST_ID, 'A_PERP')).symbols).toEqual(['B_PERP']);
    expect(removeFromList(file, SIGNALS_LIST_ID, 'Z_PERP')).toBe(file);
    expect(signals(clearList(file, SIGNALS_LIST_ID)).symbols).toEqual([]);
    const empty = clearList(file, SIGNALS_LIST_ID);
    expect(clearList(empty, SIGNALS_LIST_ID)).toBe(empty);
  });
  it('creates a list that becomes the viewed one, with the name rules', () => {
    const newId = ids();
    const file = defaultWorkspaceFile(newId);
    const made = must(addList(file, '  Breakouts ', newId));
    const list = made.lists.at(-1)!;
    expect(list).toEqual({ id: expect.any(String), name: 'Breakouts', symbols: [] });
    expect(made.activeListId).toBe(list.id);
    for (const name of ['', '  ', 'x'.repeat(41), 'signals', 'BREAKOUTS']) {
      const result = addList(made, name, newId);
      expect(isFile(result), name).toBe(false);
      if (!isFile(result)) expect(result.error).toMatch(/\.$/);
    }
  });
  it('refuses a 101st list', () => {
    const newId = ids();
    let file = defaultWorkspaceFile(newId);
    for (let i = 1; i < FILE_LIMITS.lists; i++) file = must(addList(file, `L${i}`, newId));
    expect(file.lists).toHaveLength(100);
    expect(isFile(addList(file, 'One more', newId))).toBe(false);
  });
  it('renames a list but never Signals', () => {
    const newId = ids();
    const made = must(addList(defaultWorkspaceFile(newId), 'Mine', newId));
    const id = made.lists.at(-1)!.id;
    expect(must(renameList(made, id, 'Ours')).lists.at(-1)!.name).toBe('Ours');
    expect(isFile(renameList(made, id, 'Signals'))).toBe(false);
    expect(isFile(renameList(made, SIGNALS_LIST_ID, 'Alerts'))).toBe(false);
  });
  it('deletes a list but never Signals, and a deleted viewed list falls back to Futures', () => {
    const newId = ids();
    const made = must(addList(defaultWorkspaceFile(newId), 'Mine', newId));
    const id = made.lists.at(-1)!.id;
    expect(deleteList(made, SIGNALS_LIST_ID)).toBe(made);
    const gone = deleteList(made, id);
    expect(gone.lists.map((l) => l.id)).toEqual([SIGNALS_LIST_ID]);
    expect(gone.activeListId).toBe(FUTURES_LIST_ID);
    const other = deleteList(setActiveList(made, SIGNALS_LIST_ID), id);
    expect(other.activeListId).toBe(SIGNALS_LIST_ID);
  });
  it('sets the viewed list to Futures or an existing list only', () => {
    const file = defaultWorkspaceFile(ids());
    expect(setActiveList(file, SIGNALS_LIST_ID).activeListId).toBe(SIGNALS_LIST_ID);
    expect(setActiveList(file, FUTURES_LIST_ID)).toBe(file);
    expect(setActiveList(file, 'nope')).toBe(file);
  });
});
