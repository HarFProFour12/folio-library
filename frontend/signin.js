const password = document.querySelector('#staff-password');
const toggle = document.querySelector('#password-visibility');

toggle.hidden = false;
toggle.addEventListener('click', () => {
  const revealing = password.type === 'password';
  password.type = revealing ? 'text' : 'password';
  const label = revealing ? toggle.dataset.hide : toggle.dataset.show;
  toggle.setAttribute('aria-label',label);
  toggle.title = label;
  toggle.querySelector('.password-eye-slash').toggleAttribute('hidden',!revealing);
});
