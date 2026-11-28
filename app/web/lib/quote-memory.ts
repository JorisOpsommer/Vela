// The watchlist's last prices, kept in the browser so a page load paints them at once, greyed
// as cached, before the server answers. Kept apart from the DOM so the rules can be tested alone.

const KEY = 'vela.watchlist.quotes';
const MAX = 400;

/** The fields of a quote the watchlist paints. `asOf` marks a cached price: when it was fetched. */
export interface RememberedQuote {
    symbol: string;
    price: number;
    change: number | null;
    changePct: number | null;
    time: number;
    asOf?: number;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v: unknown): number | null => (num(v) ? v : null);

/** The remembered quotes, each marked cached as of when it was saved. Anything unreadable is skipped. */
export function recallQuotes(store: Pick<Storage, 'getItem'> | null): RememberedQuote[] {
    let raw: string | null = null;
    try {
        raw = store?.getItem(KEY) ?? null;
    } catch {
        return [];
    }
    if (!raw) return [];
    try {
        const saved = JSON.parse(raw) as { at?: unknown; quotes?: unknown };
        if (!num(saved.at) || !Array.isArray(saved.quotes)) return [];
        const at = saved.at;
        const out: RememberedQuote[] = [];
        for (const q of saved.quotes.slice(0, MAX) as Array<Record<string, unknown>>) {
            if (!q || typeof q.symbol !== 'string' || !num(q.price) || !num(q.time)) continue;
            out.push({ symbol: q.symbol, price: q.price, change: numOrNull(q.change), changePct: numOrNull(q.changePct), time: q.time, asOf: num(q.asOf) ? q.asOf : at });
        }
        return out;
    } catch {
        return [];
    }
}

/** Save the quotes for the next page load. Storage that is full or blocked keeps the old copy. */
export function rememberQuotes(store: Pick<Storage, 'setItem'> | null, quotes: Iterable<RememberedQuote>, now = Date.now()): void {
    const rows = [...quotes].slice(0, MAX).map((q) => ({ symbol: q.symbol, price: q.price, change: q.change, changePct: q.changePct, time: q.time, ...(q.asOf != null ? { asOf: q.asOf } : {}) }));
    try {
        store?.setItem(KEY, JSON.stringify({ at: now, quotes: rows }));
    } catch {
        // Private mode or a full quota: the next load waits for the server instead.
    }
}

/** Whether `incoming` should replace `current` on screen: a live price always does; a cached
 *  one only replaces nothing or an older cached one. */
export function prefersQuote(current: RememberedQuote | undefined, incoming: RememberedQuote): boolean {
    if (!current) return true;
    if (incoming.asOf == null) return true;
    if (current.asOf == null) return false;
    return incoming.asOf >= current.asOf;
}

/** The browser's storage, or null where it is blocked. */
export function browserStore(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}
