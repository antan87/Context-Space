const params = new URLSearchParams(location.search);
const detail = params.get('error');
if (detail) {
  document.body.classList.add('failed');
  document.querySelector('#status').setAttribute('role', 'alert');
  document.querySelector('#status').textContent = 'The local server could not start.';
  document.querySelector('#guidance').textContent = params.has('development')
    ? 'Rebuild with npm run build, then relaunch ContextSpace.'
    : 'Relaunch ContextSpace to try again.';
  document.querySelector('#detail').textContent = detail;
  document.querySelector('#log').textContent = params.get('log');
  document.querySelector('#recovery').hidden = false;
}
