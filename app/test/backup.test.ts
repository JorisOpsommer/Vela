import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { backupOnce } from '../server/backup';
import { openDbAt } from '../server/db';

const dirs: string[] = [];
afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vela-backup-'));
    dirs.push(d);
    return d;
}

describe('database backups', () => {
    it('writes one readable snapshot a day and keeps the newest ones', () => {
        const root = tmpDir();
        const db = openDbAt(path.join(root, 'vela.sqlite'));
        db.exec("CREATE TABLE probe (v TEXT); INSERT INTO probe VALUES ('kept')");
        const dir = path.join(root, 'backups');
        const day = (d: number) => () => Date.UTC(2026, 10, d, 12);

        expect(backupOnce(db, dir, { now: day(1), keep: 3 })).toMatch(/vela-2026-11-01\.sqlite$/);
        expect(backupOnce(db, dir, { now: day(1), keep: 3 })).toBeNull(); // the same day: nothing new
        for (const d of [2, 3, 4, 5]) backupOnce(db, dir, { now: day(d), keep: 3 });

        expect(fs.readdirSync(dir).sort()).toEqual(['vela-2026-11-03.sqlite', 'vela-2026-11-04.sqlite', 'vela-2026-11-05.sqlite']);
        const copy = new DatabaseSync(path.join(dir, 'vela-2026-11-05.sqlite'), { readOnly: true });
        expect(copy.prepare('SELECT v FROM probe').get()).toEqual({ v: 'kept' });
        copy.close();
        db.close();
    });
});
