// Government bond yields from official statistics feeds (no key): FRED for US Treasuries,
// the Deutsche Bundesbank for Bunds. Each publishes one closing yield per business day,
// so only daily and longer timeframes exist. A day's bar opens at the previous close, so
// the daily candle shows the day's move; weekly and monthly bars fold those days into
// real OHLC.
import type { Bridge, BarRequest, CatalogEntry, OHLCV, Quote } from '../types';
import { UpstreamError } from '../types';
import { TokenBucket, TtlCache, fetchText } from '../limits';
import { aggregate, clip, zonedMidnight, type Timeframe } from '../timeframes';

const DAY_MS = 86_400_000;
/** The whole history is refetched this often; the recent tail far more often. */
const HISTORY_TTL_MS = 12 * 3_600_000;
const TAIL_TTL_MS = 30 * 60_000;
const TAIL_DAYS = 40;

interface Feed {
    url(series: string, start: string): string;
    headers?: Record<string, string>;
}

/** Ticker prefix → feed. The rest of the ticker is the feed's own series key. */
const FEEDS: Record<string, Feed> = {
    fred: { url: (s, start) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(s)}&cosd=${start}` },
    bundesbank: {
        url: (s, start) => `https://api.statistiken.bundesbank.de/rest/data/${s}?startPeriod=${start}`,
        headers: { Accept: 'application/vnd.sdmx.data+csv;version=1.0.0' },
    },
};

export interface Observation {
    date: string;
    value: number;
}

/**
 * Daily observations from a statistics CSV: FRED's `observation_date,SERIES` or SDMX-CSV
 * (`TIME_PERIOD` / `OBS_VALUE` columns, `,` or `;` separated). Days without a value (`.`
 * or empty: holidays) are skipped.
 */
export function parseObservations(csv: string): Observation[] {
    const lines = csv.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length === 0) return [];
    const sep = lines[0]!.includes(';') ? ';' : ',';
    const head = lines[0]!.split(sep).map((h) => h.trim());
    let di = head.indexOf('TIME_PERIOD');
    let vi = head.indexOf('OBS_VALUE');
    if (di < 0 || vi < 0) [di, vi] = [0, 1];
    const out: Observation[] = [];
    for (const line of lines.slice(1)) {
        const cells = line.split(sep);
        const date = cells[di]?.trim() ?? '';
        const raw = cells[vi]?.trim() ?? '';
        const value = Number(raw);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || raw === '' || raw === '.' || !Number.isFinite(value)) continue;
        out.push({ date, value });
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** One bar per observation, stamped at local midnight in `timeZone`, opening at the previous close. */
export function dailyBars(obs: readonly Observation[], timeZone: string): OHLCV[] {
    const out: OHLCV[] = [];
    let prev: number | null = null;
    for (const o of obs) {
        const [y, m, d] = o.date.split('-').map(Number) as [number, number, number];
        const open = prev ?? o.value;
        out.push({ time: zonedMidnight(timeZone, y, m - 1, d), open, high: Math.max(open, o.value), low: Math.min(open, o.value), close: o.value, volume: 0 });
        prev = o.value;
    }
    return out;
}

function splitTicker(ticker: string): { feed: Feed; series: string } {
    const i = ticker.indexOf(':');
    const feed = i > 0 ? FEEDS[ticker.slice(0, i)] : undefined;
    if (!feed) throw new UpstreamError(`Unknown yield series ${ticker}`, 404);
    return { feed, series: ticker.slice(i + 1) };
}

export class RatesBridge implements Bridge {
    readonly id = 'rates' as const;
    readonly pollMs = 30 * 60_000;
    private readonly bucket = new TokenBucket(20, 2, 'rates');
    private readonly cache = new TtlCache<Observation[]>(50, 'rates');

    supports(tf: Timeframe): boolean {
        return tf.unit !== 'minute';
    }

    async getBars(ticker: string, tf: Timeframe, req: BarRequest, entry: CatalogEntry): Promise<OHLCV[]> {
        if (!this.supports(tf)) throw new UpstreamError('Bond yields are published once per business day — pick 1D or higher.', 400);
        const bars = aggregate(dailyBars(await this.series(ticker), entry.timezone), tf, entry.timezone);
        return clip(bars, { from: req.from, to: req.to, limit: req.limit });
    }

    /** Last close against the one before. */
    async quotes(tickers: string[], entries: CatalogEntry[]): Promise<Map<string, Quote>> {
        const out = new Map<string, Quote>();
        await Promise.all(
            tickers.map(async (t, i) => {
                const bars = dailyBars(await this.series(t).catch(() => []), entries[i]?.timezone ?? 'Etc/UTC');
                const cur = bars[bars.length - 1];
                if (cur) out.set(t, { price: cur.close, prevClose: bars[bars.length - 2]?.close ?? null, time: cur.time });
            }),
        );
        return out;
    }

    /** The full history, with the recent weeks refreshed on a shorter clock. */
    private async series(ticker: string): Promise<Observation[]> {
        const [history, tail] = await Promise.all([
            this.cache.wrap(`${ticker}|all`, HISTORY_TTL_MS, () => this.fetch(ticker, '1950-01-01', 'history')),
            this.cache.wrap(`${ticker}|tail`, TAIL_TTL_MS, () => this.fetch(ticker, new Date(Date.now() - TAIL_DAYS * DAY_MS).toISOString().slice(0, 10), 'tail')),
        ]);
        const first = tail[0]?.date;
        return first ? [...history.filter((o) => o.date < first), ...tail] : history;
    }

    private async fetch(ticker: string, start: string, tag: string): Promise<Observation[]> {
        const { feed, series } = splitTicker(ticker);
        await this.bucket.take(60_000);
        const csv = await fetchText(feed.url(series, start), { headers: feed.headers, timeoutMs: 45_000, bridge: 'rates', tag: `${ticker.slice(0, ticker.indexOf(':'))}:${tag}` });
        return parseObservations(csv);
    }
}
