import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {authenticate, changePassword, HttpError, login, PASSWORD_MIN_LENGTH, readBody, route} from './api.js';
import {digest, token, transaction} from './db.js';
import {normalizeLanguage, translate} from '../frontend/locale.js';
import {vendorAssets} from '../scripts/vendor-assets.js';

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before starting the API.');
const port = Number(process.env.PORT || 3000);
const app = new URL(process.env.APP_URL || 'http://localhost:'+port+'/');
if (app.username || app.password || app.search || app.hash || !app.pathname.endsWith('/') ||
    (app.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(app.hostname))) {
  throw new Error('APP_URL must be an HTTPS site URL ending in / (HTTP allowed on localhost).');
}
const standalone = process.env.RENDER_EXTERNAL_URL ? new URL('/',process.env.RENDER_EXTERNAL_URL) : app;
const origins = new Set([app.origin,standalone.origin]);
const assets = new Map([
  ['/', ['index.html','text/html']], ['/index.html',['index.html','text/html']],
  ['/styles.css',['styles.css','text/css']], ['/app.js',['app.js','text/javascript']],
  ['/config.js',['config.js','text/javascript']], ['/signin.js',['signin.js','text/javascript']], ['/password-settings.js',['password-settings.js','text/javascript']], ['/sw.js',['sw.js','text/javascript']],
  ['/capture.js',['capture.js','text/javascript']], ['/batch-store.js',['batch-store.js','text/javascript']], ['/locale.js',['locale.js','text/javascript']], ['/manifest.webmanifest',['manifest.webmanifest','application/manifest+json']],
  ...[180,192,512].map(size => ['/assets/icon-'+size+'.png',['assets/icon-'+size+'.png','image/png']])
]);
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const codePattern = /^[A-Za-z0-9_-]{43}$/;
const challengePattern = /^[a-f0-9]{64}$/;
const htmlEscape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function passwordField(t,label,name,autocomplete,minLength=0) {
  const id = 'field-'+name;
  return `<div class="password-field"><label id="${id}-label" for="${id}">${t(label)}</label>
    <input id="${id}" required autocomplete="${autocomplete}" type="password" name="${name}"
      maxlength="128"${minLength ? ' minlength="'+minLength+'"' : ''} spellcheck="false" autocapitalize="none">
    <button class="icon-button" type="button" hidden aria-controls="${id}" aria-describedby="${id}-label"
      aria-label="${t('Show password')}" title="${t('Show password')}" data-show="${t('Show password')}" data-hide="${t('Hide password')}">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>
        <path class="password-eye-slash" d="M3 3l18 18" hidden/>
      </svg>
    </button></div>`;
}
function signIn(res, challenge, client, language, status = 200, message = '', rememberDevice = false) {
  const t = message => htmlEscape(translate(language,message));
  const alternate = language === 'el' ? 'en' : 'el';
  const languageLink = '/signin?'+new URLSearchParams({challenge,client,lang:alternate});
  const back = new URL(client === 'standalone' ? standalone : app);
  back.searchParams.set('lang',language);
  const destination = client === 'standalone' ? standalone : app;
  res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':csp+' '+destination.origin});
  res.end(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#153d32"><title>${t('Staff sign-in')} · Folio</title><link rel="stylesheet" href="/styles.css"><link rel="icon" href="/assets/icon-192.png"><script defer src="/signin.js?v=11"></script></head>
    <body class="auth"><main class="auth-card"><img src="/assets/icon-192.png" width="64" height="64" alt=""><h1>${t('Staff sign-in')}</h1>
    <p>${t('Sign in with your library staff account.')}</p>
    ${message ? '<p role="alert" class="notice error">'+t(message)+'</p>' : ''}
    <form class="stack" method="post" action="/signin"><input type="hidden" name="challenge" value="${challenge}"><input type="hidden" name="client" value="${client}"><input type="hidden" name="lang" value="${language}">
    <label>${t('Username')}<input required autocomplete="username" name="username" maxlength="40" autocapitalize="none"></label>
    ${passwordField(t,'Password','password','current-password')}
    <label class="check"><input type="checkbox" name="remember_device" value="1"${rememberDevice ? ' checked' : ''}> ${t('Keep me signed in on this device')}</label>
    <button class="primary">${t('Sign in')}</button></form><div class="actions"><a class="text-button" href="${htmlEscape(back.href)}">${t('Back to Folio')}</a>
    <a class="secondary" href="${htmlEscape(languageLink)}" lang="${alternate}">${alternate === 'el' ? 'Ελληνικά' : 'English'}</a></div></main></body></html>`);
}

const server = createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Vary','Origin');
  const json = (status, value) => {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
  };
  try {
    const {pathname,searchParams} = new URL(req.url,'http://localhost');
    if (pathname === '/health' && req.method === 'GET') return json(200,{ok:true});
    if (pathname === '/password-settings' && req.method === 'GET') {
      const language = normalizeLanguage(searchParams.get('lang'));
      const t = message => htmlEscape(translate(language,message));
      const back = new URL(searchParams.get('client') === 'standalone' ? standalone : app);
      back.searchParams.set('lang',language);
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':csp});
      return res.end(`<!doctype html><html lang="${language}"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${t('Change password')} · Folio</title><link rel="stylesheet" href="/styles.css">
        <script defer src="/signin.js?v=11"></script><script type="module" src="/password-settings.js?v=11"></script></head>
        <body class="auth"><main class="auth-card"><h1>${t('Change password')}</h1>
        <p>${t('You’ll stay signed in here. Other devices will need to sign in again.')}</p>
        <form class="stack" method="post" action="/password-settings" hidden>
          ${passwordField(t,'Current password','current_password','current-password')}
          ${passwordField(t,'New password','new_password','new-password',PASSWORD_MIN_LENGTH)}
          ${passwordField(t,'Confirm new password','confirm_password','new-password',PASSWORD_MIN_LENGTH)}
          <button class="primary">${t('Change password')}</button>
        </form><p role="status" id="password-status"></p><a class="secondary" href="${htmlEscape(back.href)}">${t('Back to Folio')}</a></main></body></html>`);
    }
    if (pathname === '/password-settings' && req.method === 'POST') {
      if ((req.headers.origin && req.headers.origin !== standalone.origin) ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
        throw new HttpError(403,'Open the password settings page first.');
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415,'Expected JSON.');
      const body = await readBody(req,4096);
      let data;
      try { data = JSON.parse(body); } catch { throw new HttpError(400,'Invalid JSON.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400,'Expected an object.');
      await changePassword(data);
      return json(200,{});
    }
    if (pathname === '/signin') {
      let challenge = searchParams.get('challenge') ?? '';
      const clientType = value => value === 'standalone' ? 'standalone' : 'web';
      if (req.method === 'GET' && challengePattern.test(challenge)) return signIn(res,challenge,clientType(searchParams.get('client')),normalizeLanguage(searchParams.get('lang')));
      if (req.method === 'POST' && /^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
        // The sign-in form contains no third-party assets and rejects cross-site form submissions.
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new HttpError(403,'Open the sign-in page first.');
        const data = new URLSearchParams(await readBody(req,4096));
        challenge = data.get('challenge') ?? '';
        const client = clientType(data.get('client'));
        const destination = new URL(client === 'standalone' ? standalone : app);
        const language = normalizeLanguage(data.get('lang'));
        const rememberDevice = data.get('remember_device') === '1';
        if (data.has('lang')) destination.searchParams.set('lang',language);
        if (challengePattern.test(challenge)) {
          try {
            const forwarded = process.env.RENDER === 'true' ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() : '';
            const code = await login(data.get('username'),data.get('password'),forwarded || req.socket.remoteAddress,challenge,rememberDevice);
            res.writeHead(303,{Location:destination.href+'#code='+code});
            return res.end();
          } catch (error) {
            if (!(error instanceof HttpError)) console.error('Sign-in database error',error.code);
            return signIn(res,challenge,client,language,error.status || 503,error.status ? error.message : 'Sign-in is temporarily unavailable. Please try again.',rememberDevice);
          }
        }
      }
      throw new HttpError(400,'Start sign-in from the Folio homepage.');
    }
    if (pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && !origins.has(origin)) throw new HttpError(403,'Origin is not allowed.');
      if (origin) res.setHeader('Access-Control-Allow-Origin',origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST, PUT, DELETE, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'});
        return res.end();
      }
      if (pathname === '/api/session' && req.method === 'POST') {
        let data;
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415,'Expected JSON.');
        const body = await readBody(req,4096);
        try { data = JSON.parse(body); } catch { throw new HttpError(400,'Invalid JSON.'); }
        if (typeof data?.code !== 'string' || typeof data?.verifier !== 'string' || !codePattern.test(data.code) || !codePattern.test(data.verifier)) throw new HttpError(400,'Invalid sign-in code.');
        const secret = token();
        const remember = await transaction(async db => {
          const args = [digest(data.code),digest(data.verifier)];
          const {rows:[grant]} = await db.query('SELECT librarian_id,remember_device FROM login_grants WHERE code_hash=$1 AND challenge=$2 AND expires_at>now()',args);
          if (!grant) throw new HttpError(401,'Sign-in expired. Please start again.');
          const {rows:[staff]} = await db.query('SELECT active FROM librarians WHERE id=$1 FOR UPDATE',[grant.librarian_id]);
          const {rowCount} = await db.query('DELETE FROM login_grants WHERE code_hash=$1 AND challenge=$2 AND expires_at>now()',args);
          if (!staff.active || !rowCount) throw new HttpError(401,'Sign-in expired. Please start again.');
          await db.query(`INSERT INTO sessions(token_hash,librarian_id,expires_at)
            VALUES ($1,$2,now()+CASE WHEN $3 THEN interval '30 days' ELSE interval '12 hours' END)`,
          [digest(secret),grant.librarian_id,grant.remember_device]);
          return grant.remember_device;
        });
        return json(200,{token:secret,remember});
      }
      const user = await authenticate(req);
      if (pathname.startsWith('/api/staff') && req.method !== 'GET' && origin && origin !== standalone.origin) {
        throw new HttpError(403,'Open the API-hosted Folio workspace to manage account credentials.');
      }
      const result = await route(req,pathname.slice(4),searchParams,user);
      if (pathname === '/api/cover-ai') {
        if (result.nearLimit) {
          res.setHeader('X-Folio-AI-Allowance','near-limit');
          res.setHeader('Access-Control-Expose-Headers','X-Folio-AI-Allowance');
        }
        return json(200,result.suggestion);
      }
      if (result?.filename && result?.csv) {
        res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="'+result.filename+'"'});
        return res.end('\uFEFF'+result.csv);
      }
      return json(200,result);
    }
    if (req.method === 'GET' && pathname.startsWith('/vendor/')) {
      const name = pathname.slice(8);
      const asset = vendorAssets.get(name);
      if (!asset) throw new HttpError(404,'Asset not found.');
      const content = await readFile(asset);
      const type = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.txt') ? 'text/plain' : 'application/octet-stream';
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'public, max-age=3600'});
      return res.end(content);
    }
    if (req.method === 'GET' && assets.has(pathname)) {
      const [file,type] = assets.get(pathname);
      if (file === 'config.js') {
        res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});
        return res.end("export const API_ORIGIN=location.origin; export const SIGNIN_CLIENT='standalone';");
      }
      const content = await readFile(new URL('../frontend/'+file,import.meta.url));
      res.writeHead(200,{'Content-Type':type+(type.startsWith('text/') ? '; charset=utf-8' : '')});
      return res.end(content);
    }
    throw new HttpError(404,'Page not found.');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error('Request error:',error.code || error.name);
    if (res.headersSent || res.destroyed) return;
    json(error.status || (error.code === '23505' ? 409 : 503),
      {error:error.status ? error.message : error.code === '23505' ? 'That record already exists.' : 'The server is temporarily unavailable. Refresh and check the record before retrying.'});
  }
});
server.requestTimeout = 20000;
server.listen(port,process.env.BIND_HOST || '0.0.0.0',() => console.log('Folio API listening on port '+port));
