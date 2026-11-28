import { describe, expect, it } from 'vitest';
import { chartUrl, readLinkedChart } from '../web/lib/url-state';

describe('the chart in the address bar', () => {
    it('reads the symbol and timeframe a link names', () => {
        expect(readLinkedChart('?symbol=NASDAQ:NVDA&tf=240')).toEqual({ symbol: 'NASDAQ:NVDA', timeframe: '240' });
        expect(readLinkedChart('?symbol=BRK.B')).toEqual({ symbol: 'BRK.B' });
        expect(readLinkedChart('?tf=D')).toEqual({ timeframe: 'D' });
        expect(readLinkedChart('')).toEqual({});
    });

    it('drops values that are not a symbol or a timeframe', () => {
        expect(readLinkedChart('?symbol=%3Cscript%3E&tf=1D%3Bdrop')).toEqual({});
        expect(readLinkedChart(`?symbol=${'A'.repeat(41)}`)).toEqual({});
    });

    it('writes an address that reads back as the same chart', () => {
        const url = chartUrl('/', { symbol: 'NYSE:BA', timeframe: '60' });
        expect(url).toBe('/?symbol=NYSE%3ABA&tf=60');
        expect(readLinkedChart(url.slice(1))).toEqual({ symbol: 'NYSE:BA', timeframe: '60' });
        expect(chartUrl('/', {})).toBe('/');
    });
});
