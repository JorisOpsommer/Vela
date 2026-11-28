// The chart on show lives in the address bar (`/?symbol=NVDA&tf=D`), so a reload or a shared
// link opens that chart. Kept apart from the workspace so the parsing can be tested alone.

const SYMBOL_RE = /^[A-Za-z0-9.:^=/ -]{1,40}$/;
const TIMEFRAME_RE = /^[0-9]{0,4}[A-Za-z]{0,2}$/;

export interface LinkedChart {
    symbol?: string;
    timeframe?: string;
}

/** The chart a URL's query names. Values that are not a plausible symbol or timeframe are dropped. */
export function readLinkedChart(search: string): LinkedChart {
    const q = new URLSearchParams(search);
    const symbol = q.get('symbol')?.trim();
    const timeframe = q.get('tf')?.trim();
    return {
        ...(symbol && SYMBOL_RE.test(symbol) ? { symbol } : {}),
        ...(timeframe && TIMEFRAME_RE.test(timeframe) ? { timeframe } : {}),
    };
}

/** The address of a chart: the path with only `symbol` and `tf` in its query. */
export function chartUrl(path: string, chart: LinkedChart): string {
    const q = new URLSearchParams();
    if (chart.symbol) q.set('symbol', chart.symbol);
    if (chart.timeframe) q.set('tf', chart.timeframe);
    const s = q.toString();
    return s ? `${path}?${s}` : path;
}

interface ChartSource {
    readonly active: { readonly symbol: string; readonly timeframe: string };
    on(event: 'state:changed' | 'cell:active', handler: () => void): () => void;
}

/** Mirror the active chart into the address bar. Replaces the entry instead of adding one,
 *  so switching symbols does not fill the back button's history. */
export function followChartInUrl(ws: ChartSource): void {
    const sync = (): void => {
        const { symbol, timeframe } = ws.active;
        if (!symbol) return;
        const next = chartUrl(location.pathname, { symbol, timeframe });
        if (next !== location.pathname + location.search) history.replaceState(history.state, '', next);
    };
    ws.on('state:changed', sync);
    ws.on('cell:active', sync);
    sync();
}
