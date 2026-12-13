// Daily government bond yields from statistics feeds: CSV parsing, daily bars that open at
// the previous close, longer timeframes folded from them, and no intraday timeframes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RatesBridge, dailyBars, parseObservations } from '../server/market/bridges/rates';
import { Catalog, loadTickerConfig } from '../server/market/catalog';
import { zonedMidnight } from '../server/market/timeframes';
import type { CatalogEntry } from '../server/market/types';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRED = 'observation_date,DGS20\n2026-11-24,5.33\n2026-11-25,5.28\n2026-11-26,\n2026-11-27,5.36\n2026-11-30,5.35\n';
const SDMX = '﻿DATAFLOW;FREQ;TIME_PERIOD;OBS_VALUE;UNIT\nBBK:BBSIS(1.0);D;1997-08-01;.;Prozent\nBBK:BBSIS(1.0);D;2026-12-10;3.57;Prozent\nBBK:BBSIS(1.0);D;2026-12-09;3.57;Prozent\nBBK:BBSIS(1.0);D;2026-12-11;3.56;Prozent\n';

const entry = (timezone: string): CatalogEntry => ({ symbol: 'US20Y', name: 'Yield', class: 'bond', prefix: 'BOND', sources: [], currency: 'USD', timezone, session: '24x7' });

afterEach(() => vi.unstubAllGlobals());

describe('parseObservations', () => {
    it('reads FRED CSV and skips holidays without a value', () => {
        expect(parseObservations(FRED).map((o) => o.date)).toEqual(['2026-11-24', '2026-11-25', '2026-11-27', '2026-11-30']);
    });
    it('reads semicolon SDMX-CSV by column name, sorted, skipping "." values', () => {
        expect(parseObservations(SDMX)).toEqual([
            { date: '2026-12-09', value: 3.57 },
            { date: '2026-12-10', value: 3.57 },
            { date: '2026-12-11', value: 3.56 },
        ]);
    });
});

describe('dailyBars', () => {
    it('stamps local midnight and opens each day at the previous close', () => {
        const bars = dailyBars(parseObservations(FRED), 'America/New_York');
        expect(bars[0]!.time).toBe(zonedMidnight('America/New_York', 2026, 10, 24));
        expect(bars[0]).toMatchObject({ open: 5.33, close: 5.33 });
        expect(bars[1]).toMatchObject({ open: 5.33, high: 5.33, low: 5.28, close: 5.28 });
        expect(bars[2]).toMatchObject({ open: 5.28, high: 5.36, low: 5.28, close: 5.36 });
    });
});

describe('RatesBridge', () => {
    it('serves daily and weekly bars and the last change as a quote', async () => {
        const urls: string[] = [];
        vi.stubGlobal('fetch', async (url: string) => {
            urls.push(url);
            return new Response(FRED, { status: 200 });
        });
        const bridge = new RatesBridge();
        const ny = entry('America/New_York');
        const daily = await bridge.getBars('fred:DGS20', { unit: 'day', n: 1 }, {}, ny);
        expect(daily.map((b) => b.close)).toEqual([5.33, 5.28, 5.36, 5.35]);
        const weekly = await bridge.getBars('fred:DGS20', { unit: 'week', n: 1 }, {}, ny);
        expect(weekly).toHaveLength(2);
        expect(weekly[0]).toMatchObject({ open: 5.33, high: 5.36, low: 5.28, close: 5.36 });
        const q = (await bridge.quotes(['fred:DGS20'], [ny])).get('fred:DGS20');
        expect(q).toMatchObject({ price: 5.35, prevClose: 5.36 });
        expect(urls.every((u) => u.startsWith('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS20'))).toBe(true);
    });
    it('refuses intraday timeframes and unknown feeds', async () => {
        const bridge = new RatesBridge();
        expect(bridge.supports({ unit: 'minute', n: 60 })).toBe(false);
        await expect(bridge.getBars('fred:DGS20', { unit: 'minute', n: 60 }, {}, entry('Etc/UTC'))).rejects.toThrow(/1D or higher/);
        await expect(bridge.getBars('nowhere:X', { unit: 'day', n: 1 }, {}, entry('Etc/UTC'))).rejects.toThrow(/Unknown yield series/);
    });
});

describe('catalog', () => {
    it('routes the configured yields to the rates source and VeChain to Coinbase', () => {
        const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'config');
        const catalog = new Catalog(loadTickerConfig(dir), { alpaca: false, finnhub: false });
        expect(catalog.resolve('US20Y')).toMatchObject({ class: 'bond', sources: [{ bridge: 'rates', ticker: 'fred:DGS20' }] });
        expect(catalog.resolve('DE20Y')?.sources[0]?.bridge).toBe('rates');
        expect(catalog.resolve('VETUSD')).toMatchObject({ class: 'crypto', sources: [{ bridge: 'coinbase', ticker: 'VET-USD' }] });
    });
});
