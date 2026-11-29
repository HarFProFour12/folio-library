for (const toggle of document.querySelectorAll('.password-field button[data-show]')) {
  const password = document.getElementById(toggle.getAttribute('aria-controls'));
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const revealing = password.type === 'password';
    password.type = revealing ? 'text' : 'password';
    const label = revealing ? toggle.dataset.hide : toggle.dataset.show;
    toggle.setAttribute('aria-label',label);
    toggle.title = label;
    toggle.querySelector('.password-eye-slash').toggleAttribute('hidden',!revealing);
  });
}
