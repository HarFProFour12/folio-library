import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

const database = process.env.TEST_DATABASE_URL;
test('five accounts share a PostgreSQL catalogue and can only loan one copy once', {skip: !database}, async t => {
  const port = process.env.TEST_PORT || '53147';
  const base = 'http://127.0.0.1:'+port;
  const env = {...process.env,DATABASE_URL:database,PORT:port,APP_URL:base+'/',BIND_HOST:'127.0.0.1'};
  const suffix = randomBytes(5).toString('hex');
  const admin = 'testadmin-'+suffix;
  execFileSync(process.execPath,['backend/setup.js','migrate'],{env});
  const setup = execFileSync(process.execPath,['backend/setup.js','admin',admin],{env,encoding:'utf8'});
  const server = spawn(process.execPath,['backend/server.js'],{env,stdio:'inherit'});
  const exited = once(server,'exit');
  t.after(async () => { server.kill(); await exited; });
  for (let tries=0; ; tries++) {
    if (await fetch(base+'/health').then(r => r.ok).catch(() => false)) break;
    assert.ok(tries<50,'API failed to start');
    await delay(100);
  }
  const call = (path, auth, method='GET', data, headers={}) => fetch(base+'/api'+path,{
    method,headers:{...headers,...(auth?{Authorization:'Bearer '+auth}:{}),...(data?{'Content-Type':'application/json'}:{})},
    body:data?JSON.stringify(data):undefined
  });
  const ok = async (...args) => {
    const res = await call(...args);
    const body = await res.json();
    assert.equal(res.status,200,JSON.stringify(body));
    return body;
  };
  async function signIn(username,password,remember=false) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('hex');
    const response = await fetch(base+'/signin',{
      method:'POST',redirect:'manual',body:new URLSearchParams({username,password,challenge,...(remember?{remember_device:'1'}:{})})
    });
    assert.equal(response.status,303);
    const code = new URLSearchParams(new URL(response.headers.get('location')).hash.slice(1)).get('code');
    const invalid = await call('/session',null,'POST',{code,verifier:randomBytes(32).toString('base64url')});
    assert.equal(invalid.status,401);
    const {token,remember:remembered} = await ok('/session',null,'POST',{code,verifier});
    assert.equal(remembered,remember);
    assert.equal((await call('/session',null,'POST',{code,verifier})).status,401);
    assert.equal((await ok('/me',token)).username,username);
    return token;
  }

  const greekSignIn = await fetch(base+'/signin?lang=el&challenge='+'a'.repeat(64));
  assert.equal(greekSignIn.status,200);
  assert.match(await greekSignIn.text(),/<html lang="el">[\s\S]*Σύνδεση προσωπικού/);
  assert.equal((await fetch(base+'/locale.js')).status,200);

  assert.equal((await call('/dashboard')).status,401);
  assert.equal((await call('/dashboard',null,'GET',null,{Origin:'https://untrusted.example'})).status,403);
  const adminSession = await signIn(admin,setup.trim().split(' ').at(-1),true);
  const sessions = [adminSession];
  const credentials = [];
  for (let slot=1; slot<=4; slot++) {
    const username = 'staff'+slot+'-'+suffix;
    const {password} = await ok('/staff',adminSession,'POST',{username,role:'librarian'});
    sessions.push(await signIn(username,password));
    credentials[slot] = {username,password};
  }
  assert.equal((await call('/staff',sessions[1])).status,403);
  assert.equal((await call('/staff',sessions[1],'POST',{username:'unauthorized',role:'admin'})).status,403);

  const record = {title:'=Folio '+suffix,author:'Library Test',shelf_location:'QA-1',condition:'Good'};
  const book = await ok('/books',sessions[1],'POST',record);
  assert.match(book.internal_code,/^B\d{4,}$/);
  const save_key = randomUUID();
  const saveCopy = () => ok('/books',sessions[2],'POST',{
    title:record.title.toUpperCase(),author:'Different author',condition:'Good',save_key
  });
  const [secondCopy,retry] = await Promise.all([saveCopy(),saveCopy()]);
  assert.deepEqual(retry,secondCopy);
  assert.equal(secondCopy.id,book.id);
  assert.notEqual(book.internal_code,secondCopy.internal_code);
  const details = await ok('/books/'+book.id,sessions[3]);
  assert.equal(details.copies.length,2);
  assert.equal(details.copies.find(copy => copy.internal_code===secondCopy.internal_code).shelf_location,null);
  await ok('/copies/'+book.internal_code,sessions[2],'PUT',{condition:'Fair'});
  const edited = await ok('/copies/'+book.internal_code,sessions[2]);
  assert.equal(edited.shelf_location,'QA-1');
  assert.equal(edited.condition,'Fair');
  const withoutShelf = await ok('/books',sessions[3],'POST',{title:'Unshelved '+suffix,author:'Library Test',condition:'Good',save_key});
  assert.equal((await ok('/copies/'+withoutShelf.internal_code,sessions[3])).shelf_location,null);
  const title = 'Concurrent title '+suffix;
  const concurrent = await Promise.all([title,title.toUpperCase()].map((name,index) =>
    ok('/books',sessions[index],'POST',{title:name,author:'Author '+index,condition:'Good'})
  ));
  assert.equal(concurrent[0].id,concurrent[1].id);
  assert.notEqual(concurrent[0].internal_code,concurrent[1].internal_code);
  const distinct = await ok('/books',sessions[2],'POST',{title,author:'Separate title',condition:'Good',confirm_distinct:true});
  const ambiguous = await ok('/books',sessions[2],'POST',{title,author:'Another author',condition:'Good'});
  assert.deepEqual(ambiguous.duplicates.map(match => match.id),[concurrent[0].id,distinct.id]);
  assert.equal((await ok('/books?q='+book.internal_code+'&shelf=QA-1&status=available',sessions[4])).books[0].id,book.id);
  await ok('/books/'+book.id,sessions[1],'PUT',{...record,version:details.version,keep_cover:true});
  assert.equal((await call('/books/'+book.id,sessions[2],'PUT',{...record,version:details.version})).status,409);
  const [copy] = details.copies;
  const data = {copy_id:copy.id,borrower_name:'Concurrent reader '+suffix,due_date:'2099-05-01'};
  assert.equal((await call('/checkout',adminSession,'POST',{...data,due_date:'2099-02-30'})).status,400);
  const results = await Promise.all(sessions.map(session => call('/checkout',session,'POST',data)));
  assert.deepEqual(results.map(result => result.status).sort(),[200,409,409,409,409]);
  const winner = results.findIndex(result => result.status===200);
  const {id:loan} = await results[winner].json();
  assert.equal((await call('/books/'+book.id+'/archive',adminSession,'POST',{})).status,409);
  assert.equal((await call('/books/'+book.id,adminSession,'DELETE')).status,409);
  assert.equal((await call('/books/'+book.id,sessions[4],'DELETE')).status,403);
  const current = await ok('/copies/'+copy.internal_code,sessions[(winner+1)%5]);
  assert.equal(current.borrower_name,data.borrower_name);
  assert.equal(current.status,'borrowed');
  const loans = await ok('/loans?q='+encodeURIComponent(data.borrower_name)+'&from=2020-01-01&to=2099-01-01',sessions[4]);
  assert.equal(loans.loans[0].id,loan);
  assert.equal(loans.loans[0].checked_out_by,(await ok('/me',sessions[winner])).username);

  const returns = await Promise.all(sessions.map(session => call('/return',session,'POST',{loan_id:loan})));
  assert.deepEqual(returns.map(result => result.status).sort(),[200,409,409,409,409]);
  assert.equal((await ok('/copies/'+copy.internal_code,adminSession)).status,'available');
  assert.equal((await ok('/dashboard',adminSession)).stats.total >= 2,true);
  await ok('/books/'+book.id+'/archive',adminSession,'POST',{});
  assert.equal((await call('/checkout',adminSession,'POST',data)).status,409);
  await ok('/books/'+book.id+'/restore',adminSession,'POST',{});
  const csv = await (await call('/export/inventory',sessions[2])).text();
  assert.ok(csv.includes('"\'=Folio '+suffix+'"'));
  assert.ok((await (await call('/export/loans',adminSession)).text()).includes(data.borrower_name));
  await ok('/books/'+book.id+'/archive',adminSession,'POST',{});
  await ok('/books/'+book.id,adminSession,'DELETE');
  assert.equal((await call('/books/'+book.id,adminSession)).status,404);
  assert.equal((await call('/copies/'+book.internal_code,adminSession)).status,404);
  assert.equal((await ok('/loans?q='+encodeURIComponent(data.borrower_name),adminSession)).loans.length,0);
  assert.equal((await call('/books',sessions[2],'POST',{...record,save_key})).status,410);
  const person = (await ok('/me',sessions[1])).id;
  await ok('/staff/'+person,adminSession,'PUT',{action:'disable'});
  assert.equal((await call('/me',sessions[1])).status,401);
  await ok('/logout',sessions[2],'POST',{});
  assert.equal((await call('/me',sessions[2])).status,401);
  const account = credentials[3];
  const session = sessions[3];
  const otherDevice = await signIn(account.username,account.password,true);
  const username = 'renamed-'+suffix;
  const avatar = 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,255,217]).toString('base64');
  assert.equal((await call('/me',session,'PUT',{username:admin})).status,409);
  assert.equal((await call('/me',session,'PUT',{username,profile_image:'https://example.com/photo.jpg'})).status,400);
  const updated = await ok('/me',session,'PUT',{username,profile_image:avatar,role:'admin',id:1});
  assert.equal(updated.role,'librarian');
  assert.equal(updated.username,username);
  assert.equal(updated.profile_image,avatar);
  assert.equal((await ok('/me',otherDevice)).profile_image,avatar);
  assert.equal((await ok('/me',session,'PUT',{username})).profile_image,avatar);
  assert.equal((await ok('/me',session,'PUT',{username,profile_image:null})).profile_image,null);

  const changePage = await fetch(base+'/password-settings?lang=el');
  assert.match(await changePage.text(),/Τρέχων κωδικός πρόσβασης/);
  assert.match(changePage.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const {ticket} = await ok('/me/password-link',session,'POST',{});
  const newPassword = randomBytes(7).toString('base64url').slice(0,9);
  assert.equal((await fetch(base+'/password-settings',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({ticket,current_password:account.password,new_password:newPassword.slice(0,8)})
  })).status,400);
  const change = (current_password, headers={}) => fetch(base+'/password-settings',{
    method:'POST',headers:{'Content-Type':'application/json',...headers},
    body:JSON.stringify({ticket,current_password,new_password:newPassword})
  });
  assert.equal((await change(account.password,{Origin:'https://untrusted.example'})).status,403);
  assert.equal((await change('incorrect password')).status,400);
  assert.equal((await change(account.password)).status,200);
  assert.equal((await change(account.password)).status,400);
  assert.equal((await ok('/me',session)).username,username);
  assert.equal((await call('/me',otherDevice)).status,401);
  await signIn(username,newPassword);

});
