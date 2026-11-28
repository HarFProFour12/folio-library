import {readFile, readdir} from 'node:fs/promises';
import {pool, transaction, hashPassword, usernamePattern} from './db.js';

try {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL first.');
  const [action, user] = process.argv.slice(2);
  if (action === 'migrate') {
    const dir = new URL('../database/migrations/', import.meta.url);
    const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort();
    await transaction(async db => {
      await db.query('SELECT pg_advisory_xact_lock(31752)');
      await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (filename text PRIMARY KEY, applied_at timestamptz DEFAULT now())');
      for (const file of files) {
        if ((await db.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [file])).rowCount) continue;
        await db.query(await readFile(new URL(file, dir), 'utf8'));
        await db.query('INSERT INTO schema_migrations(filename) VALUES ($1)', [file]);
        console.log('Applied', file);
      }
    });
  } else if (action === 'admin' && usernamePattern.test(user ?? '')) {
    // A generated password avoids shell history and accidental argument disclosure.
    const {token} = await import('./db.js');
    const password = token();
    await pool.query("INSERT INTO librarians(username,password_hash,role) VALUES ($1,$2,'admin')", [user, await hashPassword(password)]);
    console.log('Initial one-time-display password:', password);
  } else throw new Error('Use npm run migrate or npm run admin -- <username>.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
