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
