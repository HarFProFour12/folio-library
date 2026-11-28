import {API_ORIGIN, SIGNIN_CLIENT} from './config.js';
import {barcode, coverImage, recognize} from './capture.js';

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
const niceDate = value => new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(value.length === 10 ? value+'T12:00:00' : value));
const number = value => new Intl.NumberFormat().format(value);
const view = $('#view');
const dialog = $('#dialog');
const apiOrigin = API_ORIGIN || (['localhost','127.0.0.1'].includes(location.hostname) ? location.origin : '');
const apiHosted = apiOrigin === location.origin;
const getSession = key => sessionStorage.getItem('folio-'+key);
const setSession = (key,value) => value ? sessionStorage.setItem('folio-'+key,value) : sessionStorage.removeItem('folio-'+key);
let session = getSession('session');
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

async function api(path, {method='GET',data,signal}={}) {
  if (!apiOrigin) throw new Error('The library API has not been configured.');
  if (!navigator.onLine) {
    const message = 'Offline. Reconnect to reach the shared library.';
    connection(message);
    throw new Error(message);
  }
  let response;
  try {
    response = await fetch(apiOrigin+'/api'+path,{
      method, credentials:'omit', cache:'no-store',
      headers:{...(session ? {Authorization:'Bearer '+session} : {}),...(data ? {'Content-Type':'application/json'} : {})},
      body:data ? JSON.stringify(data) : undefined,
      signal: signal || AbortSignal.timeout(75000)
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    const message = method === 'GET' ? 'The library server is unreachable. Try again when connected.' :
      'The server did not confirm the change. Refresh and verify the record before retrying.';
    connection(message);
    throw new Error(message);
  }
  if (!response.ok) {
    if (response.status === 401 && staff) signOutLocal('Your session expired. Sign in again.');
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.error || 'The library server is unavailable. Try again.');
    error.status = response.status;
    if (response.status >= 500) connection(error.message);
    throw error;
  }
  connection();
  return response.headers.get('content-type')?.startsWith('text/csv') ? response.blob() : response.json();
}

function connection(message='') {
  const status = $('#sync');
  status.textContent = !navigator.onLine ? 'Offline' : message ? 'Connection issue' : 'Connected';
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
  $('#dialog-body').innerHTML = '<div class="dialog-head"><h2 id="dialog-title">'+html(title)+'</h2><button type="button" data-action="close" class="icon-button" aria-label="Close">'+icon('close')+'</button></div>'+content;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function report(error,form) {
  if (form?.isConnected) {
    const output = $('.form-status',form);
    if (output) {
      output.hidden = false;
      output.textContent = error.message;
      return;
    }
  }
  showToast(error.message);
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
    await handler(Object.fromEntries(new FormData(form)));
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
    status.textContent = 'The library API has not been configured.';
    return;
  }
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const verifier = btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
    const challenge = Array.from(new Uint8Array(hash),value => value.toString(16).padStart(2,'0')).join('');
    setSession('verifier',verifier);
    status.textContent = 'Opening secure sign-in. The free server may take about a minute to wake.';
    location.assign(apiOrigin+'/signin?challenge='+challenge+'&client='+SIGNIN_CLIENT);
  } catch {
    status.textContent = 'Sign-in needs HTTPS and browser session storage.';
  }
}

function signOutLocal(message='Signed out.') {
  session = null;
  staff = null;
  page = '';
  generation++;
  setSession('session',null);
  $('#shell').hidden = true;
  $('#signin').hidden = false;
  $('#auth-status').textContent = message;
  view.replaceChildren();
  dialog.close();
  $('#dialog-body').replaceChildren();
  $('#toast').textContent = '';
}
const pages = [
  ['dashboard','Overview','dashboard'],['catalogue','Catalogue','book'],['borrow','Borrow','borrow'],
  ['return','Return','return'],['history','History','history'],['staff','Staff','staff']
];
function startWorkspace(profile) {
  staff = profile;
  $('#signin').hidden = true;
  $('#shell').hidden = false;
  $('#username').textContent = staff.username;
  $('#staff-initial').textContent = staff.username[0].toUpperCase();
  $('#role').textContent = staff.role === 'admin' ? 'Administrator' : 'Librarian';
  $('#date-label').textContent = new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'}).format(new Date());
  $('#nav').innerHTML = pages.filter(([key]) => key !== 'staff' || staff.role === 'admin')
    .map(([key,label,glyph]) => '<a href="#'+key+'" data-page="'+key+'">'+icon(glyph)+html(label)+'</a>').join('');
  navigate();
}
async function init() {
  const grant = new URLSearchParams(location.hash.slice(1)).get('code');
  try {
    if (grant) {
      history.replaceState(null,'',location.pathname+location.search);
      const verifier = getSession('verifier');
      setSession('verifier',null);
      if (!verifier) throw new Error('Open staff sign-in from this same browser tab.');
      $('#auth-status').textContent = 'Completing sign-in…';
      ({token:session} = await api('/session',{method:'POST',data:{code:grant,verifier}}));
      setSession('session',session);
    }
    if (session) {
      $('#auth-status').textContent = 'Connecting to the shared library…';
      startWorkspace(await api('/me'));
    }
  } catch (error) {
    if (error.status === 401 || !session) signOutLocal(error.message);
    else $('#auth-status').textContent = error.message + ' Reload to reconnect.';
  }
}

const metric = (name,value,glyph) => '<div class="metric"><span class="tile-icon">'+icon(glyph)+'</span><strong>'+number(value)+'</strong><small>'+name+'</small></div>';
const loanBadge = loan => loan.return_date ? badge('Returned','neutral') : loan.overdue ? badge('Overdue','warn') : badge('On loan');
const bookRow = book => '<div class="row"><span class="record-icon">'+icon('book')+'</span><div><button class="text-button" data-action="book:'+book.id+'">'+html(book.title)+'</button><small>'+html(book.author)+' · '+html(book.created_by)+'</small></div>'+badge(book.copies+' '+(book.copies===1?'copy':'copies'),'neutral')+'</div>';
function dashboard(data) {
  const {stats,books,loans} = data;
  return '<div class="hero"><div><span class="overline">LIBRARY OVERVIEW</span><h1>Library desk</h1><p>Keep track of your collection and today’s circulation.</p></div><div class="actions">'+
    button('Add book','add','primary','plus')+link('Check out','#borrow','secondary','borrow')+'</div></div>'+
    '<div class="metrics">'+metric('Physical copies',stats.total,'book')+metric('Available',stats.available,'check')+
    metric('Borrowed',stats.borrowed,'borrow')+metric('Overdue',stats.overdue,'clock')+'</div>'+
    '<div class="columns"><section class="panel"><div class="panel-head"><h2>Recently catalogued</h2>'+link('Catalogue','#catalogue','text-button')+'</div><div class="rows">'+
    (books.map(bookRow).join('') || empty('Books you catalogue will appear here.'))+'</div></section>'+
    '<section class="panel"><div class="panel-head"><h2>Recent activity</h2>'+link('Loan history','#history','text-button')+'</div><div class="rows">'+
    (loans.map(loan => '<div class="row"><span class="record-icon">'+icon(loan.return_date?'return':'borrow')+'</span><div><strong>'+html(loan.title)+'</strong><small>'+html(loan.internal_code)+' · '+html(loan.borrower_name)+' · '+niceDate(loan.return_date || loan.checkout_date)+'</small></div>'+loanBadge(loan)+'</div>').join('') || empty('Checkouts and returns will appear here.'))+'</div></section></div>';
}

function catalogue() {
  return heading('Catalogue','Search titles and manage their physical copies.',button('Inventory CSV','export:inventory','secondary','download')+button('Add book','add','primary','plus'))+
    '<form id="catalogue-filter" class="panel filters"><label>Search<input name="q" type="search" maxlength="240" placeholder="Title, author or B0001"></label>'+
    '<label>Shelf<select name="shelf"><option value="">All shelves</option></select></label><label>Availability<select name="status"><option value="">Any status</option><option value="available">Available</option><option value="borrowed">Borrowed</option></select></label>'+
    '<label>Collection<select name="archived"><option value="0">Active titles</option><option value="1">Archived titles</option></select></label><button class="secondary">Search</button></form><p id="catalogue-count" class="muted" aria-live="polite"></p><div id="catalogue-list" class="catalogue"></div>';
}
function catalogueResults(data) {
  const select = $('#catalogue-filter select[name=shelf]');
  const value = select.value;
  const options = '<option value="">All shelves</option>'+data.shelves.map(shelf => '<option value="'+html(shelf)+'">'+html(shelf)+'</option>').join('');
  if (select.dataset.options !== options) {
    select.innerHTML = options;
    select.dataset.options = options;
    if (data.shelves.includes(value)) select.value = value;
  }
  $('#catalogue-count').textContent = data.books.length ? number(data.books.length)+' '+(data.books.length===1?'title':'titles') : '';
  $('#catalogue-list').innerHTML = data.books.map(book => '<button class="record" data-action="book:'+book.id+'"><span class="row"><span class="record-icon">'+icon('book')+'</span><div><strong>'+html(book.title)+'</strong><small>'+html(book.author)+'</small></div>'+badge(book.available+' / '+book.copies+' available',book.available?'':'neutral')+'</span></button>').join('') || empty('No titles match your filters.');
}

function historyView() {
  return heading('Loan history','Review checkout dates, returns and overdue loans.',button('Loans CSV','export:loans','secondary','download'))+
    '<form id="history-filter" class="panel filters"><label>Borrower<input name="q" type="search" maxlength="160" placeholder="Search borrower"></label><label>Checked out from<input name="from" type="date"></label><label>Checked out through<input name="to" type="date"></label><label class="check"><input name="overdue" type="checkbox" value="1"> Overdue only</label><button class="secondary">Apply filters</button></form><div class="panel" id="history-list"></div>';
}
function historyResults(data) {
  const rows = data.loans.map(loan => '<article class="row"><div><h3>'+html(loan.title)+' · '+html(loan.internal_code)+'</h3><small>'+html(loan.borrower_name)+'</small><small>Checked out '+niceDate(loan.checkout_date)+' by '+html(loan.checked_out_by)+' · Due '+niceDate(loan.due_date)+(loan.return_date?' · Returned '+niceDate(loan.return_date)+' to '+html(loan.returned_to):'')+'</small></div>'+loanBadge(loan)+'</article>').join('');
  $('#history-list').innerHTML = (rows || empty('No loans match these filters.'))+
    (historyPage > 1 || data.more ? '<div class="actions">'+(historyPage>1?button('Previous','history:prev'):'')+'<span class="muted">Page '+historyPage+'</span>'+(data.more?button('Next','history:next'):'')+'</div>' : '');
}
function staffView(data) {
  return heading('Staff','Manage individual library staff accounts.',apiHosted ? button('Add account','staff-add','primary','plus') : link('Manage accounts on sign-in host',html(apiOrigin+'/'),'primary'))+
    '<div class="panel rows">'+data.map(person => '<div class="row"><div><h3>'+html(person.username)+'</h3><small>'+
      (person.role==='admin'?'Administrator':'Librarian')+' · '+(person.active?'Active':'Disabled')+(person.id===staff.id?' · Your account':'')+
      '</small></div>'+(person.id===staff.id || !apiHosted?'':button('Manage','staff-manage:'+person.id))+'</div>').join('')+'</div>';
}
function captureLabel(label,id) {
  return '<label>'+label+'<input id="'+id+'" type="file" accept="image/*" capture="environment"></label>';
}
function circulation(isReturn) {
  const label = isReturn ? 'Return' : 'Checkout';
  return heading(label,isReturn?'Find the current loan and record the return.':'Find an available copy and record its next loan.')+
    '<div class="panel"><form id="copy-search" class="filters"><label>'+(isReturn?'Copy code':'Title, author or copy code')+
    '<input name="q" required placeholder="'+(isReturn?'B0001':'Search the collection')+'" maxlength="'+(isReturn?'24':'240')+'" autocapitalize="'+(isReturn?'characters':'none')+'"></label>'+
    captureLabel('Photograph a barcode','barcode')+'<button class="primary">Find '+(isReturn?'loan':'copy')+'</button>'+formStatus+'</form><div id="circulation-results"></div></div>';
}

async function navigate() {
  if (!staff) return;
  let target = location.hash.slice(1) || 'dashboard';
  if (target === 'main') return;
  if (!pages.some(([key]) => key === target) || target === 'staff' && staff.role !== 'admin') target = 'dashboard';
  page = target;
  generation++;
  renderSignature = '';
  circulationSnapshot = null;
  historyPage = 1;
  for (const item of $('#nav').children) {
    if (item.dataset.page === page) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  if (dialog.open) dialog.close();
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
    view.innerHTML = '<p class="muted">Loading shared library…</p>';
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
      showToast(error.message);
      if (activePage === 'dashboard' || activePage === 'staff') view.innerHTML = empty(error.message)+button('Retry','refresh');
    }
  }
}

const conditions = ['Excellent','Good','Fair','Poor'];
const copyInputs = (copy={}) => '<div class="split"><label>Shelf location<input name="shelf_location" required maxlength="80" placeholder="e.g. A-03" value="'+html(copy.shelf_location)+'"></label>'+
  '<label>Condition<select name="condition">'+conditions.map(condition => '<option'+(condition===(copy.condition||'Good')?' selected':'')+'>'+condition+'</option>').join('')+'</select></label></div>';
const fieldInput = (label,key,value,max,required=false) => '<label>'+label+'<input name="'+key+'" maxlength="'+max+'" value="'+html(value)+'" '+(required?'required':'')+'></label>';
function bookEditor(book) {
  const edit = Boolean(book);
  let cover = undefined;
  showDialog(edit?'Edit title':'Add a book','<form id="book-form" class="stack">'+
    '<div class="panel stack"><div class="split">'+captureLabel('Photograph cover','cover-camera')+'<label>Choose cover image<input id="cover-file" type="file" accept="image/*"></label></div>'+
    '<div class="split"><label>OCR language<select id="ocr-language"><option value="eng">English</option><option value="ell">Greek</option><option value="eng+ell">English and Greek</option></select></label>'+
    button('Read cover text','ocr')+'</div><p id="ocr-progress" class="muted" role="status"></p><label id="ocr-label" hidden>Detected text<textarea id="ocr-text" readonly></textarea></label>'+
    '<img id="cover-preview" class="detail-cover" alt="Cover preview" hidden>'+
    button('Remove cover','remove-cover','text-button')+'</div>'+
    fieldInput('Title','title',book?.title,240,true)+fieldInput('Author','author',book?.author,240,true)+fieldInput('Publisher','publisher',book?.publisher,240)+
    '<label>Description<textarea name="description" maxlength="4000">'+html(book?.description)+'</textarea></label>'+
    (edit?'':copyInputs())+formStatus+'<div id="duplicates" class="stack" hidden></div><div class="actions"><button class="primary">'+(edit?'Save changes':'Save book and copy')+'</button></div></form>');
  const form = $('#book-form');
  const image = $('#cover-preview',form);
  const status = $('#ocr-progress',form);
  const readButton = $('[data-action=ocr]',form);
  const fileInputs = [...form.querySelectorAll('input[type=file]')];
  let file;
  let photoGeneration = 0;
  function updateCover(value) {
    image.hidden = !value;
    if (value) image.src = value;
    else image.removeAttribute('src');
  }
  updateCover(book?.cover_image);
  readButton.disabled = true;
  for (const input of fileInputs) input.onchange = async () => {
    const selected = input.files[0];
    if (!selected) return;
    const context = ++photoGeneration;
    file = selected;
    readButton.disabled = false;
    status.textContent = 'Preparing cover preview…';
    const save = $('button[type=submit],button:not([type])',form);
    save.disabled = true;
    try {
      const image = await coverImage(selected);
      if (context !== photoGeneration) return;
      cover = image;
      updateCover(cover);
      status.textContent = 'Cover ready. Read the text or enter the details manually.';
    } catch (error) {
      if (context === photoGeneration) status.textContent = error.message;
    } finally {
      if (context === photoGeneration) save.disabled = false;
    }
  };
  $('[data-action=remove-cover]',form).onclick = () => {
    photoGeneration++;
    file = undefined;
    cover = null;
    fileInputs.forEach(input => {input.value = '';});
    readButton.disabled = true;
    $('button:not([type])',form).disabled = false;
    $('#ocr-label',form).hidden = true;
    updateCover(null);
    status.textContent = 'Cover removed.';
  };
  readButton.onclick = async () => {
    if (!file || busy) return;
    const context = photoGeneration;
    readButton.disabled = true;
    status.textContent = 'Loading OCR…';
    try {
      const text = await recognize(file,$('#ocr-language',form).value,message => {
        if (photoGeneration === context) status.textContent = message;
      });
      if (photoGeneration !== context || !form.isConnected) return;
      if (text) {
        $('#ocr-label',form).hidden = false;
        $('#ocr-text',form).value = text;
        const candidate = text.split('\n').map(line => line.trim()).filter(line => line.length >= 3).sort((a,b) => b.length-a.length)[0];
        if (!form.elements.title.value && candidate) form.elements.title.value = candidate.slice(0,240);
      }
      status.textContent = text ? 'Review the suggestion and complete the details before saving.' : 'No clear text was detected. Enter the details manually.';
    } catch (error) {
      if (photoGeneration === context) status.textContent = error.message || 'OCR failed. Enter the details manually.';
    } finally {
      if (photoGeneration === context) readButton.disabled = false;
    }
  };

  async function save(fields,override={}) {
    const result = await api(edit?'/books/'+book.id:'/books',{
      method:edit?'PUT':'POST',data:{...fields,...override,cover_image:cover ?? null,keep_cover:cover===undefined,version:book?.version}
    });
    if (result.duplicates) {
      const box = $('#duplicates',form);
      box.hidden = false;
      box.innerHTML = '<p class="notice">Similar titles already exist. Choose where to add this physical copy.</p>'+
        result.duplicates.map(match => '<div class="row"><div><strong>'+html(match.title)+'</strong><small>'+html(match.author)+(match.archived_at?' · Archived':'')+'</small></div>'+
          (match.archived_at?'':button('Use this title','use:'+match.id))+'</div>').join('')+
        button('Save as separate title','distinct');
      const snapshot = JSON.stringify(fields);
      for (const choice of box.querySelectorAll('button')) choice.onclick = async () => {
        if (busy) return;
        if (JSON.stringify(Object.fromEntries(new FormData(form))) !== snapshot) {
          box.hidden = true;
          return report(new Error('Details changed. Save again to check for duplicates.'),form);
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
    changed(edit?'Title updated.':'Copy '+result.internal_code+' catalogued.');
  }
  bindForm('#book-form',save);
}

async function bookDetails(bookId) {
  const context = generation;
  const book = await api('/books/'+bookId);
  if (context !== generation) return;
  const records = book.copies.map(copy => '<div class="record"><div class="row"><div><h3>'+html(copy.internal_code)+'</h3><small>Shelf '+html(copy.shelf_location)+' · '+html(copy.condition)+'</small></div>'+
    badge(copy.status==='available'?'Available':'Borrowed',copy.status==='borrowed'?'warn':'')+'</div>'+
    (book.archived_at?'':'<div class="actions">'+button('Edit copy','copy-edit:'+copy.internal_code)+
      button(copy.status==='available'?'Check out':'Return','circulate:'+copy.internal_code+':'+copy.status)+'</div>')+'</div>').join('');
  showDialog(book.title,'<div class="stack"><p>'+html(book.author)+(book.publisher?' · '+html(book.publisher):'')+'</p>'+
    (book.cover_image?'<img class="detail-cover" src="'+html(book.cover_image)+'" alt="Cover of '+html(book.title)+'">':'')+
    (book.description?'<p>'+html(book.description)+'</p>':'')+
    '<p class="muted">Catalogued by '+html(book.catalogued_by)+' on '+niceDate(book.created_at)+'</p>'+
    '<div class="actions">'+(book.archived_at?button('Restore title','restore:'+book.id):button('Add physical copy','copy-add:'+book.id,'primary','plus')+
      button('Edit title','book-edit:'+book.id)+button('Archive title','archive:'+book.id,'danger'))+'</div>'+
    '<h3>Physical copies</h3>'+records+'</div>');
  const edit = $('[data-action^="book-edit"]',dialog);
  if (edit) edit.onclick = () => bookEditor(book);
}
function copyEditor(bookId,copy) {
  showDialog(copy?'Edit copy '+copy.internal_code:'Add a physical copy',
    '<form id="copy-form" class="stack">'+copyInputs(copy)+formStatus+'<button class="primary">Save copy</button></form>');
  bindForm('#copy-form',async data => {
    const result = copy ? await api('/copies/'+copy.internal_code,{method:'PUT',data}) :
      await api('/books',{method:'POST',data:{...data,existing_id:bookId}});
    changed(copy?'Copy updated.':'Copy '+result.internal_code+' catalogued.');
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
  status.textContent = 'Reading barcode…';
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
  if (isReturn && !/^B\d{4,}$/.test(code)) throw new Error('Enter a copy code such as B0001.');
  circulationQuery = value;
  circulationSnapshot = null;
  if (/^B\d{4,}$/.test(code)) {
    const copy = await api('/copies/'+code);
    if (stillHere()) showCirculationCopy(copy,isReturn);
    return;
  }
  const {books} = await api('/books?q='+encodeURIComponent(value.trim())+'&status=available');
  if (!stillHere()) return;
  $('#circulation-results').innerHTML = books.map(book => '<div class="row"><div><h3>'+html(book.title)+'</h3><small>'+html(book.author)+' · '+book.available+' available</small></div>'+button('Choose copy','choose:'+book.id)+'</div>').join('') || empty('No available copies match that search.');
}
function showCirculationCopy(copy,isReturn) {
  circulationSnapshot = copy;
  const target = $('#circulation-results');
  const eligible = isReturn ? copy.loan_id : copy.status === 'available' && !copy.archived_at;
  const summary = '<div class="row"><span class="record-icon">'+icon('book')+'</span><div><h3>'+html(copy.title)+'</h3><small>'+html(copy.author)+' · '+html(copy.internal_code)+' · Shelf '+html(copy.shelf_location)+'</small></div>'+
    badge(copy.archived_at?'Archived':copy.status==='available'?'Available':'Borrowed',copy.status==='borrowed'?'warn':'')+'</div>';
  if (!eligible) {
    target.innerHTML = summary+empty(isReturn?'There is no open loan for this copy.':'This copy is unavailable for checkout.');
    return;
  }
  if (isReturn) {
    target.innerHTML = summary+'<form id="circulation-form" class="stack"><p>Borrowed by <strong>'+html(copy.borrower_name)+'</strong> on '+niceDate(copy.checkout_date)+'. Due '+niceDate(copy.due_date)+'. '+(copy.due_date<copy.today?badge('Overdue','warn'):'')+'</p>'+
      '<p>The return will be recorded with the current time.</p>'+formStatus+'<button class="primary">Confirm return</button></form>';
    bindForm('#circulation-form',async () => {
      const context = generation;
      await api('/return',{method:'POST',data:{loan_id:copy.loan_id}});
      showToast(copy.internal_code+' returned.');
      if (context === generation) await findCopy(copy.internal_code);
    });
  } else {
    const suggested = new Date(copy.today+'T12:00:00Z');
    suggested.setUTCDate(suggested.getUTCDate()+14);
    target.innerHTML = summary+'<form id="circulation-form" class="stack"><div class="split">'+fieldInput('Borrower name','borrower_name','',160,true)+
      '<label>Due date<input name="due_date" type="date" required min="'+html(copy.today)+'" value="'+suggested.toISOString().slice(0,10)+'"></label></div>'+
      formStatus+'<button class="primary">Confirm checkout</button></form>';
    bindForm('#circulation-form',async data => {
      const context = generation;
      await api('/checkout',{method:'POST',data:{...data,copy_id:copy.id}});
      showToast(copy.internal_code+' checked out.');
      if (context === generation) await findCopy(copy.internal_code);
    });
  }
}
async function chooseCopy(bookId) {
  const context = generation;
  const {copies} = await api('/books/'+bookId);
  if (context !== generation) return;
  $('#circulation-results').innerHTML = '<div class="actions">'+button('Back to search results','search-back','text-button')+'</div>'+
    (copies.filter(copy => copy.status==='available').map(copy => '<div class="row"><div><h3>'+html(copy.internal_code)+'</h3><small>Shelf '+html(copy.shelf_location)+' · '+html(copy.condition)+'</small></div>'+
      button('Select','select-copy:'+copy.internal_code)+'</div>').join('') || empty('All copies are currently unavailable.'));
}
function confirmAction(title, message, label, handler) {
  showDialog(title,'<form id="confirm-form" class="stack"><p>'+html(message)+'</p>'+formStatus+'<div class="actions"><button class="primary">'+html(label)+'</button>'+button('Cancel','close')+'</div></form>');
  bindForm('#confirm-form',handler);
}
function changed(message) {
  dialog.close();
  showToast(message);
  refresh();
}
function oneTimePassword(password) {
  showDialog('Account password','<div class="stack"><p>Copy this generated password and share it privately with the librarian. It is displayed here once.</p><label>Password<input readonly value="'+html(password)+'"></label>'+
    button('Done','close','primary')+'</div>');
  refresh();
}
function addStaff() {
  showDialog('Add staff account','<form id="staff-form" class="stack">'+fieldInput('Username','username','',40,true)+
    '<label>Role<select name="role"><option value="librarian">Librarian</option><option value="admin">Administrator</option></select></label>'+
    formStatus+'<button class="primary">Create account</button></form>');
  bindForm('#staff-form',async data => oneTimePassword((await api('/staff',{method:'POST',data})).password));
}
async function manageStaff(staffId) {
  const context = generation;
  const person = (await api('/staff')).find(record => String(record.id)===staffId);
  if (!person || generation !== context) return;
  showDialog('Manage '+person.username,'<div class="stack"><p>'+(person.active?'This account can sign in.':'This account is disabled.')+'</p><div class="actions">'+
    button('Reset password','staff-change:'+staffId+':reset')+
    button(person.active?'Disable account':'Enable account','staff-change:'+staffId+':'+(person.active?'disable':'enable'),person.active?'danger':'primary')+'</div></div>');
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
    if (action === 'close') dialog.close();
    if (action === 'add') bookEditor();
    if (action === 'book') await bookDetails(value);
    if (action === 'copy-add') copyEditor(value);
    if (action === 'copy-edit') copyEditor(null,await api('/copies/'+value));
    if (action === 'archive' || action === 'restore') {
      const archiving = action === 'archive';
      confirmAction(archiving?'Archive title':'Restore title',archiving?'The title will move to the archived catalogue. Its copies and loan history will be retained.':'The title and its copies will reappear in the active catalogue.',archiving?'Archive title':'Restore title',
        async () => {
          await api('/books/'+value+'/'+action,{method:'POST',data:{}});
          changed(archiving?'Title archived.':'Title restored.');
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
      const labels = {reset:'Reset password',disable:'Disable account',enable:'Enable account'};
      confirmAction(labels[extra],extra==='enable'?'This librarian will be able to sign in again.':'This will revoke the librarian’s existing sessions.',labels[extra],async () => {
        const result = await api('/staff/'+value,{method:'PUT',data:{action:extra}});
        if (result.password) oneTimePassword(result.password);
        else changed(extra==='enable'?'Account enabled.':'Account disabled.');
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
  let message = 'Signed out.';
  try { await api('/logout',{method:'POST',data:{}}); }
  catch { message = 'Signed out on this device. The server could not confirm session revocation.'; }
  signOutLocal(message);
};
document.addEventListener('click',action);
dialog.addEventListener('close',() => { if (!dialog.open) $('#dialog-body').replaceChildren(); });
window.addEventListener('hashchange',navigate);
window.addEventListener('offline',() => connection('Offline. The displayed inventory may be out of date. Changes require a connection.'));
window.addEventListener('online',() => { connection('Reconnecting…'); syncVisible(); });
document.addEventListener('visibilitychange',() => {
  if (!document.hidden) syncVisible();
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
        showToast(copy.internal_code+' was updated by another librarian.');
      }
    } else await refresh();
  } catch {
    // The connection indicator reports background failures.
  } finally {
    syncRunning = false;
  }
}
setInterval(() => { if (!document.hidden) syncVisible(); },20000);
if (!navigator.onLine) connection('Offline. Reconnect to reach the shared library.');
if (apiOrigin && !apiHosted) {
  const install = document.createElement('a');
  install.href = apiOrigin+'/';
  install.textContent = 'Open the iPhone install version';
  install.className = 'text-button';
  $('.welcome-copy').append(install);
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
init();
