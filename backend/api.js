import {coverAiEnabled, identifyCover, isCoverPhoto, recordCoverUsage} from './cover-ai.js';
import {digest, hashPassword, query, token, transaction, usernamePattern, verifyPassword} from './db.js';

export const PASSWORD_MIN_LENGTH = 9;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const missing = label => fail(404, label + ' not found.');
const conflict = message => fail(409, message);
const invalid = message => fail(400, message);
const formatDate = new Intl.DateTimeFormat('sv-SE', {timeZone: process.env.LIBRARY_TIME_ZONE || 'Europe/Athens', year:'numeric', month:'2-digit', day:'2-digit'});
const today = () => formatDate.format(new Date());

function field(data, key, label, max, required = true) {
  const value = data[key] ?? '';
  if (typeof value !== 'string' || value.includes('\0') || value.trim().length > max || (required && !value.trim())) {
    invalid(label + (required ? ' is required and must be at most ' : ' must be at most ') + max + ' characters.');
  }
  return value.trim();
}
function date(value, required = false) {
  if (!value && !required) return null;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) invalid('Enter a valid date.');
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0,10) !== value) invalid('Enter a valid date.');
  return value;
}
function id(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 2147483647) invalid('Invalid record ID.');
  return Number(value);
}
function copyFields(data) {
  const shelf = field(data, 'shelf_location', 'Shelf', 80, false) || null;
  if (!['Excellent','Good','Fair','Poor'].includes(data.condition)) invalid('Choose a condition.');
  return [shelf, data.condition];
}
const lockBookTitle = (db,title) =>
  db.query("SELECT pg_advisory_xact_lock(31754,hashtext(lower($1)))",[title]);

function bookFields(data) {
  const cover = field(data, 'cover_image', 'Cover image', 220000, false);
  if (cover && !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(cover)) invalid('Upload a JPEG cover.');
  return [
    field(data,'title','Title',240), field(data,'author','Author',240),
    field(data,'publisher','Publisher',240,false), field(data,'description','Description',4000,false),
    cover || null
  ];
}
export async function readBody(req, limit = 240000) {
  if (Number(req.headers['content-length']) > limit) fail(413,'Request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413,'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}
export async function authenticate(req) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
  if (!match) fail(401,'Sign in to continue.');
  const hash = digest(match[1]);
  const {rows:[user]} = await query(
    'SELECT l.id,l.username,l.role FROM sessions s JOIN librarians l ON l.id=s.librarian_id WHERE token_hash=$1 AND expires_at>now() AND active', [hash]
  );
  if (!user) fail(401,'Your session has expired. Sign in again.');
  return {...user, hash};
}

async function allowAttempts(keys,limit) {
  const {rows} = await query(`
    INSERT INTO login_limits(key,attempts,expires_at)
    SELECT key,1,now()+interval '15 minutes' FROM unnest($1::text[]) AS key ORDER BY key
    ON CONFLICT(key) DO UPDATE SET
      attempts=CASE WHEN login_limits.expires_at<=now() THEN 1 ELSE least(login_limits.attempts+1,1000) END,
      expires_at=CASE WHEN login_limits.expires_at<=now() THEN excluded.expires_at ELSE login_limits.expires_at END
    RETURNING attempts`, [keys]);
  return rows.every(row => row.attempts <= limit);
}

async function accountProfile(db,userId) {
  const {rows:[profile]} = await db.query('SELECT id,username,role,profile_image FROM librarians WHERE id=$1',[userId]);
  return {...profile,cover_ai:coverAiEnabled(),can_delete_titles:profile.role==='admin'};
}

async function passwordLink(user) {
  const secret = token();
  await transaction(async db => {
    await db.query('SELECT id FROM librarians WHERE id=$1 FOR UPDATE',[user.id]);
    if (!(await db.query('SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at>now() FOR SHARE',[user.hash])).rowCount) {
      fail(401,'Your session has expired. Sign in again.');
    }
    await db.query('DELETE FROM password_links WHERE expires_at<=now() OR session_hash=$1',[user.hash]);
    await db.query("INSERT INTO password_links VALUES ($1,$2,now()+interval '5 minutes')",[digest(secret),user.hash]);
  });
  return {ticket:secret};
}

const passwordLinkQuery = `SELECT l.id,l.password_hash,s.token_hash FROM password_links p
  JOIN sessions s ON s.token_hash=p.session_hash JOIN librarians l ON l.id=s.librarian_id
  WHERE p.link_hash=$1 AND p.expires_at>now() AND s.expires_at>now() AND l.active`;

export async function changePassword({ticket,current_password,new_password}={}) {
  if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) invalid('Open Password settings again from Folio.');
  if (typeof new_password !== 'string' || new_password.length < PASSWORD_MIN_LENGTH || new_password.length > 128) {
    invalid('Use a new password with 9–128 characters.');
  }
  if (typeof current_password !== 'string' || current_password.length < PASSWORD_MIN_LENGTH || current_password.length > 128) {
    invalid('Your current password is incorrect.');
  }
  if (current_password === new_password) invalid('Choose a password different from your current one.');
  const key = digest(ticket);
  const {rows:[account]} = await query(passwordLinkQuery,[key]);
  if (!account) invalid('Open Password settings again from Folio.');
  const limitKey = digest('password-change:'+account.id);
  if (!await allowAttempts([limitKey],8)) fail(429,'Too many password attempts. Try again in 15 minutes.');
  if (!await verifyPassword(current_password,account.password_hash)) invalid('Your current password is incorrect.');
  const replacement = await hashPassword(new_password);
  await transaction(async db => {
    await db.query('SELECT id FROM librarians WHERE id=$1 FOR UPDATE',[account.id]);
    const {rows:[current]} = await db.query(passwordLinkQuery+' FOR UPDATE OF s',[key]);
    if (!current || current.password_hash !== account.password_hash) invalid('Open Password settings again from Folio.');
    await db.query('UPDATE librarians SET password_hash=$2 WHERE id=$1',[account.id,replacement]);
    await db.query('DELETE FROM sessions WHERE librarian_id=$1 AND token_hash<>$2',[account.id,account.token_hash]);
    await db.query('DELETE FROM login_grants WHERE librarian_id=$1',[account.id]);
    await db.query('DELETE FROM password_links WHERE session_hash=$1',[account.token_hash]);
    await db.query('DELETE FROM login_limits WHERE key=$1',[limitKey]);
  });
}

export async function login(username, password, ip, challenge, rememberDevice) {
  username = String(username ?? '').trim().toLowerCase();
  if (!usernamePattern.test(username) || typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > 128) {
    fail(401,'Incorrect username or password.');
  }
  if (!await allowAttempts([digest('ip:'+ip),digest('user:'+username)],15)) {
    fail(429,'Too many sign-in attempts. Try again in 15 minutes.');
  }
  const {rows:[user]} = await query('SELECT id,password_hash,active FROM librarians WHERE username=$1',[username]);
  const valid = await verifyPassword(password,user?.password_hash);
  if (!valid || !user?.active) fail(401,'Incorrect username or password.');
  const secret = token();
  await transaction(async db => {
    const {rows:[current]} = await db.query('SELECT active,password_hash,username FROM librarians WHERE id=$1 FOR UPDATE',[user.id]);
    if (!current.active || current.username !== username || current.password_hash !== user.password_hash) fail(401,'Incorrect username or password.');
    await db.query(`INSERT INTO login_grants(code_hash,challenge,librarian_id,expires_at,remember_device)
      VALUES ($1,$2,$3,now()+interval '2 minutes',$4)`,[digest(secret),challenge,user.id,rememberDevice]);
    await db.query('DELETE FROM sessions WHERE expires_at<=now()');
    await db.query('DELETE FROM login_grants WHERE expires_at<=now()');
    await db.query('DELETE FROM login_limits WHERE expires_at<=now()');
  });
  return secret;
}

const loanSelect = `SELECT l.id,c.internal_code,b.title,l.borrower_name,l.checkout_date,l.due_date::text,
  l.return_date,staff.username AS checked_out_by,returned.username AS returned_to,
  (l.return_date IS NULL AND l.due_date<$1::date) AS overdue
  FROM loans l JOIN copies c ON c.id=l.copy_id JOIN books b ON b.id=c.book_id
  JOIN librarians staff ON staff.id=l.checked_out_by LEFT JOIN librarians returned ON returned.id=l.returned_to`;
const activityOrder = ' ORDER BY greatest(l.checkout_date,l.return_date) DESC,l.id DESC';
const csv = (rows, columns) => [columns.join(','), ...rows.map(row => columns.map(column => {
  const raw = row[column] instanceof Date ? row[column].toISOString() : String(row[column] ?? '');
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replaceAll('"','""') + '"';
}).join(','))].join('\r\n') + '\r\n';

export async function route(req, path, params, user) {
  const method = req.method;
  const read = method === 'GET';
  let data = {};
  if (['POST','PUT'].includes(method)) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415,'Expected JSON.');
    const body = await readBody(req,path === '/cover-ai' ? 510000 : undefined);
    try { data = JSON.parse(body); } catch { invalid('Invalid JSON.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('Expected an object.');
  }
  if (read && path === '/me') return accountProfile({query},user.id);
  if (method === 'POST' && path === '/me/password-link') return passwordLink(user);
  if (method === 'PUT' && path === '/me') {
    const username = field(data,'username','Username',40).toLowerCase();
    if (!usernamePattern.test(username)) invalid('Use 3–40 letters, digits, dots, hyphens or underscores.');
    const image = data.profile_image;
    if (image !== undefined && image !== null && (typeof image !== 'string' || image.length > 32768 || !isCoverPhoto(image))) {
      invalid('Choose a valid profile picture.');
    }
    try {
      return await transaction(async db => {
        await db.query('SELECT id FROM librarians WHERE id=$1 FOR UPDATE',[user.id]);
        if (!(await db.query('SELECT 1 FROM sessions WHERE token_hash=$1 AND expires_at>now() FOR SHARE',[user.hash])).rowCount) {
          fail(401,'Your session has expired. Sign in again.');
        }
        await db.query('UPDATE librarians SET username=$2,profile_image=CASE WHEN $3 THEN $4 ELSE profile_image END WHERE id=$1',
          [user.id,username,image !== undefined,image ?? null]);
        return accountProfile(db,user.id);
      });
    } catch (error) {
      if (error.code === '23505') conflict('That username is already in use.');
      throw error;
    }
  }
  if (method === 'POST' && path === '/cover-ai') {
    if (!coverAiEnabled()) fail(503,'AI cover identification is not configured. Use OCR or enter the details manually.');
    if (!isCoverPhoto(data.image)) invalid('Choose a valid JPEG cover photo for AI.');
    let suggestion;
    let nearLimit = false;
    try {
      suggestion = await identifyCover(data.image,fetch,async usage => {
        if (!usage) return;
        try { nearLimit = await recordCoverUsage(usage); }
        catch (error) { console.warn('Could not record cover AI usage:',error.code || error.name); }
      });
    } catch {
      fail(502,'AI could not identify this cover right now. Use OCR or enter the details manually.');
    }
    if (!suggestion) fail(429,'AI is busy or at its usage limit. Use OCR or try again later.');
    return {suggestion,nearLimit};
  }
  if (method === 'POST' && path === '/logout') {
    await query('DELETE FROM sessions WHERE token_hash=$1',[user.hash]);
    return {};
  }
  if (read && path === '/dashboard') {
    const [stats, books, loans] = await Promise.all([
      query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE c.status='available')::int AS available,
        count(*) FILTER (WHERE c.status='borrowed')::int AS borrowed,
        count(*) FILTER (WHERE l.due_date<$1::date)::int AS overdue
        FROM copies c JOIN books b ON b.id=c.book_id LEFT JOIN loans l ON l.copy_id=c.id AND l.return_date IS NULL
        WHERE b.archived_at IS NULL`,[today()]),
      query(`SELECT b.id,b.title,b.author,b.created_at,l.username AS created_by,
        (SELECT count(*)::int FROM copies c WHERE c.book_id=b.id) AS copies
        FROM books b JOIN librarians l ON l.id=b.created_by WHERE b.archived_at IS NULL ORDER BY b.id DESC LIMIT 5`),
      query(loanSelect + activityOrder + ' LIMIT 5',[today()])
    ]);
    return {stats:stats.rows[0],books:books.rows,loans:loans.rows,today:today()};
  }
  if (read && path === '/books') {
    const search = field(Object.fromEntries(params),'q','Search',240,false);
    const shelf = field(Object.fromEntries(params),'shelf','Shelf',80,false);
    const availability = params.get('status') || '';
    if (!['','available','borrowed'].includes(availability)) invalid('Invalid availability filter.');
    const archive = params.get('archived') === '1';
    const [{rows:books},{rows:shelves}] = await Promise.all([
      query(`SELECT b.id,b.title,b.author,b.publisher,count(c.id)::int AS copies,
        count(c.id) FILTER (WHERE c.status='available')::int AS available
        FROM books b LEFT JOIN copies c ON c.book_id=b.id
        WHERE (b.archived_at IS NOT NULL)=$4
        AND (strpos(lower(b.title),lower($1))>0 OR strpos(lower(b.author),lower($1))>0 OR EXISTS
          (SELECT 1 FROM copies ic WHERE ic.book_id=b.id AND strpos(lower(ic.internal_code),lower($1))>0))
        AND (($2='' AND $3='') OR EXISTS (SELECT 1 FROM copies match WHERE match.book_id=b.id
          AND ($2='' OR match.shelf_location=$2) AND ($3='' OR match.status=$3)))
        GROUP BY b.id ORDER BY lower(b.title),b.id`,[search,shelf,availability,archive]),
      query('SELECT DISTINCT c.shelf_location FROM copies c JOIN books b ON b.id=c.book_id WHERE (b.archived_at IS NOT NULL)=$1 AND c.shelf_location IS NOT NULL ORDER BY 1',[archive])
    ]);
    return {books,shelves:shelves.map(row => row.shelf_location)};
  }
  if (method === 'POST' && path === '/books') {
    const saveKey = data.save_key;
    if (saveKey !== undefined && (typeof saveKey !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(saveKey))) {
      invalid('Invalid batch save key.');
    }
    return transaction(async db => {
      if (saveKey) {
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('batch-book:' || $1::text || ':' || $2::text,0))",[user.id,saveKey]);
        const {rows:[previous]} = await db.query(
          'SELECT book_id AS id,internal_code FROM batch_book_saves WHERE librarian_id=$1 AND save_key=$2',
          [user.id,saveKey]
        );
        if (previous) {
          if (!previous.id || !previous.internal_code) fail(410,'This batch copy was permanently deleted. Skip it to continue.');
          return previous;
        }
      }
      const copy = copyFields(data);
      let book;
      if (data.existing_id) {
        ({rows:[book]} = await db.query('SELECT id FROM books WHERE id=$1 AND archived_at IS NULL FOR UPDATE',[id(data.existing_id)]));
        if (!book) missing('Active title');
      } else {
        const values = bookFields(data);
        await lockBookTitle(db,values[0]);
        if (data.confirm_distinct !== true) {
          const {rows:matches} = await db.query(
            'SELECT id,title,author,archived_at FROM books WHERE lower(title)=lower($1) ORDER BY id FOR UPDATE',[values[0]]
          );
          const active = matches.filter(match => !match.archived_at);
          if (active.length === 1) book = {id:active[0].id};
          else if (matches.length) return {duplicates:matches};
        }
        if (!book) {
          ({rows:[book]} = await db.query(`INSERT INTO books(title,author,publisher,description,cover_image,created_by)
            VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,[...values,user.id]));
        }
      }
      const {rows:[created]} = await db.query('INSERT INTO copies(book_id,shelf_location,condition) VALUES ($1,$2,$3) RETURNING internal_code',[book.id,...copy]);
      if (saveKey) await db.query('INSERT INTO batch_book_saves VALUES ($1,$2,$3,$4)',[user.id,saveKey,book.id,created.internal_code]);
      return {...book,...created};
    });
  }
  const bookMatch = /^\/books\/(\d+)(\/archive|\/restore)?$/.exec(path);
  if (bookMatch) {
    const bookId = id(bookMatch[1]);
    if (read && !bookMatch[2]) {
      const {rows:[book]} = await query(`SELECT b.*,l.username AS catalogued_by FROM books b
        JOIN librarians l ON l.id=b.created_by WHERE b.id=$1`,[bookId]);
      if (!book) missing('Title');
      const {rows:copies} = await query('SELECT * FROM copies WHERE book_id=$1 ORDER BY id',[bookId]);
      return {...book,copies};
    }
    if (method === 'DELETE' && !bookMatch[2]) {
      if (user.role !== 'admin') fail(403,'Administrator access is required.');
      return transaction(async db => {
        const {rowCount} = await db.query('SELECT id FROM books WHERE id=$1 FOR UPDATE',[bookId]);
        if (!rowCount) missing('Title');
        if ((await db.query(`SELECT 1 FROM loans l JOIN copies c ON c.id=l.copy_id
          WHERE c.book_id=$1 AND l.return_date IS NULL LIMIT 1`,[bookId])).rowCount) {
          conflict('Return all borrowed copies before deleting this title.');
        }
        await db.query('DELETE FROM loans USING copies WHERE loans.copy_id=copies.id AND copies.book_id=$1',[bookId]);
        await db.query('DELETE FROM copies WHERE book_id=$1',[bookId]);
        await db.query('DELETE FROM books WHERE id=$1',[bookId]);
        return {};
      });
    }
    if (method === 'PUT' && !bookMatch[2]) {
      const values = bookFields(data);
      return transaction(async db => {
        await lockBookTitle(db,values[0]);
        const {rowCount} = await db.query(`UPDATE books SET title=$1,author=$2,publisher=$3,description=$4,
          cover_image=CASE WHEN $8 THEN cover_image ELSE $5 END,version=version+1
          WHERE id=$6 AND version=$7 AND archived_at IS NULL`,[...values,bookId,id(data.version),data.keep_cover === true]);
        if (!rowCount) conflict('This title changed. Reopen it before editing.');
        return {};
      });
    }
    if (method === 'POST' && bookMatch[2]) {
      return transaction(async db => {
        const {rowCount} = await db.query('SELECT id FROM books WHERE id=$1 FOR UPDATE',[bookId]);
        if (!rowCount) missing('Title');
        if (bookMatch[2] === '/archive') {
          if ((await db.query("SELECT 1 FROM copies WHERE book_id=$1 AND status='borrowed'",[bookId])).rowCount) conflict('Return all borrowed copies before archiving this title.');
          await db.query('UPDATE books SET archived_at=now(),version=version+1 WHERE id=$1 AND archived_at IS NULL',[bookId]);
        } else {
          await db.query('UPDATE books SET archived_at=NULL,version=version+1 WHERE id=$1 AND archived_at IS NOT NULL',[bookId]);
        }
        return {};
      });
    }
  }
  const copyMatch = /^\/copies\/([A-Za-z0-9]+)$/.exec(path);
  if (copyMatch && read) {
    const {rows:[copy]} = await query(`SELECT c.*,b.title,b.author,b.archived_at,l.id AS loan_id,l.borrower_name,
      l.checkout_date,l.due_date::text FROM copies c JOIN books b ON b.id=c.book_id
      LEFT JOIN loans l ON l.copy_id=c.id AND l.return_date IS NULL WHERE c.internal_code=$1`,[copyMatch[1].toUpperCase()]);
    if (!copy) missing('Copy');
    return {...copy,today:today()};
  }
  if (copyMatch && method === 'PUT') {
    const {rowCount} = await query('UPDATE copies SET shelf_location=COALESCE($1,shelf_location),condition=$2 WHERE internal_code=$3',[...copyFields(data),copyMatch[1].toUpperCase()]);
    if (!rowCount) missing('Copy');
    return {};
  }
  if (method === 'POST' && path === '/checkout') {
    const copyId = id(data.copy_id);
    const borrower = field(data,'borrower_name','Borrower name',160);
    const due = date(data.due_date,true);
    if (due < today()) invalid('The due date must be today or later.');
    return transaction(async db => {
      const {rows:[book]} = await db.query('SELECT b.archived_at FROM books b JOIN copies c ON c.book_id=b.id WHERE c.id=$1 FOR SHARE OF b',[copyId]);
      if (!book) missing('Copy');
      if (book.archived_at) conflict('This title is archived.');
      const {rows:[copy]} = await db.query('SELECT status FROM copies WHERE id=$1 FOR UPDATE',[copyId]);
      if (copy.status !== 'available') conflict('This copy has already been checked out.');
      const {rows:[loan]} = await db.query('INSERT INTO loans(copy_id,borrower_name,due_date,checked_out_by) VALUES ($1,$2,$3,$4) RETURNING id',[copyId,borrower,due,user.id]);
      return loan;
    });
  }
  if (method === 'POST' && path === '/return') {
    const loanId = id(data.loan_id);
    const {rowCount} = await query('UPDATE loans SET return_date=clock_timestamp(),returned_to=$2 WHERE id=$1 AND return_date IS NULL',[loanId,user.id]);
    if (!rowCount) conflict('This loan has already been closed or could not be found.');
    return {};
  }
  if (read && path === '/loans') {
    const search = field(Object.fromEntries(params),'q','Borrower',160,false);
    const from = date(params.get('from'));
    const to = date(params.get('to'));
    if (from && to && from > to) invalid('The end date must follow the start date.');
    const overdue = params.get('overdue') === '1';
    const page = params.has('page') ? id(params.get('page')) : 1;
    const {rows} = await query(loanSelect + ` WHERE ($2='' OR strpos(lower(l.borrower_name),lower($2))>0)
      AND ($3::date IS NULL OR l.checkout_date >= ($3::timestamp AT TIME ZONE $6))
      AND ($4::date IS NULL OR l.checkout_date < (($4::date+1)::timestamp AT TIME ZONE $6))
      AND (NOT $5::boolean OR (l.return_date IS NULL AND l.due_date<$1::date))`
      + ' ORDER BY l.checkout_date DESC,l.id DESC LIMIT 51 OFFSET $7',
      [today(),search,from,to,overdue,formatDate.resolvedOptions().timeZone,(page-1)*50]);
    return {loans:rows.slice(0,50),more:rows.length>50};
  }
  if (read && path === '/export/inventory') {
    const {rows} = await query(`SELECT c.internal_code,b.title,b.author,b.publisher,c.shelf_location,c.condition,c.status,
      b.archived_at,b.created_at,l.username AS created_by FROM copies c JOIN books b ON b.id=c.book_id
      JOIN librarians l ON l.id=b.created_by ORDER BY c.id`);
    return {filename:'inventory.csv',csv:csv(rows,['internal_code','title','author','publisher','shelf_location','condition','status','archived_at','created_at','created_by'])};
  }
  if (read && path === '/export/loans') {
    const {rows} = await query(loanSelect + ' ORDER BY l.id',[today()]);
    return {filename:'loans.csv',csv:csv(rows,['id','internal_code','title','borrower_name','checkout_date','due_date','return_date','checked_out_by','returned_to','overdue'])};
  }
  if (path === '/staff' && (read || method === 'POST') || /^\/staff\/\d+$/.test(path) && method === 'PUT') {
    if (user.role !== 'admin') fail(403,'Administrator access is required.');
    if (read) return (await query('SELECT id,username,role,active,created_at FROM librarians ORDER BY username')).rows;
    if (method === 'POST') {
      const username = field(data,'username','Username',40).toLowerCase();
      if (!usernamePattern.test(username)) invalid('Use 3–40 letters, digits, dots, hyphens or underscores.');
      if (!['admin','librarian'].includes(data.role)) invalid('Choose a role.');
      const password = token();
      try {
        await query('INSERT INTO librarians(username,password_hash,role) VALUES ($1,$2,$3)',[username,await hashPassword(password),data.role]);
      } catch (error) {
        if (error.code === '23505') conflict('That username is already in use.');
        throw error;
      }
      return {password};
    }
    const staffId = id(path.split('/').at(-1));
    if (staffId === user.id) invalid('Ask another administrator to manage this account.');
    return transaction(async db => {
      await db.query('SELECT pg_advisory_xact_lock(31753)');
      // Recheck after acquiring the lock in case another administrator deactivated this account.
      if (!(await db.query("SELECT 1 FROM librarians WHERE id=$1 AND role='admin' AND active",[user.id])).rowCount) fail(403,'Administrator access is required.');
      const {rows:[target]} = await db.query('SELECT id,username FROM librarians WHERE id=$1 FOR UPDATE',[staffId]);
      if (!target) missing('Staff account');
      if (data.action === 'reset') {
        const password = token();
        await db.query('UPDATE librarians SET password_hash=$2 WHERE id=$1',[staffId,await hashPassword(password)]);
        await db.query('DELETE FROM sessions WHERE librarian_id=$1',[staffId]);
        await db.query('DELETE FROM login_grants WHERE librarian_id=$1',[staffId]);
        await db.query('DELETE FROM login_limits WHERE key=$1',[digest('user:'+target.username)]);
        return {password};
      }
      if (!['disable','enable'].includes(data.action)) invalid('Invalid account action.');
      await db.query('UPDATE librarians SET active=$2 WHERE id=$1',[staffId,data.action === 'enable']);
      await db.query('DELETE FROM sessions WHERE librarian_id=$1',[staffId]);
      await db.query('DELETE FROM login_grants WHERE librarian_id=$1',[staffId]);
      return {};
    });
  }
  missing('Endpoint');
}
