import pg from 'pg';
import {promisify} from 'node:util';
import {randomBytes, scrypt, timingSafeEqual, createHash} from 'node:crypto';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  connectionTimeoutMillis: 15000,
  statement_timeout: 15000,
  options: '-c timezone=UTC',
});
pool.on('error', error => console.error('Idle database connection:', error.message));
export const query = (sql, params) => pool.query(sql, params);
export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const derive = promisify(scrypt);
const options = {N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024};
export const token = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 64, options);
  return salt + ':' + key.toString('hex');
}
const dummy = '0'.repeat(32) + ':' + '0'.repeat(128);
export async function verifyPassword(password, hash = dummy) {
  const [salt, key] = hash.split(':');
  return timingSafeEqual(await derive(password, salt, 64, options), Buffer.from(key, 'hex'));
}
export const usernamePattern = /^[a-z0-9_.-]{3,40}$/;
