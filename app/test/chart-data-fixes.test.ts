// Fixes from the chart audit: candles that cannot exist, futures whose daily and intraday
// charts showed different contracts, a period stored twice across a clock change, and a
// power price whose change was measured against the same hour a day earlier.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { foldTradingDays, normalizeBars, zonedWallTime } from '../server/market/timeframes';
import { CacheStore, seriesKey } from '../server/market/cache-store';
import { YahooBridge } from '../server/market/bridges/yahoo';
import { EnergyChartsBridge } from '../server/market/bridges/energycharts';
import type { CatalogEntry, OHLCV } from '../server/market/types';

const NY = 'America/New_York';
const bar = (time: number, close: number, extra: Partial<OHLCV> = {}): OHLCV => ({ time, open: close, high: close, low: close, close, volume: 1, ...extra });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('bar normalization', () => {
    it('widens a high or low that does not contain the open and close', () => {
        const [b] = normalizeBars([{ time: 1, open: 88.87, high: 85.4, low: 84.85, close: 84.85, volume: 0 }]);
        expect(b).toMatchObject({ open: 88.87, high: 88.87, low: 84.85, close: 84.85 });
        const [ok] = normalizeBars([bar(2, 10, { high: 11, low: 9 })]);
        expect(ok).toMatchObject({ high: 11, low: 9 });
    });
});

describe('trading days from intraday bars', () => {
    it('groups by local day and folds a Sunday evening session into Monday', () => {
        const at = (d: number, h: number) => zonedWallTime(NY, 2026, 10, d, h * 3_600_000);
        const days = foldTradingDays(
            [bar(at(20, 10), 3.5, { high: 3.6 }), bar(at(20, 15), 3.4), bar(at(22, 18), 3.7), bar(at(23, 9), 3.8, { low: 3.65 }), bar(at(23, 16), 3.75)],
            NY,
        );
        expect(days.map((d) => d.time)).toEqual([zonedWallTime(NY, 2026, 10, 20, 0), zonedWallTime(NY, 2026, 10, 23, 0)]);
        expect(days[0]).toMatchObject({ open: 3.5, high: 3.6, close: 3.4 });
        expect(days[1]).toMatchObject({ open: 3.7, low: 3.65, close: 3.75 });
    });
});

describe('the cache across a clock change', () => {
    it('keeps one bar per day when a fresh answer stamps the same days at another hour', () => {
        const store = new CacheStore(':memory:');
        const meta = { symbol: 'VIX', tf: 'D', session: 'all', source: 'yahoo' };
        const day = (d: number, hourUtc: number) => Date.UTC(2026, 10, d, hourUtc);
        store.write(meta, [bar(day(2, 6), 21), bar(day(3, 6), 20.8), bar(day(4, 5), 16.6), bar(day(5, 5), 25.0)], { coverTo: day(5, 5), settledTo: day(5, 5), reachesNow: true, depth: 4 });
        store.write(meta, [bar(day(3, 6), 20.8), bar(day(4, 6), 16.6), bar(day(5, 6), 28.2)], { coverTo: day(5, 6), settledTo: day(5, 6), reachesNow: true });
        const stored = store.bars(seriesKey('VIX', 'D', 'all'));
        expect(stored.map((b) => [new Date(b.time).toISOString().slice(5, 13), b.close])).toEqual([
            ['11-02T06', 21],
            ['11-03T06', 20.8],
            ['11-04T06', 16.6],
            ['11-05T06', 28.2],
        ]);
    });

    it('leaves intraday series alone', () => {
        const store = new CacheStore(':memory:');
        const meta = { symbol: 'TTF', tf: '60', session: 'all', source: 'yahoo' };
        store.write(meta, [bar(0, 1), bar(3_600_000, 2), bar(7_200_000, 3)], { coverTo: 7_200_000, settledTo: 7_200_000, reachesNow: false, depth: 3 });
        store.write(meta, [bar(0, 1), bar(7_200_000, 3)], { coverTo: 7_200_000, settledTo: 7_200_000, reachesNow: false });
        expect(store.bars(seriesKey('TTF', '60', 'all'))).toHaveLength(3);
    });
});

/** A Yahoo chart answer: one row per [time, close]. */
function chartAnswer(rows: Array<[number, number]>, tz = NY) {
    return {
        chart: {
            result: [
                {
                    meta: { exchangeTimezoneName: tz, currency: 'USD' },
                    timestamp: rows.map(([t]) => Math.floor(t / 1000)),
                    indicators: { quote: [{ open: rows.map(([, c]) => c), high: rows.map(([, c]) => c), low: rows.map(([, c]) => c), close: rows.map(([, c]) => c), volume: rows.map(() => 10) }] },
                },
            ],
            error: null,
        },
    };
}

describe('a future on the daily and the intraday chart', () => {
    const entry = { symbol: 'NATGAS', class: 'futures', timezone: NY } as unknown as CatalogEntry;

    it('shows the contract the intraday bars show wherever those reach', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.UTC(2026, 10, 27, 20));
        const days = [20, 23, 24, 25, 27];
        // The daily series is still on the expiring contract (3.2); the hourly one rolled (3.6).
        const daily = days.map((d): [number, number] => [zonedWallTime(NY, 2026, 10, d, 9.5 * 3_600_000), 3.2]);
        const hourly = days.flatMap((d) => [10, 12, 14].map((h): [number, number] => [zonedWallTime(NY, 2026, 10, d, h * 3_600_000), 3.6]));
        vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(chartAnswer(url.includes('interval=1d') ? daily : hourly)), { headers: { 'content-type': 'application/json' } }));

        const bars = await new YahooBridge().getBars('NG=F', { unit: 'day', n: 1 }, { from: Date.UTC(2026, 10, 19), limit: 10 }, entry);
        const closes = bars.map((b) => [new Intl.DateTimeFormat('en-CA', { timeZone: NY }).format(b.time), b.close]);
        // The window's first day keeps the daily series; every later day follows the hourly bars.
        expect(closes).toEqual([
            ['2026-11-20', 3.2],
            ['2026-11-23', 3.6],
            ['2026-11-24', 3.6],
            ['2026-11-25', 3.6],
            ['2026-11-27', 3.6],
        ]);
    });
});

describe('a power price in the watchlist', () => {
    it('measures its change from yesterday’s last delivery slot', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const tz = 'Europe/Brussels';
        vi.setSystemTime(zonedWallTime(tz, 2026, 10, 28, 9 * 3_600_000 + 5 * 60_000));
        const slot = (d: number, h: number) => zonedWallTime(tz, 2026, 10, d, h * 3_600_000) / 1000;
        // Yesterday: 402.51 at 09:00, 203.35 in the last slot. Today at 09:00: 216.08.
        const answer = { unix_seconds: [slot(27, 9), slot(27, 23.75), slot(28, 0), slot(28, 9)], price: [402.51, 203.35, 250.15, 216.08] };
        vi.stubGlobal('fetch', async () => new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } }));

        const q = (await new EnergyChartsBridge().quotes(['BE'], [])).get('BE')!;
        expect(q.price).toBe(216.08);
        expect(q.prevClose).toBe(203.35);
    });
});
