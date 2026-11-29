import {translate} from './locale.js?v=10';

const form = document.querySelector('form');
const status = document.querySelector('#password-status');
const t = message => translate(document.documentElement.lang,message);
const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket');
if (location.hash) history.replaceState(null,'',location.pathname+location.search);

if (!/^[A-Za-z0-9_-]{43}$/.test(ticket ?? '')) {
  status.textContent = t('Open Password settings again from Folio.');
} else {
  form.hidden = false;
  form.onsubmit = async event => {
    event.preventDefault();
    const {current_password,new_password,confirm_password} = Object.fromEntries(new FormData(form));
    if (new_password !== confirm_password) {
      status.textContent = t('The new passwords do not match.');
      return;
    }
    const controls = [...form.elements];
    controls.forEach(control => { control.disabled = true; });
    status.textContent = '';
    try {
      const response = await fetch(location.pathname,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ticket,current_password,new_password})
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        status.textContent = t(body.error || 'Could not change your password. Try again.');
        return;
      }
      form.reset();
      form.hidden = true;
      status.textContent = t('Password changed.');
    } catch {
      status.textContent = t('Could not confirm the password change. If retrying fails, try signing in with your new password.');
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
}
