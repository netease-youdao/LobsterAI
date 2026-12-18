/* global window, document, requestAnimationFrame */

// The main process supplies localized labels and closes the window at the deadline.
const params = new URLSearchParams(window.location.search);
document.documentElement.lang = params.get('language');
document.querySelector('#title').textContent = params.get('title');
document.title = params.get('title') + ' · LobsterAI';
document.querySelector('.message').textContent = params.get('hint');

const action = document.querySelector('#action');
action.textContent = params.get('closeLabel');
action.addEventListener('click', () => window.location.replace('about:blank'));

const duration = Number(params.get('durationMs'));
const deadline = performance.now() + duration;
const countdown = params.get('countdown');
const statusLabel = document.querySelector('#status');
const ring = document.querySelector('.ring');

function tick() {
  const remaining = Math.max(0, deadline - performance.now());
  const seconds = Math.ceil(remaining / 1000);
  const label = countdown.replace('{seconds}', String(seconds));
  if (statusLabel.textContent !== label) statusLabel.textContent = label;
  ring.style.setProperty('--remaining', remaining / duration + 'turn');
  if (remaining > 0) requestAnimationFrame(tick);
}

tick();
