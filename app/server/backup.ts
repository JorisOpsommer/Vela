// Daily snapshots of the account database (users, sessions, watchlists, layouts, drawings)
// into DATA_DIR/backups, newest seven kept. The market cache is not backed up: it refills
// itself from the providers.
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db';

const DAY_MS = 86_400_000;
const NAME = /^vela-(\d{4}-\d{2}-\d{2})\.sqlite$/;

export interface BackupOptions {
    /** Snapshots kept (oldest removed first). */
    keep?: number;
    now?: () => number;
}

/** Write today's snapshot unless it exists, then prune. Returns the file written, or null. */
export function backupOnce(db: Db, dir: string, opts: BackupOptions = {}): string | null {
    const keep = Math.max(1, opts.keep ?? 7);
    const day = new Date((opts.now ?? Date.now)()).toISOString().slice(0, 10);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `vela-${day}.sqlite`);
    let written: string | null = null;
    if (!fs.existsSync(file)) {
        // Into a temporary name first: a crash mid-copy must never leave a file that looks complete.
        const tmp = `${file}.partial`;
        fs.rmSync(tmp, { force: true });
        db.prepare('VACUUM INTO ?').run(tmp);
        fs.renameSync(tmp, file);
        written = file;
    }
    const snapshots = fs
        .readdirSync(dir)
        .filter((f) => NAME.test(f))
        .sort();
    for (const old of snapshots.slice(0, Math.max(0, snapshots.length - keep))) fs.rmSync(path.join(dir, old), { force: true });
    return written;
}

/** Snapshot now if today has none, and check again every six hours (at most one file a day). */
export function startBackups(db: Db, dataDir: string, log: { info(msg: string): void; warn(msg: string): void }, opts: BackupOptions = {}): () => void {
    const dir = path.join(dataDir, 'backups');
    const run = () => {
        try {
            const file = backupOnce(db, dir, opts);
            if (file) log.info(`database backup written: ${path.basename(file)}`);
        } catch (err) {
            log.warn(`database backup failed: ${(err as Error).message}`);
        }
    };
    run();
    const timer = setInterval(run, DAY_MS / 4);
    timer.unref();
    return () => clearInterval(timer);
}
