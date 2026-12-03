import qrcode from './vendor/qrcode-generator.js?v=12';
import {readBatch, writeBatch, removeBatch} from './batch-store.js?v=12';
import {API_ORIGIN, SIGNIN_CLIENT} from './config.js?v=12';
import {aiCoverImage, barcode, coverImage, profileImage, recognize} from './capture.js?v=12';
import {locale, normalizeLanguage, translate} from './locale.js?v=12';

const requestedLanguage = new URLSearchParams(location.search).get('lang');
let savedLanguage;
try { savedLanguage = localStorage.getItem('folio-language'); } catch {}
const language = normalizeLanguage(requestedLanguage ?? savedLanguage);
const t = (message, values) => translate(language,message,values);
function localizeShell() {
  document.documentElement.lang = language;
  document.title = t(document.title);
  for (const node of document.querySelectorAll('[data-l10n]')) node.textContent = t(node.textContent);
  for (const node of document.querySelectorAll('[aria-label]')) node.setAttribute('aria-label',t(node.getAttribute('aria-label')));
  for (const node of document.querySelectorAll('[title]')) node.title = t(node.title);
  for (const control of document.querySelectorAll('[data-language]')) {
    const other = language === 'el' ? 'en' : 'el';
    control.textContent = other === 'el' ? 'Ελληνικά' : 'English';
    control.lang = other;
    control.onclick = () => {
      const url = new URL(location.href);
      url.searchParams.set('lang',other);
      location.assign(url);
    };
  }
  if (requestedLanguage) {
    try {
      localStorage.setItem('folio-language',language);
      const url = new URL(location.href);
      url.searchParams.delete('lang');
      history.replaceState(null,'',url);
    } catch {}
  }
}
localizeShell();

const $ = (selector, root = document) => root.querySelector(selector);
const html = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[character]);
const paths = {
  dashboard:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  book:'M4 19V5a2 2 0 0 1 2-2h14v18H6a2 2 0 0 1 0-4h14M8 7h8M8 11h6',
  borrow:'M4 12h15m-6-6 6 6-6 6M4 5v14',
  return:'M20 12H5m6-6-6 6 6 6M20 5v14',
  history:'M3 12a9 9 0 1 0 2.65-6.35L3 8m0-5v5h5m4-1v5l3 2',
  staff:'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0m4 13v-2a4 4 0 0 0-2-3.5',
  logout:'M10 17l5-5-5-5m5 5H3m9-9h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7',
  plus:'M12 5v14M5 12h14',
  check:'m5 12 4 4L19 6',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-10-6v6l4 2',
  close:'m6 6 12 12M18 6 6 18',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'
};
const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[name]+'"/></svg>';
const button = (label,action,kind='secondary',symbol='') => '<button type="button" class="'+kind+'" data-action="'+action+'">'+(symbol ? icon(symbol) : '')+html(label)+'</button>';
const link = (label,href,kind='secondary',symbol='') => '<a class="'+kind+'" href="'+href+'">'+(symbol ? icon(symbol) : '')+html(label)+'</a>';
const badge = (label,kind='') => '<span class="badge '+kind+'">'+html(label)+'</span>';
const empty = text => '<p class="empty">'+html(text)+'</p>';
const heading = (title,subtitle,actions='') => '<div class="page-head"><div><h1>'+title+'</h1><p>'+subtitle+'</p></div><div class="actions">'+actions+'</div></div>';
const niceDate = value => new Intl.DateTimeFormat(locale(language),{dateStyle:'medium'}).format(new Date(value.length === 10 ? value+'T12:00:00' : value));
const number = value => new Intl.NumberFormat(locale(language)).format(value);
const view = $('#view');
const dialog = $('#dialog');
const apiOrigin = API_ORIGIN || (['localhost','127.0.0.1'].includes(location.hostname) ? location.origin : '');
const apiHosted = apiOrigin === location.origin;
const getSession = key => sessionStorage.getItem('folio-'+key);
const setSession = (key,value) => value ? sessionStorage.setItem('folio-'+key,value) : sessionStorage.removeItem('folio-'+key);
const rememberedSessionKey = 'folio-remembered-session';
function rememberedSession() {
  try { return localStorage.getItem(rememberedSessionKey); } catch { return null; }
}
function setRememberedSession(value) {
  try {
    if (value) localStorage.setItem(rememberedSessionKey,value);
    else localStorage.removeItem(rememberedSessionKey);
  } catch {
    // The current tab still works if the browser blocks persistent storage.
  }
}
let session = getSession('session') || rememberedSession();
let staff;
let page = '';
let generation = 0;
let refreshNumber = 0;
let busy = 0;
const pendingForms = new WeakSet();
let toastTimer;
let historyPage = 1;
let requestedCopy = '';
let renderSignature = '';
let circulationSnapshot;
let syncRunning = false;

let coverWarningDay;
const utcDay = () => new Date().toISOString().slice(0,10);
const coverWarning = 'Folio is close to Cloudflare’s daily free AI limit.';

async function api(path, {method='GET',data,signal}={}) {
  if (!apiOrigin) throw new Error(t('The library API has not been configured.'));
  if (!navigator.onLine) {
    const message = t('Offline. Reconnect to reach the shared library.');
    connection(message);
    throw new Error(message);
  }
  let response;
  try {
    response = await fetch(apiOrigin+'/api'+path,{
      method, credentials:'omit', cache:'no-store',
      headers:{...(session ? {Authorization:'Bearer '+session} : {}),...(data ? {'Content-Type':'application/json'} : {})},
      body:data ? JSON.stringify(data) : undefined,
      signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(75000)]) : AbortSignal.timeout(75000)
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const message = method === 'GET' ? t('The library server is unreachable. Try again when connected.') :
      t('The server did not confirm the change. Refresh and verify the record before retrying.');
    connection(message);
    throw new Error(message);
  }
  if (!response.ok) {
    if (response.status === 401 && staff) signOutLocal(t('Your session expired. Sign in again.'));
    const body = await response.json().catch(() => ({}));
    const error = new Error(t(body.error || t('The library server is unavailable. Try again.')));
    error.status = response.status;
    if (response.status >= 500) connection(error.message);
    throw error;
  }
  connection();
  if (response.headers.get('X-Folio-AI-Allowance') === 'near-limit' && coverWarningDay !== utcDay()) {
    coverWarningDay = utcDay();
    showToast(t(coverWarning));
  }
  return response.headers.get('content-type')?.startsWith('text/csv') ? response.blob() : response.json();
}

function connection(message='') {
  const status = $('#sync');
  status.textContent = !navigator.onLine ? t('Offline') : message ? t('Connection issue') : t('Connected');
  status.classList.toggle('live',!message && navigator.onLine);
  const bar = $('#connection');
  bar.hidden = !message;
  bar.textContent = message;
}
function showToast(message) {
  clearTimeout(toastTimer);
  $('#toast').textContent = message;
  toastTimer = setTimeout(() => { $('#toast').textContent = ''; },5500);
}
function showDialog(title,content) {
  $('#dialog-body').innerHTML = '<div class="dialog-head"><h2 id="dialog-title">'+html(title)+'</h2><button type="button" data-action="close" class="icon-button" aria-label="'+t('Close')+'">'+icon('close')+'</button></div>'+content;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function report(error,form) {
  if (form?.isConnected) {
    const output = $('.form-status',form);
    if (output) {
      output.hidden = false;
      output.textContent = t(error.message);
      return;
    }
  }
  showToast(t(error.message));
}
const formStatus = '<p class="notice error form-status" role="alert" hidden></p>';
async function submit(event,handler) {
  event.preventDefault();
  const form = event.currentTarget;
  if (pendingForms.has(form)) return;
  pendingForms.add(form);
  busy++;
  const toggles = [...form.querySelectorAll('button,input[type=file]')].filter(control => !control.disabled);
  toggles.forEach(control => {control.disabled = true;});
  const status = $('.form-status',form);
  if (status) status.hidden = true;
  try {
    await handler(Object.fromEntries(new FormData(form)),form,event);
  } catch (error) {
    report(error,form);
  } finally {
    toggles.forEach(control => {control.disabled = false;});
    busy--;
    pendingForms.delete(form);
  }
}
const bindForm = (selector,handler) => {
  $(selector).onsubmit = event => submit(event,handler);
};

async function startSignIn() {
  const status = $('#auth-status');
  if (!apiOrigin) {
    status.textContent = t('The library API has not been configured.');
    return;
  }
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const verifier = btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
    const challenge = Array.from(new Uint8Array(hash),value => value.toString(16).padStart(2,'0')).join('');
    setSession('verifier',verifier);
    status.textContent = t('Opening secure sign-in. The free server may take about a minute to wake.');
    location.assign(apiOrigin+'/signin?challenge='+challenge+'&client='+SIGNIN_CLIENT+'&lang='+language);
  } catch {
    status.textContent = t('Sign-in needs HTTPS and browser session storage.');
  }
}

function signOutLocal(message=t('Signed out.')) {
  closeBatch();
  setBatchAvailable(false);
  session = null;
  staff = null;
  page = '';
  generation++;
  setSession('session',null);
  setRememberedSession(null);
  $('#shell').hidden = true;
  $('#signin').hidden = false;
  $('#auth-status').textContent = message;
  view.replaceChildren();
  dialog.close();
  $('#dialog-body').replaceChildren();
  $('#toast').textContent = '';
}
const pages = [
  ['dashboard',t('Overview'),'dashboard'],['catalogue',t('Catalogue'),'book'],['borrow',t('Borrow'),'borrow'],
  ['return',t('Return'),'return'],['history',t('History'),'history'],['staff',t('Staff'),'staff']
];
function startWorkspace(profile) {
  staff = profile;
  $('#signin').hidden = true;
  $('#shell').hidden = false;
  showProfile(profile);
  $('#date-label').textContent = new Intl.DateTimeFormat(locale(language),{weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(new Date());
  $('#nav').innerHTML = pages.filter(([key]) => key !== 'staff' || staff.role === 'admin')
    .map(([key,label,glyph]) => '<a href="#'+key+'" data-page="'+key+'">'+icon(glyph)+html(label)+'</a>').join('');
  navigate();
  checkBatch();
}

function showProfile(profile) {
  staff = profile;
  $('#account').hidden = !Object.hasOwn(profile,'profile_image');
  $('#username').textContent = profile.username;
  $('#staff-initial').textContent = profile.username[0].toUpperCase();
  const avatar = $('#staff-picture');
  avatar.hidden = !profile.profile_image;
  if (profile.profile_image) avatar.src = profile.profile_image;
  else avatar.removeAttribute('src');
  $('#role').textContent = profile.role === 'admin' ? t('Administrator') : t('Librarian');
}

function accountSettings() {
  const profile = staff;
  showDialog(t('Account settings'),'<div class="stack"><form id="account-form" class="stack">'+
    fieldInput('Username','username',profile.username,40,true)+
    '<p class="muted">'+t('Use 3–40 letters, digits, dots, hyphens or underscores.')+'</p>'+
    '<label>'+t('Profile picture')+'<input type="file" accept="image/*"></label>'+
    '<img id="account-picture" class="account-picture" alt="'+html(t('Profile picture'))+'" hidden>'+
    button(t('Remove profile picture'),'remove-picture','text-button')+formStatus+
    '<button type="submit" class="primary">'+t('Save profile')+'</button></form>'+
    '<div class="actions">'+button(t('Change password'),'password-settings')+'</div></div>');
  const form = $('#account-form');
  const preview = $('#account-picture',form);
  const input = $('input[type=file]',form);
  const remove = $('[data-action=remove-picture]',form);
  const save = $('button[type=submit]',form);
  let image;
  let revision = 0;
  function setPicture(value) {
    preview.hidden = !value;
    remove.hidden = !value;
    if (value) preview.src = value;
    else preview.removeAttribute('src');
  }
  setPicture(profile.profile_image);
  input.onchange = async () => {
    if (!input.files[0]) return;
    const selected = ++revision;
    save.disabled = true;
    $('.form-status',form).hidden = true;
    try {
      const next = await profileImage(input.files[0]);
      if (selected !== revision || !form.isConnected) return;
      image = next;
      setPicture(image);
    } catch (error) {
      if (selected === revision && form.isConnected) report(error,form);
    } finally {
      if (selected === revision) save.disabled = false;
    }
  };
  remove.onclick = () => {
    revision++;
    image = null;
    input.value = '';
    save.disabled = false;
    setPicture(null);
  };
  bindForm('#account-form',async ({username}) => {
    const updated = await api('/me',{method:'PUT',data:{username,profile_image:image}});
    if (staff?.id !== profile.id) return;
    showProfile(updated);
    if (dialog.open && form.isConnected) dialog.close();
    showToast(t('Profile saved.'));
    refresh();
  });
}

async function openPasswordSettings(control) {
  control.disabled = true;
  try {
    const {ticket} = await api('/me/password-link',{method:'POST',data:{}});
    if (!control.isConnected || !staff) return;
    const url = new URL('/password-settings',apiOrigin);
    url.searchParams.set('lang',language);
    url.searchParams.set('client',SIGNIN_CLIENT);
    url.hash = new URLSearchParams({ticket});
    location.assign(url);
  } finally {
    control.disabled = false;
  }
}

async function init() {
  const grant = new URLSearchParams(location.hash.slice(1)).get('code');
  try {
    if (grant) {
      history.replaceState(null,'',location.pathname+location.search);
      const verifier = getSession('verifier');
      setSession('verifier',null);
      if (!verifier) throw new Error(t('Open staff sign-in from this same browser tab.'));
      $('#auth-status').textContent = t('Completing sign-in…');
      const result = await api('/session',{method:'POST',data:{code:grant,verifier}});
      session = result.token;
      setSession('session',session);
      setRememberedSession(result.remember ? session : null);
    }
    if (session) {
      $('#auth-status').textContent = t('Connecting to the shared library…');
      startWorkspace(await api('/me'));
    }
  } catch (error) {
    if (error.status === 401 || !session) signOutLocal(error.message);
    else $('#auth-status').textContent = error.message+' '+t('Reload to reconnect.');
  }
}

const metric = (name,value,glyph) => '<div class="metric"><span class="tile-icon">'+icon(glyph)+'</span><strong>'+number(value)+'</strong><small>'+name+'</small></div>';
const loanBadge = loan => loan.return_date ? badge(t('Returned'),'neutral') : loan.overdue ? badge(t('Overdue'),'warn') : badge(t('On loan'));
const bookRow = book => '<div class="row"><span class="record-icon">'+icon('book')+'</span><div><button class="text-button" data-action="book:'+book.id+'">'+html(book.title)+'</button><small>'+html(book.author)+' · '+html(book.created_by)+'</small></div>'+badge(book.copies+' '+t(book.copies===1?'copy':'copies'),'neutral')+'</div>';
function dashboard(data) {
  const {stats,books,loans} = data;
  return '<div class="hero"><div><span class="overline">'+t('LIBRARY OVERVIEW')+'</span><h1>'+t('Library desk')+'</h1><p>'+t('Keep track of your collection and today’s circulation.')+'</p></div><div class="actions">'+
    button(t('Add book'),'add','primary','plus')+batchEntry()+link(t('Check out'),'#borrow','secondary','borrow')+'</div></div>'+
    '<div class="metrics">'+metric(t('Physical copies'),stats.total,'book')+metric(t('Available'),stats.available,'check')+
    metric(t('Borrowed'),stats.borrowed,'borrow')+metric(t('Overdue'),stats.overdue,'clock')+'</div>'+
    '<div class="columns"><section class="panel"><div class="panel-head"><h2>'+t('Recently catalogued')+'</h2>'+link(t('Catalogue'),'#catalogue','text-button')+'</div><div class="rows">'+
    (books.map(bookRow).join('') || empty(t('Books you catalogue will appear here.')))+'</div></section>'+
    '<section class="panel"><div class="panel-head"><h2>'+t('Recent activity')+'</h2>'+link(t('Loan history'),'#history','text-button')+'</div><div class="rows">'+
    (loans.map(loan => '<div class="row"><span class="record-icon">'+icon(loan.return_date?'return':'borrow')+'</span><div><strong>'+html(loan.title)+'</strong><small>'+html(loan.internal_code)+' · '+html(loan.borrower_name)+' · '+niceDate(loan.return_date || loan.checkout_date)+'</small></div>'+loanBadge(loan)+'</div>').join('') || empty(t('Checkouts and returns will appear here.')))+'</div></section></div>';
}

function catalogue() {
  return heading(t('Catalogue'),t('Search titles and manage their physical copies.'),button(t('Inventory CSV'),'export:inventory','secondary','download')+button(t('Add book'),'add','primary','plus')+batchEntry())+
    '<form id="catalogue-filter" class="panel filters"><label>'+t('Search')+'<input name="q" type="search" maxlength="240" placeholder="'+t('Title, author or B0001')+'"></label>'+
    '<label>'+t('Shelf')+'<select name="shelf"><option value="">'+t('All shelves')+'</option></select></label><label>'+t('Availability')+'<select name="status"><option value="">'+t('Any status')+'</option><option value="available">'+t('Available')+'</option><option value="borrowed">'+t('Borrowed')+'</option></select></label>'+
    '<label>'+t('Collection')+'<select name="archived"><option value="0">'+t('Active titles')+'</option><option value="1">'+t('Archived titles')+'</option></select></label><button class="secondary">'+t('Search')+'</button></form><p id="catalogue-count" class="muted" aria-live="polite"></p><div id="catalogue-list" class="catalogue"></div>';
}
function catalogueResults(data) {
  const select = $('#catalogue-filter select[name=shelf]');
  const value = select.value;
  const options = '<option value="">'+t('All shelves')+'</option>'+data.shelves.map(shelf => '<option value="'+html(shelf)+'">'+html(shelf)+'</option>').join('');
  if (select.dataset.options !== options) {
    select.innerHTML = options;
    select.dataset.options = options;
    if (data.shelves.includes(value)) select.value = value;
  }
  $('#catalogue-count').textContent = data.books.length ? number(data.books.length)+' '+t(data.books.length===1?'title':'titles') : '';
  $('#catalogue-list').innerHTML = data.books.map(book => '<button class="record" data-action="book:'+book.id+'"><span class="row"><span class="record-icon">'+icon('book')+'</span><div><strong>'+html(book.title)+'</strong><small>'+html(book.author)+'</small></div>'+badge(t('{count} available',{count:book.available+' / '+book.copies}),book.available?'':'neutral')+'</span></button>').join('') || empty(t('No titles match your filters.'));
}

function historyView() {
  return heading(t('Loan history'),t('Review checkout dates, returns and overdue loans.'),button(t('Loans CSV'),'export:loans','secondary','download'))+
    '<form id="history-filter" class="panel filters"><label>'+t('Borrower')+'<input name="q" type="search" maxlength="160" placeholder="'+t('Search borrower')+'"></label><label>'+t('Checked out from')+'<input name="from" type="date"></label><label>'+t('Checked out through')+'<input name="to" type="date"></label><label class="check"><input name="overdue" type="checkbox" value="1"> '+t('Overdue only')+'</label><button class="secondary">'+t('Apply filters')+'</button></form><div class="panel" id="history-list"></div>';
}
function historyResults(data) {
  const rows = data.loans.map(loan => '<article class="row"><div><h3>'+html(loan.title)+' · '+html(loan.internal_code)+'</h3><small>'+html(loan.borrower_name)+'</small><small>'+t('Checked out {date} by {staff}',{date:niceDate(loan.checkout_date),staff:html(loan.checked_out_by)})+' · '+t('Due {date}',{date:niceDate(loan.due_date)})+
    (loan.return_date?' · '+t('Returned {date} to {staff}',{date:niceDate(loan.return_date),staff:html(loan.returned_to)}):'')+'</small></div>'+loanBadge(loan)+'</article>').join('');
  $('#history-list').innerHTML = (rows || empty(t('No loans match these filters.')))+
    (historyPage > 1 || data.more ? '<div class="actions">'+(historyPage>1?button(t('Previous'),'history:prev'):'')+'<span class="muted">'+t('Page {page}',{page:number(historyPage)})+'</span>'+(data.more?button(t('Next'),'history:next'):'')+'</div>' : '');
}
function staffView(data) {
  return heading(t('Staff'),t('Manage individual library staff accounts.'),apiHosted ? button(t('Add account'),'staff-add','primary','plus') : link(t('Manage accounts on sign-in host'),html(apiOrigin+'/?lang='+language),'primary'))+
    '<div class="panel rows">'+data.map(person => '<div class="row"><div><h3>'+html(person.username)+'</h3><small>'+
      (person.role==='admin'?t('Administrator'):t('Librarian'))+' · '+(person.active?t('Active'):t('Disabled'))+(person.id===staff.id?' · '+t('Your account'):'')+
      '</small></div>'+(person.id===staff.id || !apiHosted?'':button(t('Manage'),'staff-manage:'+person.id))+'</div>').join('')+'</div>';
}
function captureLabel(label,id) {
  return '<label>'+t(label)+'<input id="'+id+'" type="file" accept="image/*" capture="environment"></label>';
}
function circulation(isReturn) {
  const label = isReturn ? t('Return') : t('Checkout');
  return heading(label,isReturn?t('Find the current loan and record the return.'):t('Find an available copy and record its next loan.'))+
    '<div class="panel"><form id="copy-search" class="filters"><label>'+(isReturn?t('Copy code'):t('Title, author or copy code'))+
    '<input name="q" required placeholder="'+(isReturn?'B0001':t('Search the collection'))+'" maxlength="'+(isReturn?'24':'240')+'" autocapitalize="'+(isReturn?'characters':'none')+'"></label>'+
    captureLabel(t('Photograph a QR code or barcode'),'barcode')+'<button class="primary">'+t(isReturn?'Find loan':'Find copy')+'</button>'+formStatus+'</form><div id="circulation-results"></div></div>';
}

async function navigate() {
  if (!staff) return;
  let target = location.hash.slice(1) || 'dashboard';
  if (target === 'main') return;
  if (!pages.some(([key]) => key === target) || target === 'staff' && staff.role !== 'admin') target = 'dashboard';
  if (target === page && !requestedCopy) return;
  page = target;
  generation++;
  renderSignature = '';
  circulationSnapshot = null;
  historyPage = 1;
  for (const item of $('#nav').children) {
    if (item.dataset.page === page) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  if (dialog.open) { closeBatch(); dialog.close(); }
  if (page === 'catalogue') {
    view.innerHTML = catalogue();
    const form = $('#catalogue-filter');
    form.onsubmit = event => {event.preventDefault(); refresh(true);};
    form.onchange = event => {
      if (event.target.name === 'archived') form.elements.shelf.value = '';
      if (event.target.tagName === 'SELECT') refresh(true);
    };
  } else if (page === 'history') {
    view.innerHTML = historyView();
    $('#history-filter').onsubmit = event => {event.preventDefault(); historyPage = 1; refresh(true);};
  } else if (['borrow','return'].includes(page)) {
    view.innerHTML = circulation(page === 'return');
    bindForm('#copy-search',({q}) => findCopy(q, target, generation));
    $('#barcode').onchange = scanBarcode;
    if (requestedCopy) {
      const form = $('#copy-search');
      form.elements.q.value = requestedCopy;
      requestedCopy = '';
      form.requestSubmit();
    }
  } else {
    view.innerHTML = '<p class="muted">'+t('Loading shared library…')+'</p>';
  }
  await refresh(true);
}
async function refresh(reportErrors=false) {
  if (!staff || !navigator.onLine || !page) return;
  const activePage = page;
  const context = generation;
  const sequence = ++refreshNumber;
  const apply = data => {
    if (generation !== context || sequence !== refreshNumber) return false;
    if (data === undefined) return true;
    const signature = JSON.stringify(data);
    if (signature === renderSignature) return false;
    renderSignature = signature;
    return true;
  };
  try {
    if (activePage === 'dashboard') {
      const data = await api('/dashboard');
      if (apply(data)) view.innerHTML = dashboard(data);
    } else if (activePage === 'catalogue') {
      const filters = new URLSearchParams(new FormData($('#catalogue-filter')));
      const data = await api('/books?'+filters);
      if (apply(data)) catalogueResults(data);
    } else if (activePage === 'history') {
      const filters = new URLSearchParams(new FormData($('#history-filter')));
      filters.set('page',historyPage);
      const data = await api('/loans?'+filters);
      if (apply([historyPage,data])) historyResults(data);
    } else if (activePage === 'staff') {
      const data = await api('/staff');
      if (apply(data)) view.innerHTML = staffView(data);
    }
  } catch (error) {
    if (apply() && reportErrors) {
      renderSignature = '';
      showToast(t(error.message));
      if (activePage === 'dashboard' || activePage === 'staff') view.innerHTML = empty(error.message)+button(t('Retry'),'refresh');
    }
  }
}

const conditions = ['Excellent','Good','Fair','Poor'];
const copyInputs = (copy={}) => '<label>'+t('Condition')+'<select name="condition">'+
  conditions.map(condition => '<option'+(condition===(copy.condition||'Good')?' selected':'')+' value="'+condition+'">'+t(condition)+'</option>').join('')+
  '</select></label>';
const shelfLabel = copy => copy.shelf_location ? t('Shelf')+' '+html(copy.shelf_location) : '';
const copyDescription = copy => [shelfLabel(copy),html(t(copy.condition))].filter(Boolean).join(' · ');
const fieldInput = (label,key,value,max,required=false) => '<label>'+t(label)+'<input name="'+key+'" maxlength="'+max+'" value="'+html(value)+'" '+(required?'required':'')+'></label>';
let savedBatch = false;
let batchSession;

const recognizingCovers = new WeakSet();

const batchEntry = () => button(t(savedBatch?'Resume batch':'Batch upload'),'batch-add');

function setBatchAvailable(value) {
  savedBatch = value;
  for (const control of view.querySelectorAll('[data-action=batch-add]')) control.textContent = t(value?'Resume batch':'Batch upload');
}

function batchOwner(profile) {
  return apiOrigin+':'+profile.id;
}

async function checkBatch() {
  const profile = staff;
  if (!profile) return;
  try {
    const draft = await readBatch(batchOwner(profile));
    if (staff === profile && !batchSession) setBatchAvailable(Boolean(draft));
  } catch {
    // The batch dialog reports storage errors when opened.
  }
}

async function openBatch() {
  if (batchSession || !staff) return;
  if (!navigator.locks) throw new Error(t('This browser cannot safely resume batches.'));
  const profile = staff;
  const owner = batchOwner(profile);
  const controller = {owner,active:true,ai:null,form:null};
  batchSession = controller;
  navigator.locks.request('folio-batch:'+owner,{ifAvailable:true},async lock => {
    if (!lock) throw new Error(t('This batch is open in another tab.'));
    if (staff !== profile || !controller.active) return;
    const draft = await readBatch(owner);
    if (!controller.active) return;
    const finished = new Promise(resolve => { controller.release = resolve; });
    controller.draft = draft;
    if (draft) reviewCoverBatch(controller);
    else batchCoverPicker(controller);
    await finished;
  }).catch(error => {
    if (batchSession === controller) closeBatch();
    report(error);
  });
}

function closeBatch() {
  const current = batchSession;
  if (!current) return;
  current.active = false;
  current.previewObserver?.disconnect();
  current.ai?.abort();
  Promise.resolve(current.pending).catch(() => {}).finally(() => current.release?.());
  batchSession = undefined;
}

function persistBatch(current) {
  if (!current.active || current.removing) return Promise.resolve();
  const done = writeBatch(current.owner,structuredClone(current.draft));
  current.pending = done;
  done.then(() => {
    if (current.active) setBatchAvailable(true);
  },() => {});
  return done.catch(() => {
    throw new Error(t('Could not save the batch on this device.'));
  });
}

function batchCoverPicker(current) {
  const aiAction = staff.cover_ai ? '<button class="secondary" value="ai">'+t('Identify whole batch with AI')+'</button>'+
    '<small>'+t('Batch AI sends the selected cover photos to Cloudflare.')+'</small>' : '';
  showDialog(t('Batch upload'),'<form id="batch-cover-form" class="stack">'+
    '<p>'+t('Select several cover photos, then review and approve the books you want to save.')+'</p>'+
    '<label>'+t('Cover photos')+'<input type="file" accept="image/*" multiple required></label>'+
    formStatus+'<div class="actions"><button class="primary">'+t('Start review')+'</button>'+aiAction+'</div></form>');
  bindForm('#batch-cover-form',async (_fields,form,event) => {
    const files = Array.from($('input',form).files);
    current.draft = {items:files.map(file => ({file,key:crypto.randomUUID(),fields:{}})),index:0,saved:0,skipped:0};
    await persistBatch(current);
    if (!current.active) return;
    reviewCoverBatch(current);
    if (event.submitter?.value === 'ai') runBatchAi(current);
  });
}

async function discardBatch(current) {
  if (current.removing) return;
  current.removing = true;
  current.ai?.abort();
  try {
    await (current.pending = removeBatch(current.owner));
  } catch (error) {
    current.removing = false;
    throw error;
  }
  if (!current.active) return;
  setBatchAvailable(false);
  dialog.close();
  closeBatch();
}

function remainingBatchItems(batch) {
  return batch.items.slice(batch.index).filter(item => !item.code);
}

async function finishBatchItem(current,item,code) {
  const batch = current.draft;
  const previousIndex = batch.index;
  if (code) { item.code = code; batch.saved++; }
  else { batch.index++; batch.skipped++; }
  while (batch.items[batch.index]?.code) batch.index++;
  try { await persistBatch(current); }
  catch (error) {
    batch.index = previousIndex;
    if (code) { delete item.code; batch.saved--; }
    else batch.skipped--;
    throw error;
  }
}

function reviewCoverBatch(current) {
  current.previewObserver?.disconnect();
  const batch = current.draft;
  if (batch.index < batch.items.length) {
    if (current.singleReview) bookEditor(undefined,current);
    else bulkReview(current);
    return;
  }
  current.ai?.abort();
  current.pending = removeBatch(current.owner);
  current.pending.then(() => { if (current.active) setBatchAvailable(false); }).catch(error => report(error));
  showDialog(t('Batch complete'),'<div class="stack"><p>'+t('{saved} saved · {skipped} skipped',{
    saved:number(batch.saved),skipped:number(batch.skipped)
  })+'</p><div class="actions">'+batchPrintButton(batch)+button(t('Done'),'close','primary')+'</div></div>');
}

function updateBatchAi(current) {
  if (!current.form?.isConnected) return;
  const progress = $('[data-batch-progress]',current.form);
  if (!progress) return;
  const pending = remainingBatchItems(current.draft);
  const ready = pending.filter(item => item.suggestion).length;
  const failed = pending.filter(item => item.aiFailed).length;
  progress.textContent = t('{ready} ready · {failed} need review · {total} remaining',{
    ready:number(ready),failed:number(failed),total:number(pending.length)
  });
  const warning = $('[data-cover-warning]',current.form);
  warning.hidden = coverWarningDay !== utcDay();
  const run = $('[data-action=batch-ai]',current.form);
  run.textContent = t(current.ai?'Pause AI':current.draft.aiStarted?'Continue AI':'Identify whole batch with AI');
  run.disabled = !current.ai && (current.manualAi || !pending.some(item => item.file && !item.suggestion && !item.aiFailed));
  current.updateRecognition?.();
}

async function runBatchAi(current) {
  if (!current.active || current.removing || current.manualAi || !staff?.cover_ai) return;
  if (current.ai) {
    current.ai.abort();
    return;
  }
  if (!navigator.onLine || document.hidden) {
    showToast(t('Connect to the internet and keep Folio open to identify covers.'));
    return;
  }
  const controller = new AbortController();
  current.ai = controller;
  current.draft.aiStarted = true;
  updateBatchAi(current);
  try {
    await persistBatch(current);
    for (const [index,item] of current.draft.items.entries()) {
      if (controller.signal.aborted || !current.active || document.hidden || !navigator.onLine) break;
      if (index < current.draft.index || item.code || !item.file || item.suggestion || item.aiFailed || recognizingCovers.has(item)) continue;
      const file = item.file;
      recognizingCovers.add(item);
      try {
        const image = await aiCoverImage(file).catch(() => null);
        if (!image) {
          item.aiFailed = true;
        } else {
          if (controller.signal.aborted || index < current.draft.index || item.code || item.file !== file) continue;
          const suggestion = await api('/cover-ai',{method:'POST',data:{image},signal:controller.signal});
          if (controller.signal.aborted || index < current.draft.index || item.code || item.file !== file) continue;
          if (Object.values(suggestion).some(Boolean)) item.suggestion = suggestion;
          else item.aiFailed = true;
        }
      } catch (error) {
        if (controller.signal.aborted) break;
        if (!error.status || !navigator.onLine || error.status === 429 || error.status >= 500) {
          showToast(t(error.message));
          break;
        }
        item.aiFailed = true;
      } finally {
        recognizingCovers.delete(item);
      }
      await persistBatch(current);
      current.applySuggestion?.(item);
      updateBatchAi(current);
    }
  } catch (error) {
    report(error);
  } finally {
    current.ai = null;
    updateBatchAi(current);
  }
}

function batchAiPanel() {
  if (!staff.cover_ai) return '';
  return '<div class="stack"><p data-batch-progress role="status"></p>'+
    '<p class="notice" data-cover-warning hidden>'+t(coverWarning)+'</p>'+button('','batch-ai')+
    '<small>'+t('Batch AI sends the selected cover photos to Cloudflare.')+'</small></div>';
}

function batchCodes(batch) {
  return batch.items.flatMap(item => item.code ? [item.code] : []);
}

function batchPrintButton(batch) {
  return batchCodes(batch).length ? button(t('Print saved QR labels'),'print-batch') : '';
}

function printLabels(codes) {
  const labels = [...new Set(codes)].filter(code => /^B[0-9]{4,}$/.test(code));
  if (!labels.length) return;
  let sheet = $('#print-labels');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'print-labels';
    document.body.append(sheet);
  }
  sheet.innerHTML = labels.map(code => {
    const qr = qrcode(0,'M');
    qr.addData(code,'Alphanumeric');
    qr.make();
    return '<div class="qr-label">'+qr.createSvgTag(4,16)+'<strong>'+code+'</strong></div>';
  }).join('');
  window.addEventListener('afterprint',() => sheet.remove(),{once:true});
  window.print();
}

function showCopySaved(code) {
  refresh();
  showDialog(t('Book copy saved'),'<div class="stack"><p>'+html(t('Copy {code} catalogued.',{code}))+
    '</p><div class="actions">'+button(t('Print QR label'),'print-qr:'+code,'primary')+
    button(t('Done'),'close')+'</div></div>');
}

function bulkReview(current) {
  const batch = current.draft;
  const items = remainingBatchItems(batch);
  const ready = item => Boolean(item.fields.title?.trim() && item.fields.author?.trim());
  const duplicateOptions = item => !item.duplicates ? '' :
    '<label>'+t('Possible duplicate')+'<select data-duplicate><option value="">'+t('Choose how to save')+
    '</option>'+item.duplicates.filter(match => !match.archived_at).map(match =>
      '<option value="'+Number(match.id)+'"'+(String(match.id)===item.duplicateChoice?' selected':'')+'>'+
      html(t('Add a copy to {title}',{title:match.title+' · '+match.author}))+'</option>').join('')+
    '<option value="distinct"'+(item.duplicateChoice==='distinct'?' selected':'')+'>'+
    t('Save as separate title')+'</option></select></label>';
  showDialog(t('Review batch'),'<form id="bulk-review" class="stack" novalidate>'+batchAiPanel()+
    '<div class="actions">'+button(t('Review one at a time'),'batch-individual')+batchPrintButton(batch)+
    button(t('Discard batch'),'bulk-discard','text-button')+'</div>'+
    '<div class="actions">'+button(t('Approve all ready'),'approve-ready')+
    '<button type="submit" class="primary">'+t('Save approved')+'</button></div>'+
    '<p data-bulk-status role="status"></p>'+formStatus+
    items.map((item,index) => '<fieldset class="panel stack" data-bulk-row><legend>'+
      html(item.file?.name || item.name || t('Cover {current} of {total}',{current:number(index+1),total:number(items.length)}))+
      '</legend><div class="bulk-cover"><img class="detail-cover" alt="'+t('Cover preview')+'" hidden><div class="stack">'+
      fieldInput('Title','title',item.fields.title,240,true)+fieldInput('Author','author',item.fields.author,240,true)+
      fieldInput('Publisher','publisher',item.fields.publisher,240)+copyInputs(item.fields)+'</div></div>'+
      '<div data-duplicate-options>'+duplicateOptions(item)+'</div>'+
      '<label class="check"><input type="checkbox" data-approve'+(item.approved?' checked':'')+'> '+t('Approve for saving')+
      '</label><p class="notice error" data-bulk-error hidden></p></fieldset>').join('')+'</form>');

  const form = $('#bulk-review');
  const rows = [...form.querySelectorAll('[data-bulk-row]')];
  const previews = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      const preview = $('img',target);
      coverImage(previews.get(target)).then(image => {
        if (!preview.isConnected) return;
        preview.src = image;
        preview.hidden = false;
      }).catch(() => {});
      previews.delete(target);
    }
  },{root:dialog,rootMargin:'200px'});
  current.previewObserver = observer;
  const selected = () => items.filter(item => item.approved && ready(item) && (!item.duplicates || item.duplicateChoice));
  const saveButton = $('button[type=submit]',form);
  const sync = () => {
    const count = selected().length;
    $('[data-bulk-status]',form).textContent = t('{count} approved to save',{count:number(count)});
    saveButton.disabled = !count;
  };
  const checkpoint = () => persistBatch(current).catch(error => report(error,form));
  current.form = form;
  current.updateRecognition = undefined;
  current.applySuggestion = item => {
    const row = rows[items.indexOf(item)];
    if (!row?.isConnected || !item.suggestion || item.appliedSuggestion || item.code) return;
    for (const key of ['title','author','publisher']) {
      if (item.edited?.[key] || item.fields[key]?.trim() || !item.suggestion[key]) continue;
      item.fields[key] = $('[name='+key+']',row).value = item.suggestion[key];
    }
    item.appliedSuggestion = true;
    sync();
    checkpoint();
  };
  for (const [index,item] of items.entries()) {
    const row = rows[index];
    if (item.file) {
      previews.set(row,item.file);
      current.previewObserver.observe(row);
    }
    row.addEventListener('input',event => {
      const input = event.target;
      if (input.name) {
        if (['title','author','publisher'].includes(input.name)) (item.edited ||= {})[input.name] = true;
        if (['title','author'].includes(input.name) && item.duplicates) {
          delete item.duplicates;
          delete item.duplicateChoice;
          $('[data-duplicate-options]',row).replaceChildren();
        }
        item.fields[input.name] = input.value;
      }
      if (input.matches('[data-approve]')) item.approved = input.checked;
      if (input.matches('[data-duplicate]')) item.duplicateChoice = input.value;
      sync();
      checkpoint();
    });
    current.applySuggestion(item);
  }
  $('[data-action=approve-ready]',form).onclick = () => {
    for (const [index,item] of items.entries()) {
      if (ready(item) && (!item.duplicates || item.duplicateChoice)) {
        item.approved = $('[data-approve]',rows[index]).checked = true;
      }
    }
    sync();
    checkpoint();
  };
  $('[data-action=batch-individual]',form).onclick = () => {
    if (busy || current.removing) return;
    current.singleReview = true;
    reviewCoverBatch(current);
  };
  $('[data-action=bulk-discard]',form).onclick = () => {
    if (busy || !window.confirm(t('Discard the unfinished batch on this device?'))) return;
    discardBatch(current).catch(error => report(error,form));
  };
  const run = $('[data-action=batch-ai]',form);
  if (run) run.onclick = () => runBatchAi(current);
  sync();
  updateBatchAi(current);
  bindForm('#bulk-review',async () => {
    if (!current.active || current.removing) return;
    current.ai?.abort();
    form.inert = true;
    let saved = 0;
    let hadDuplicate = false;
    const errors = new Map();
    try {
      await persistBatch(current);
      for (const item of selected()) {
        if (!current.active) break;
        const choice = item.duplicateChoice;
        const fields = {...item.fields,condition:item.fields.condition || 'Good',save_key:item.key};
        if (choice === 'distinct') fields.confirm_distinct = true;
        else if (choice) fields.existing_id = Number(choice);
        try {
          fields.cover_image = item.file ? await coverImage(item.file) : null;
          if (!current.active) break;
          const result = await api('/books',{method:'POST',data:fields});
          if (result.duplicates) {
            item.duplicates = result.duplicates;
            delete item.duplicateChoice;
            hadDuplicate = true;
            await persistBatch(current);
          } else {
            if (!/^B[0-9]{4,}$/.test(result.internal_code || '')) throw new Error(t('The server did not confirm the copy code.'));
            await finishBatchItem(current,item,result.internal_code);
            saved++;
          }
        } catch (error) {
          errors.set(item,error.message);
          if (!error.status || error.status >= 500 || error.status === 429) break;
        }
      }
    } finally {
      form.inert = false;
      if (saved) refresh();
    }
    if (!current.active || !form.isConnected) return;
    reviewCoverBatch(current);
    const next = $('#bulk-review');
    if (next && errors.size) {
      remainingBatchItems(batch).forEach((item,index) => {
        if (!errors.has(item)) return;
        const output = next.querySelectorAll('[data-bulk-error]')[index];
        output.hidden = false;
        output.textContent = errors.get(item);
      });
    }
    if (saved || hadDuplicate) {
      const message = [saved ? t('{count} copies saved',{count:number(saved)}) : '',
        hadDuplicate ? t('Choose how to save the possible duplicates, then try again.') : ''].filter(Boolean).join(' ');
      if (next) $('[data-bulk-status]',next).prepend(message+' ');
      showToast(message);
    }
  });
}

function bookEditor(book,current) {
  const batch = current?.draft;
  const item = batch?.items[batch.index];
  const draft = item?.fields || book;
  const progressPanel = current ? '<div class="actions">'+button(t('Back to bulk review'),'batch-grid')+
    batchPrintButton(batch)+'</div>'+batchAiPanel() : '';
  const edit = Boolean(book);
  let cover = undefined;
  const batchProgress = batch ? '<p class="notice">'+html(t('Cover {current} of {total}',{
    current:number(batch.index+1),total:number(batch.items.length)
  }))+' · '+html(item.file?.name || item.name)+'</p>' : '';
  showDialog(edit?t('Edit title'):t('Add a book'),'<form id="book-form" class="stack">'+batchProgress+progressPanel+
    '<div class="panel stack"><div class="split">'+captureLabel(t('Photograph cover'),'cover-camera')+'<label>'+t('Choose cover image')+'<input id="cover-file" type="file" accept="image/*"></label></div>'+
    '<div class="split"><label>'+t('OCR language')+'<select id="ocr-language"><option value="eng">'+t('English')+'</option><option value="ell">'+t('Greek')+'</option><option value="eng+ell">'+t('English and Greek')+'</option></select></label>'+
    button(t('Read cover text'),'ocr')+'</div>'+
    (staff.cover_ai ? '<div class="actions">'+button(t('Identify cover with AI'),'identify-cover')+'</div><small>'+t('Sends only the selected cover photo to Cloudflare.')+'</small>' : '')+
    '<p id="ocr-progress" class="muted" role="status"></p><label id="ocr-label" hidden>'+t('Detected text')+'<textarea id="ocr-text" readonly></textarea></label>'+
    '<img id="cover-preview" class="detail-cover" alt="'+t('Cover preview')+'" hidden>'+
    button(t('Remove cover'),'remove-cover','text-button')+'</div>'+
    fieldInput('Title','title',draft?.title,240,true)+fieldInput('Author','author',draft?.author,240,true)+fieldInput('Publisher','publisher',draft?.publisher,240)+
    '<label>'+t('Description')+'<textarea name="description" maxlength="4000">'+html(draft?.description)+'</textarea></label>'+
    (edit?'':copyInputs(draft))+formStatus+'<div id="duplicates" class="stack" hidden></div><div class="actions">'+
    '<button type="submit" class="primary">'+(edit?t('Save changes'):t('Save book and copy'))+'</button>'+
    (batch ? button(t('Skip cover'),'batch-skip','text-button')+button(t('Discard batch'),'batch-discard','text-button') : '')+'</div></form>');
  const form = $('#book-form');
  if (language === 'el') $('#ocr-language',form).value = 'ell';
  const image = $('#cover-preview',form);
  const status = $('#ocr-progress',form);
  const readButton = $('[data-action=ocr]',form);
  const aiButton = $('[data-action=identify-cover]',form);
  const fileInputs = [...form.querySelectorAll('input[type=file]')];
  let file;
  let photoGeneration = 0;
  let lastOcrTitle;
  function setRecognitionBusy(active) {
    readButton.disabled = active || !file;
    if (aiButton) aiButton.disabled = active || !file || Boolean(current?.ai);
  }
  function updateCover(value) {
    image.hidden = !value;
    if (value) image.src = value;
    else image.removeAttribute('src');
  }
  if (current) current.updateRecognition = () => {
    if (aiButton) aiButton.disabled = Boolean(current.ai || current.manualAi || !file);
  };
  updateCover(book?.cover_image);
  setRecognitionBusy(false);
  async function loadCover(selected) {
    const context = ++photoGeneration;
    file = selected;
    setRecognitionBusy(false);
    status.textContent = t('Preparing cover preview…');
    const save = $('button[type=submit]',form);
    save.disabled = true;
    try {
      const image = await coverImage(selected);
      if (context !== photoGeneration) return;
      cover = image;
      updateCover(cover);
      status.textContent = t(item?.suggestion ? 'Review the AI suggestions before saving.' : item?.aiFailed
        ? 'AI could not read this cover. Try a clearer photo or enter the details manually.'
        : 'Cover ready. Read the text or enter the details manually.');
    } catch (error) {
      if (context === photoGeneration) status.textContent = t(error.message);
    } finally {
      if (context === photoGeneration) save.disabled = false;
    }
  }
  for (const input of fileInputs) input.onchange = () => {
    if (!input.files[0]) return;
    if (item) {
      item.file = input.files[0];
      item.name = item.file.name;
      delete item.suggestion;
      delete item.appliedSuggestion;
      delete item.aiFailed;
      checkpoint();
      updateBatchAi(current);
    }
    loadCover(input.files[0]);
  };
  const checkpoint = () => {
    if (!item || !current.active || !form.isConnected) return;
    item.fields = Object.fromEntries(new FormData(form));
    persistBatch(current).catch(error => report(error,form));
  };
  if (current) {
    current.form = form;
    current.applySuggestion = entry => {
      if (entry === item && form.isConnected && entry.suggestion && !entry.appliedSuggestion) applySuggestion(entry.suggestion,true);
    };
    form.addEventListener('input',event => {
      if (['title','author','publisher'].includes(event.target.name)) {
        (item.edited ||= {})[event.target.name] = true;
      }
      checkpoint();
    });
    if (item.file) loadCover(item.file);
    if (item.suggestion && !item.appliedSuggestion) applySuggestion(item.suggestion,true);
    const run = $('[data-action=batch-ai]',form);
    if (run) run.onclick = () => runBatchAi(current);
    $('[data-action=batch-grid]',form).onclick = () => {
      if (busy || current.manualAi) return;
      current.singleReview = false;
      reviewCoverBatch(current);
    };
    updateBatchAi(current);
    $('[data-action=batch-skip]',form).onclick = async () => {
      if (busy || !current.active || current.removing) return;
      busy++;
      try {
        await finishBatchItem(current,item);
        if (current.active && form.isConnected) reviewCoverBatch(current);
      } catch (error) { report(error,form); }
      finally { busy--; }
    };
    $('[data-action=batch-discard]',form).onclick = () => {
      if (busy || !window.confirm(t('Discard the unfinished batch on this device?'))) return;
      discardBatch(current).catch(error => report(error,form));
    };
  }
  $('[data-action=remove-cover]',form).onclick = () => {
    photoGeneration++;
    file = undefined;
    cover = null;
    if (item) {
      item.name = item.file?.name || item.name;
      item.file = null;
      delete item.suggestion;
      delete item.appliedSuggestion;
      delete item.aiFailed;
      checkpoint();
      updateBatchAi(current);
    }
    fileInputs.forEach(input => {input.value = '';});
    setRecognitionBusy(false);
    $('button[type=submit]',form).disabled = false;
    $('#ocr-label',form).hidden = true;
    updateCover(null);
    status.textContent = t('Cover removed.');
  };
  readButton.onclick = async () => {
    if (!file || busy || current?.ai || current?.removing || (item && recognizingCovers.has(item))) return;
    const context = photoGeneration;
    setRecognitionBusy(true);
    status.textContent = t('Loading OCR…');
    try {
      const text = await recognize(file,$('#ocr-language',form).value,(message,values) => {
        if (photoGeneration === context) status.textContent = t(message,values);
      });
      if (photoGeneration !== context || !form.isConnected) return;
      if (text) {
        $('#ocr-label',form).hidden = false;
        $('#ocr-text',form).value = text;
        const candidate = text.split('\n').map(line => line.trim()).filter(line => line.length >= 3).sort((a,b) => b.length-a.length)[0];
        if (!form.elements.title.value && candidate) {
          lastOcrTitle = candidate.slice(0,240);
          form.elements.title.value = lastOcrTitle;
          checkpoint();
        }
      }
      status.textContent = text ? t('Review the suggestion and complete the details before saving.') : t('No clear text was detected. Enter the details manually.');
    } catch (error) {
      if (photoGeneration === context) status.textContent = t(error.message || 'OCR failed. Enter the details manually.');
    } finally {
      if (photoGeneration === context) setRecognitionBusy(false);
    }
  };

  function applySuggestion(suggestion, automatic = false) {
    let applied = false;
    for (const key of ['title','author','publisher']) {
      const input = form.elements[key];
      if ((!automatic || !item.edited?.[key]) && suggestion[key] &&
          (!input.value.trim() || key === 'title' && input.value === lastOcrTitle)) {
        input.value = suggestion[key];
        applied = true;
      }
    }
    if (applied) lastOcrTitle = undefined;
    if (item) item.appliedSuggestion = true;
    status.textContent = t(applied
      ? 'Review the AI suggestions before saving.'
      : Object.values(suggestion).some(Boolean)
        ? 'AI found details. Clear a field to let AI suggest a replacement.'
        : 'AI could not read this cover. Try a clearer photo or enter the details manually.');
    checkpoint();
  }

  if (aiButton) aiButton.onclick = async () => {
    if (!file || busy || current?.ai || current?.removing || (item && recognizingCovers.has(item))) return;
    const context = photoGeneration;
    setRecognitionBusy(true);
    if (item) {
      recognizingCovers.add(item);
      current.manualAi = true;
      updateBatchAi(current);
    }
    status.textContent = t('Identifying the cover…');
    try {
      const image = await aiCoverImage(file);
      if (photoGeneration !== context || !form.isConnected || !dialog.open) return;
      const suggestion = await api('/cover-ai',{method:'POST',data:{image}});
      if (photoGeneration !== context || !form.isConnected || !dialog.open) return;
      if (item) {
        item.suggestion = Object.values(suggestion).some(Boolean) ? suggestion : undefined;
        item.aiFailed = !item.suggestion;
        updateBatchAi(current);
      }
      applySuggestion(suggestion);
    } catch (error) {
      if (photoGeneration === context) status.textContent = t(error.message);
    } finally {
      if (item) {
        recognizingCovers.delete(item);
        current.manualAi = false;
        updateBatchAi(current);
      }
      if (photoGeneration === context) setRecognitionBusy(false);
    }
  };

  async function save(fields,override={}) {
    if (item) {
      if (current.removing) return;
      item.fields = fields;
      await persistBatch(current);
      if (!current.active || current.removing) return;
    }
    const result = await api(edit?'/books/'+book.id:'/books',{
      method:edit?'PUT':'POST',data:{...fields,...override,save_key:item?.key,cover_image:cover ?? null,keep_cover:cover===undefined,version:book?.version}
    });
    if (result.duplicates) {
      const box = $('#duplicates',form);
      box.hidden = false;
      box.innerHTML = '<p class="notice">'+t('Similar titles already exist. Choose where to add this physical copy.')+'</p>'+
        result.duplicates.map(match => '<div class="row"><div><strong>'+html(match.title)+'</strong><small>'+html(match.author)+(match.archived_at?' · '+t('Archived'):'')+'</small></div>'+
          (match.archived_at?'':button(t('Use this title'),'use:'+match.id))+'</div>').join('')+
        button(t('Save as separate title'),'distinct');
      const snapshot = JSON.stringify(fields);
      for (const choice of box.querySelectorAll('button')) choice.onclick = async () => {
        if (busy) return;
        if (JSON.stringify(Object.fromEntries(new FormData(form))) !== snapshot) {
          box.hidden = true;
          return report(new Error(t('Details changed. Save again to check for duplicates.')),form);
        }
        busy++;
        choice.disabled = true;
        try {
          await save(fields,choice.dataset.action === 'distinct' ? {confirm_distinct:true} : {existing_id:Number(choice.dataset.action.split(':')[1])});
        } catch (error) { report(error,form); }
        finally { busy--; choice.disabled = false; }
      };
      return;
    }
    const message = edit?t('Title updated.'):t('Copy {code} catalogued.',{code:result.internal_code});
    if (batch) {
      await finishBatchItem(current,item,result.internal_code);
      showToast(message);
      refresh();
      if (current.active && dialog.open && form.isConnected) reviewCoverBatch(current);
    } else if (edit) changed(message);
    else if (dialog.open && form.isConnected) showCopySaved(result.internal_code);
    else refresh();
  }
  bindForm('#book-form',fields => save(fields));
}

async function bookDetails(bookId) {
  const context = generation;
  const book = await api('/books/'+bookId);
  if (context !== generation) return;
  const records = book.copies.map(copy => '<div class="record"><div class="row"><div><h3>'+html(copy.internal_code)+'</h3><small>'+copyDescription(copy)+'</small></div>'+
    badge(copy.status==='available'?t('Available'):t('Borrowed'),copy.status==='borrowed'?'warn':'')+'</div>'+
    '<div class="actions">'+button(t('Print QR label'),'print-qr:'+copy.internal_code)+
    (book.archived_at?'':button(t('Edit copy'),'copy-edit:'+copy.internal_code)+
      button(copy.status==='available'?t('Check out'):t('Return'),'circulate:'+copy.internal_code+':'+copy.status))+'</div></div>').join('');
  showDialog(book.title,'<div class="stack"><p>'+html(book.author)+(book.publisher?' · '+html(book.publisher):'')+'</p>'+
    (book.cover_image?'<img class="detail-cover" src="'+html(book.cover_image)+'" alt="'+html(t('Cover of {title}',{title:book.title}))+'">':'')+
    (book.description?'<p>'+html(book.description)+'</p>':'')+
    '<p class="muted">'+t('Catalogued by {staff} on {date}',{staff:html(book.catalogued_by),date:niceDate(book.created_at)})+'</p>'+
    '<div class="actions">'+(book.archived_at?button(t('Restore title'),'restore:'+book.id):button(t('Add physical copy'),'copy-add:'+book.id,'primary','plus')+
      button(t('Edit title'),'book-edit:'+book.id)+button(t('Archive title'),'archive:'+book.id,'danger'))+
    (staff.can_delete_titles?button(t('Delete permanently'),'book-delete:'+book.id,'danger'):'')+'</div>'+
    '<h3>'+t('Physical copies')+'</h3>'+records+'</div>');
  const edit = $('[data-action^="book-edit"]',dialog);
  if (edit) edit.onclick = () => bookEditor(book);
}
function copyEditor(bookId,copy) {
  showDialog(copy?t('Edit copy {code}',{code:copy.internal_code}):t('Add a physical copy'),
    '<form id="copy-form" class="stack">'+copyInputs(copy)+formStatus+'<button class="primary">'+t('Save copy')+'</button></form>');
  bindForm('#copy-form',async data => {
    const result = copy ? await api('/copies/'+copy.internal_code,{method:'PUT',data}) :
      await api('/books',{method:'POST',data:{...data,existing_id:bookId}});
    if (copy) changed(t('Copy updated.'));
    else if (dialog.open && $('#copy-form')) showCopySaved(result.internal_code);
    else refresh();
  });
}

async function scanBarcode(event) {
  const input = event.currentTarget;
  const file = input.files[0];
  const form = input.form;
  if (!file || pendingForms.has(form)) return;
  const status = $('.form-status',form);
  const run = generation;
  input.disabled = true;
  status.hidden = false;
  status.textContent = t('Reading barcode…');
  try {
    const code = await barcode(file);
    if (run !== generation) return;
    form.elements.q.value = code;
    form.requestSubmit();
  } catch (error) {
    if (run === generation) report(error,form);
  } finally {
    input.disabled = false;
    input.value = '';
  }
}
let circulationQuery = '';
let copyRequest = 0;
async function findCopy(value, activePage=page, context=generation) {
  const code = value.trim().toUpperCase();
  const isReturn = activePage === 'return';
  const request = ++copyRequest;
  const stillHere = () => context === generation && request === copyRequest;
  if (isReturn && !/^B\d{4,}$/.test(code)) throw new Error(t('Enter a copy code such as B0001.'));
  circulationQuery = value;
  circulationSnapshot = null;
  if (/^B\d{4,}$/.test(code)) {
    const copy = await api('/copies/'+code);
    if (stillHere()) showCirculationCopy(copy,isReturn);
    return;
  }
  const {books} = await api('/books?q='+encodeURIComponent(value.trim())+'&status=available');
  if (!stillHere()) return;
  $('#circulation-results').innerHTML = books.map(book => '<div class="row"><div><h3>'+html(book.title)+'</h3><small>'+html(book.author)+' · '+t('{count} available',{count:book.available})+'</small></div>'+button(t('Choose copy'),'choose:'+book.id)+'</div>').join('') || empty(t('No available copies match that search.'));
}
function showCirculationCopy(copy,isReturn) {
  circulationSnapshot = copy;
  const target = $('#circulation-results');
  const eligible = isReturn ? copy.loan_id : copy.status === 'available' && !copy.archived_at;
  const summary = '<div class="row"><span class="record-icon">'+icon('book')+'</span><div><h3>'+html(copy.title)+'</h3><small>'+html(copy.author)+' · '+html(copy.internal_code)+(copy.shelf_location?' · '+shelfLabel(copy):'')+'</small></div>'+
    badge(copy.archived_at?t('Archived'):copy.status==='available'?t('Available'):t('Borrowed'),copy.status==='borrowed'?'warn':'')+'</div>';
  if (!eligible) {
    target.innerHTML = summary+empty(isReturn?t('There is no open loan for this copy.'):t('This copy is unavailable for checkout.'));
    return;
  }
  if (isReturn) {
    target.innerHTML = summary+'<form id="circulation-form" class="stack"><p>'+t('Borrowed by')+' <strong>'+html(copy.borrower_name)+'</strong> '+t('on')+' '+niceDate(copy.checkout_date)+'. '+t('Due {date}',{date:niceDate(copy.due_date)})+'. '+(copy.due_date<copy.today?badge(t('Overdue'),'warn'):'')+'</p>'+
      '<p>'+t('The return will be recorded with the current time.')+'</p>'+formStatus+'<button class="primary">'+t('Confirm return')+'</button></form>';
    bindForm('#circulation-form',async () => {
      const context = generation;
      await api('/return',{method:'POST',data:{loan_id:copy.loan_id}});
      showToast(t('{code} returned.',{code:copy.internal_code}));
      if (context === generation) await findCopy(copy.internal_code);
    });
  } else {
    const suggested = new Date(copy.today+'T12:00:00Z');
    suggested.setUTCDate(suggested.getUTCDate()+14);
    target.innerHTML = summary+'<form id="circulation-form" class="stack"><div class="split">'+fieldInput('Borrower name','borrower_name','',160,true)+
      '<label>'+t('Due date')+'<input name="due_date" type="date" required min="'+html(copy.today)+'" value="'+suggested.toISOString().slice(0,10)+'"></label></div>'+
      formStatus+'<button class="primary">'+t('Confirm checkout')+'</button></form>';
    bindForm('#circulation-form',async data => {
      const context = generation;
      await api('/checkout',{method:'POST',data:{...data,copy_id:copy.id}});
      showToast(t('{code} checked out.',{code:copy.internal_code}));
      if (context === generation) await findCopy(copy.internal_code);
    });
  }
}
async function chooseCopy(bookId) {
  const context = generation;
  const {copies} = await api('/books/'+bookId);
  if (context !== generation) return;
  $('#circulation-results').innerHTML = '<div class="actions">'+button(t('Back to search results'),'search-back','text-button')+'</div>'+
    (copies.filter(copy => copy.status==='available').map(copy => '<div class="row"><div><h3>'+html(copy.internal_code)+'</h3><small>'+copyDescription(copy)+'</small></div>'+
      button(t('Select'),'select-copy:'+copy.internal_code)+'</div>').join('') || empty(t('All copies are currently unavailable.')));
}
function confirmAction(title, message, label, handler, kind='primary') {
  showDialog(title,'<form id="confirm-form" class="stack"><p>'+html(message)+'</p>'+formStatus+'<div class="actions"><button class="'+kind+'">'+html(label)+'</button>'+button(t('Cancel'),'close')+'</div></form>');
  bindForm('#confirm-form',handler);
}
function changed(message) {
  dialog.close();
  showToast(message);
  refresh();
}
function oneTimePassword(password) {
  showDialog(t('Account password'),'<div class="stack"><p>'+t('Copy this generated password and share it privately with the librarian. It is displayed here once.')+'</p><label>'+t('Password')+'<input readonly value="'+html(password)+'"></label>'+
    button(t('Done'),'close','primary')+'</div>');
  refresh();
}
function addStaff() {
  showDialog(t('Add staff account'),'<form id="staff-form" class="stack">'+fieldInput('Username','username','',40,true)+
    '<label>'+t('Role')+'<select name="role"><option value="librarian">'+t('Librarian')+'</option><option value="admin">'+t('Administrator')+'</option></select></label>'+
    formStatus+'<button class="primary">'+t('Create account')+'</button></form>');
  bindForm('#staff-form',async data => oneTimePassword((await api('/staff',{method:'POST',data})).password));
}
async function manageStaff(staffId) {
  const context = generation;
  const person = (await api('/staff')).find(record => String(record.id)===staffId);
  if (!person || generation !== context) return;
  showDialog(t('Manage {username}',{username:person.username}),'<div class="stack"><p>'+(person.active?t('This account can sign in.'):t('This account is disabled.'))+'</p><div class="actions">'+
    button(t('Reset password'),'staff-change:'+staffId+':reset')+
    button(person.active?t('Disable account'):t('Enable account'),'staff-change:'+staffId+':'+(person.active?'disable':'enable'),person.active?'danger':'primary')+'</div></div>');
}
async function exportFile(kind) {
  const result = await api('/export/'+kind);
  const url = URL.createObjectURL(result);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = kind+'.csv';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url),30000);
}

async function action(event) {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const [action,value,extra] = control.dataset.action.split(':');
  try {
    if (action === 'close') { closeBatch(); dialog.close(); }
    if (action === 'add') bookEditor();
    if (action === 'account' && staff && !busy) accountSettings();
    if (action === 'password-settings' && !busy) await openPasswordSettings(control);
    if (action === 'print-qr') printLabels([value]);
    if (action === 'print-batch' && batchSession?.draft) printLabels(batchCodes(batchSession.draft));
    if (action === 'batch-add') await openBatch();
    if (action === 'book') await bookDetails(value);
    if (action === 'copy-add') copyEditor(value);
    if (action === 'copy-edit') copyEditor(null,await api('/copies/'+value));
    if (action === 'book-delete') {
      const title = $('#dialog-title').textContent;
      confirmAction(t('Delete title permanently'),t('Delete “{title}” and all its copies and loan history? This cannot be undone.',{title}),
        t('Delete permanently'),async () => {
          await api('/books/'+value,{method:'DELETE'});
          changed(t('Title deleted permanently.'));
        },'danger');
    }
    if (action === 'archive' || action === 'restore') {
      const archiving = action === 'archive';
      confirmAction(archiving?t('Archive title'):t('Restore title'),archiving?t('The title will move to the archived catalogue. Its copies and loan history will be retained.'):t('The title and its copies will reappear in the active catalogue.'),archiving?t('Archive title'):t('Restore title'),
        async () => {
          await api('/books/'+value+'/'+action,{method:'POST',data:{}});
          changed(archiving?t('Title archived.'):t('Title restored.'));
        });
    }
    if (action === 'export') await exportFile(value);
    if (action === 'choose') await chooseCopy(value);
    if (action === 'select-copy') await findCopy(value);
    if (action === 'search-back') await findCopy(circulationQuery);
    if (action === 'circulate') {
      const target = extra==='available'?'borrow':'return';
      requestedCopy = value;
      dialog.close();
      if (page === target) await navigate();
      else location.hash = target;
    }
    if (action === 'history') {
      historyPage = Math.max(1,historyPage+(value==='next'?1:-1));
      await refresh(true);
    }
    if (action === 'staff-add') addStaff();
    if (action === 'staff-manage') await manageStaff(value);
    if (action === 'staff-change') {
      const labels = {reset:t('Reset password'),disable:t('Disable account'),enable:t('Enable account')};
      confirmAction(labels[extra],extra==='enable'?t('This librarian will be able to sign in again.'):t('This will revoke the librarian’s existing sessions.'),labels[extra],async () => {
        const result = await api('/staff/'+value,{method:'PUT',data:{action:extra}});
        if (result.password) oneTimePassword(result.password);
        else changed(extra==='enable'?t('Account enabled.'):t('Account disabled.'));
      });
    }
    if (action === 'refresh') await refresh(true);
  } catch (error) {
    report(error);
  }
}
$('#sign-in').onclick = startSignIn;
$('#logout').innerHTML = icon('logout');
$('#logout').onclick = async () => {
  let message = t('Signed out.');
  try { await api('/logout',{method:'POST',data:{}}); }
  catch { message = t('Signed out on this device. The server could not confirm session revocation.'); }
  signOutLocal(message);
};
document.addEventListener('click',action);
dialog.addEventListener('close',() => {
  if (!dialog.open) {
    closeBatch();
    $('#dialog-body').replaceChildren();
  }
});
window.addEventListener('hashchange',navigate);
window.addEventListener('offline',() => { batchSession?.ai?.abort(); connection(t('Offline. The displayed inventory may be out of date. Changes require a connection.')); });
window.addEventListener('online',() => { connection(t('Reconnecting…')); syncVisible(); });
document.addEventListener('visibilitychange',() => {
  if (document.hidden) batchSession?.ai?.abort();
  else { checkBatch(); syncVisible(); }
});
async function syncVisible() {
  if (!staff || !navigator.onLine || busy || syncRunning) return;
  syncRunning = true;
  try {
    if (page === 'borrow' || page === 'return') {
      const previous = circulationSnapshot;
      if (!previous) {
        await api('/me');
        return;
      }
      const context = generation;
      const copy = await api('/copies/'+previous.internal_code);
      if (generation !== context || busy || circulationSnapshot !== previous) return;
      if (copy.status !== previous.status || copy.loan_id !== previous.loan_id || copy.archived_at !== previous.archived_at) {
        showCirculationCopy(copy,page === 'return');
        showToast(t('{code} was updated by another librarian.',{code:copy.internal_code}));
      }
    } else await refresh();
  } catch {
    // The connection indicator reports background failures.
  } finally {
    syncRunning = false;
  }
}
setInterval(() => { if (!document.hidden) syncVisible(); },20000);
if (!navigator.onLine) connection(t('Offline. Reconnect to reach the shared library.'));
if (apiOrigin && !apiHosted) {
  const install = document.createElement('a');
  install.href = apiOrigin+'/?lang='+language;
  install.textContent = t('Open the iPhone install version');
  install.className = 'text-button';
  $('.welcome-copy').append(install);
}
if ('serviceWorker' in navigator) {
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange',() => {
    if (controlled) $('#app-update').hidden = false;
    controlled = true;
  });
  $('#app-update button').onclick = () => location.reload();
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(registration => {
    const check = () => {
      if (!document.hidden && navigator.onLine) registration?.update().catch(() => {});
    };
    document.addEventListener('visibilitychange',check);
    window.addEventListener('pageshow',check);
    window.addEventListener('online',check);
  }).catch(() => {});
}
init();
