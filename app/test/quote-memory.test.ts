import { describe, expect, it } from 'vitest';
import { prefersQuote, recallQuotes, rememberQuotes, type RememberedQuote } from '../web/lib/quote-memory';

function memoryStore(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const live = (symbol: string, price: number): RememberedQuote => ({ symbol, price, change: 1, changePct: 0.5, time: 1000 });

describe('the watchlist remembers its last prices', () => {
    it('brings back a live price as cached, dated when it was saved', () => {
        const store = memoryStore();
        rememberQuotes(store, [live('BA', 167.21)], 5000);
        expect(recallQuotes(store)).toEqual([{ symbol: 'BA', price: 167.21, change: 1, changePct: 0.5, time: 1000, asOf: 5000 }]);
    });

    it('keeps the date of a price that was already cached when saved', () => {
        const store = memoryStore();
        rememberQuotes(store, [{ ...live('TTF', 84.85), asOf: 3000 }], 5000);
        expect(recallQuotes(store)[0]!.asOf).toBe(3000);
    });

    it('skips what it cannot read and survives blocked storage', () => {
        const store = memoryStore();
        store.data.set('vela.watchlist.quotes', JSON.stringify({ at: 1, quotes: [{ symbol: 'X' }, live('OK', 2), null] }));
        expect(recallQuotes(store).map((q) => q.symbol)).toEqual(['OK']);
        store.data.set('vela.watchlist.quotes', '{not json');
        expect(recallQuotes(store)).toEqual([]);
        const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
        expect(recallQuotes(blocked)).toEqual([]);
        expect(() => rememberQuotes(blocked, [live('BA', 1)])).not.toThrow();
        expect(recallQuotes(null)).toEqual([]);
    });

    it('lets a live price replace anything, and a cached one only an older cached one', () => {
        const cached = (asOf: number): RememberedQuote => ({ ...live('BA', 1), asOf });
        expect(prefersQuote(undefined, cached(1))).toBe(true);
        expect(prefersQuote(cached(1), cached(2))).toBe(true);
        expect(prefersQuote(cached(2), cached(1))).toBe(false);
        expect(prefersQuote(cached(2), live('BA', 2))).toBe(true);
        expect(prefersQuote(live('BA', 2), cached(9))).toBe(false);
    });
});
