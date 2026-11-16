import { toBinanceSymbol } from './symbolId';
import type { SymbolInfo } from './types';
import { FILE_LIMITS, nameError, type WorkspaceFile } from './workspaceFile';

/** A user's list of coins, in the user's order (it is a stepping queue). */
export interface SymbolList {
  id: string;
  name: string;
  /** Symbol ids. */
  symbols: string[];
}

/** The list that exists from the start and can be neither renamed nor deleted. */
export const SIGNALS_LIST_ID = 'signals';
/** `activeListId` of the full futures watchlist, which is not a SymbolList. */
export const FUTURES_LIST_ID = 'futures';

// ---- paste parser --------------------------------------------------------------------------

const SEPARATORS = /[\s,;]+/;
const LEADING = /^[$#(]+/;
const TRAILING = /[.,;:!?)]+$/;
const SUFFIXES = ['.P', '-PERP', '_PERP'];
const PREFIXES = ['1000', '1000000'];

function lookup(symbols: SymbolInfo[]) {
  const bySymbol = new Map<string, string>();
  const byBase = new Map<string, SymbolInfo>();
  for (const s of symbols) {
    bySymbol.set(toBinanceSymbol(s.id).toUpperCase(), s.id);
    const base = s.base.toUpperCase();
    const known = byBase.get(base);
    // Where a base asset has more than one contract, the USDT one wins.
    if (!known || (known.quote !== 'USDT' && s.quote === 'USDT')) byBase.set(base, s);
  }
  return {
    symbol: (token: string) => bySymbol.get(token),
    base: (token: string) => byBase.get(token)?.id,
  };
}

function stripped(token: string): string {
  let out = token.replace(/\//g, '');
  for (const suffix of SUFFIXES) {
    if (out.endsWith(suffix) && out.length > suffix.length) {
      out = out.slice(0, -suffix.length);
      break;
    }
  }
  return out;
}

/**
 * Coins pasted as text (a chat message, a column of symbols): separated by commas, semicolons or
 * white space. Each token is matched as an exact Binance symbol, then without `/` and a `.P`,
 * `-PERP` or `_PERP` suffix, then as a base asset, then as a base asset with a 1000 or 1000000
 * prefix. `ids` are in pasted order without repeats; `notFound` holds the tokens as typed.
 */
export function parseSymbolPaste(text: string, symbols: SymbolInfo[]): { ids: string[]; notFound: string[] } {
  const find = lookup(symbols);
  const ids: string[] = [];
  const notFound: string[] = [];
  for (const raw of text.split(SEPARATORS)) {
    if (raw === '') continue;
    const token = raw.replace(LEADING, '').replace(TRAILING, '').toUpperCase();
    let id: string | undefined;
    if (token !== '') {
      const plain = stripped(token);
      id = find.symbol(token) ?? find.symbol(plain) ?? find.base(plain);
      for (const prefix of PREFIXES) id ??= find.base(prefix + plain);
    }
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else if (!notFound.includes(raw)) {
      notFound.push(raw);
    }
  }
  return { ids, notFound };
}

// ---- list actions --------------------------------------------------------------------------

const mapList = (file: WorkspaceFile, listId: string, fn: (list: SymbolList) => SymbolList): WorkspaceFile => {
  const list = file.lists.find((l) => l.id === listId);
  if (!list) return file;
  const next = fn(list);
  return next === list ? file : { ...file, lists: file.lists.map((l) => (l === list ? next : l)) };
};

/** A new empty list, which becomes the viewed one. */
export function addList(file: WorkspaceFile, name: string, newId: () => string): WorkspaceFile | { error: string } {
  if (file.lists.length >= FILE_LIMITS.lists) return { error: `There can be at most ${FILE_LIMITS.lists} lists.` };
  const error = nameError(name, file.lists.map((l) => l.name), 'list');
  if (error) return { error };
  const list: SymbolList = { id: newId(), name: name.trim(), symbols: [] };
  return { ...file, lists: [...file.lists, list], activeListId: list.id };
}

export function renameList(file: WorkspaceFile, listId: string, name: string): WorkspaceFile | { error: string } {
  if (listId === SIGNALS_LIST_ID) return { error: 'The Signals list cannot be renamed.' };
  const list = file.lists.find((l) => l.id === listId);
  if (!list) return file;
  const error = nameError(name, file.lists.filter((l) => l !== list).map((l) => l.name), 'list');
  if (error) return { error };
  return mapList(file, listId, (l) => (l.name === name.trim() ? l : { ...l, name: name.trim() }));
}

/** Not Signals. When the viewed list goes, the futures watchlist is shown. */
export function deleteList(file: WorkspaceFile, listId: string): WorkspaceFile {
  if (listId === SIGNALS_LIST_ID || !file.lists.some((l) => l.id === listId)) return file;
  return { ...file, lists: file.lists.filter((l) => l.id !== listId), activeListId: file.activeListId === listId ? FUTURES_LIST_ID : file.activeListId };
}

/** Adds the ids not yet in the list, in order, up to 2,000 symbols. */
export function appendToList(file: WorkspaceFile, listId: string, ids: string[]): WorkspaceFile {
  return mapList(file, listId, (list) => {
    const have = new Set(list.symbols);
    const added: string[] = [];
    for (const id of ids) {
      if (have.size >= FILE_LIMITS.listSymbols) break;
      if (have.has(id)) continue;
      have.add(id);
      added.push(id);
    }
    return added.length === 0 ? list : { ...list, symbols: [...list.symbols, ...added] };
  });
}

export function removeFromList(file: WorkspaceFile, listId: string, symbolId: string): WorkspaceFile {
  return mapList(file, listId, (list) => (list.symbols.includes(symbolId) ? { ...list, symbols: list.symbols.filter((s) => s !== symbolId) } : list));
}

export function clearList(file: WorkspaceFile, listId: string): WorkspaceFile {
  return mapList(file, listId, (list) => (list.symbols.length === 0 ? list : { ...list, symbols: [] }));
}

/** 'futures' or the id of an existing list. */
export function setActiveList(file: WorkspaceFile, listId: string): WorkspaceFile {
  if (file.activeListId === listId) return file;
  if (listId !== FUTURES_LIST_ID && !file.lists.some((l) => l.id === listId)) return file;
  return { ...file, activeListId: listId };
}
