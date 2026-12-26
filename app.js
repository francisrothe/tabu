'use strict';

const TEAMS = ['Gartenkriecher', 'Landschaftsmaler'];
const RESULTS = {
  ok: { label: 'Pluspunkt', points: 1 },
  no: { label: 'Minuspunkt', points: -1 },
};
// Raupe und Farbeimer
const MASCOTS = [
  `<g stroke="#c98a00" stroke-width="4" stroke-linecap="round" fill="none"><path d="M57 28 50 12M75 27l6-16"/></g>
   <circle cx="50" cy="11" r="5" fill="#c98a00"/><circle cx="82" cy="10" r="5" fill="#c98a00"/>
   <circle cx="16" cy="76" r="13" fill="#ffd84d"/><circle cx="33" cy="70" r="16" fill="#ffc800"/>
   <circle cx="50" cy="72" r="18" fill="#ffd84d"/><circle cx="66" cy="49" r="27" fill="#ffc800"/>
   <circle cx="57" cy="45" r="8" fill="#fff"/><circle cx="77" cy="45" r="8" fill="#fff"/>
   <circle cx="59" cy="46" r="4" fill="#3c3c3c"/><circle cx="79" cy="46" r="4" fill="#3c3c3c"/>
   <path d="M59 60q8 9 16 0" stroke="#3c3c3c" stroke-width="4" stroke-linecap="round" fill="none"/>`,
  `<path d="M22 34a28 26 0 0 1 56 0" stroke="#8f9aa3" stroke-width="5" fill="none"/>
   <path d="M16 34h68l-7 52q-1 7-8 7H31q-7 0-8-7z" fill="#5cc8fa"/>
   <rect x="11" y="28" width="78" height="14" rx="7" fill="#1cb0f6"/>
   <path d="M24 36h26v13a5 5 0 0 1-10 0v-3a3 3 0 0 0-6 0v14a5 5 0 0 1-10 0z" fill="#1cb0f6"/>
   <circle cx="42" cy="60" r="8" fill="#fff"/><circle cx="62" cy="60" r="8" fill="#fff"/>
   <circle cx="44" cy="61" r="4" fill="#3c3c3c"/><circle cx="64" cy="61" r="4" fill="#3c3c3c"/>
   <path d="M44 75q8 9 16 0" stroke="#3c3c3c" stroke-width="4" stroke-linecap="round" fill="none"/>`,
];
const ICONS = { ok: 'M20 54 42 75 81 28', no: 'M26 26 74 74M74 26 26 74' };
const MIN_PLAYERS = 2;
const STORAGE_KEY = 'tabu-v1';

const app = document.getElementById('app');
let words = [];
let state = {
  phase: 'setup', // setup | ready | play | review | end
  players: [[], []],
  seconds: 60,
  rounds: 1,
  scores: [0, 0],
  starter: 0,
  turn: 0,
  seen: [], // Karten-IDs, auch über mehrere Spiele hinweg
  log: [], // [{id, result}] des laufenden Zugs
  current: null,
  remaining: 0, // ms
};
let paused = false;
let endsAt = 0;
let ticker = null;
let lastAction = 0;
let audio = null;
let wakeLock = null;

/* ---------- Hilfen ---------- */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null));
  return el;
}

// Nur für die festen Grafiken oben, nie für Eingaben.
function svg(content, className = '') {
  const box = document.createElement('template');
  box.innerHTML = `<svg viewBox="0 0 100 100" class="${className}" aria-hidden="true">${content}</svg>`;
  return box.content.firstChild;
}
const mascot = (i) => svg(MASCOTS[i], 'mascot');
const icon = (key) => svg(`<path d="${ICONS[key]}" fill="none" stroke="currentColor" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>`);

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* Spiel läuft auch ohne */ }
}

const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const card = (id) => words.find((w) => w.id === id);
const team = () => (state.starter + state.turn) % 2;
const totalTurns = () => 2 * state.rounds * Math.max(...state.players.map((p) => p.length));
const turnPoints = () => state.log.reduce((sum, e) => sum + RESULTS[e.result].points, 0);

function explainer() {
  const list = state.players[team()];
  return list[Math.floor(state.turn / 2) % list.length];
}

function beep(frequency, duration, type = 'sine') {
  if (!audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0.25, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + duration);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + duration);
}

// Muss durch einen Fingertipp ausgelöst werden, sonst bleibt der Ton stumm.
function unlockDevice() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!audio && Audio) audio = new Audio();
  audio?.resume();
  navigator.wakeLock?.request('screen').then((lock) => {
    if (state.phase === 'play' && !paused) wakeLock = lock;
    else lock.release();
  }).catch(() => {});
}

function releaseScreen() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

/* ---------- Spielablauf ---------- */

function go(phase) {
  state.phase = phase;
  save();
  render();
  window.scrollTo(0, 0);
}

function startGame() {
  state.scores = [0, 0];
  state.turn = 0;
  state.starter = Math.random() < 0.5 ? 0 : 1;
  state.log = [];
  state.current = null;
  go('ready');
}

function draw() {
  let pool = words.filter((w) => !state.seen.includes(w.id));
  if (!pool.length) {
    // Alle Karten gespielt: neu mischen, aber nichts aus diesem Zug wiederholen.
    state.seen = state.log.map((e) => e.id);
    pool = words.filter((w) => !state.seen.includes(w.id));
    if (!pool.length) { state.seen = []; pool = words; }
  }
  state.current = pool[Math.floor(Math.random() * pool.length)].id;
  state.seen.push(state.current);
}

function startTurn() {
  state.log = [];
  state.remaining = state.seconds * 1000;
  draw();
  state.phase = 'play';
  resume();
}

function resume() {
  paused = false;
  endsAt = Date.now() + state.remaining;
  lastAction = Date.now();
  clearInterval(ticker);
  ticker = setInterval(tick, 100);
  unlockDevice();
  go('play');
}

function pause() {
  if (state.phase !== 'play' || paused) return;
  tick();
  if (state.phase !== 'play') return;
  clearInterval(ticker);
  paused = true;
  releaseScreen();
  save();
  render();
}

function tick() {
  const before = Math.ceil(state.remaining / 1000);
  state.remaining = Math.max(0, endsAt - Date.now());
  const now = Math.ceil(state.remaining / 1000);
  if (state.remaining === 0) { endTurn(); return; }
  if (now === before) return;
  save();
  const el = document.querySelector('.time');
  if (el) {
    el.textContent = now;
    el.classList.toggle('low', now <= 10);
  }
  const track = document.querySelector('.track div');
  if (track) track.style.width = timeLeft();
  if (now <= 5) beep(880, 0.08);
}

function answer(result) {
  // Schutz vor Doppeltipps
  if (Date.now() - lastAction < 350) return;
  tick();
  if (state.phase !== 'play') return;
  lastAction = Date.now();
  state.log.push({ id: state.current, result });
  if (result === 'ok') beep(1050, 0.15);
  if (result === 'no') beep(170, 0.35, 'square');
  draw();
  save();
  render();
}

function endTurn() {
  clearInterval(ticker);
  releaseScreen();
  beep(140, 1.1, 'sawtooth');
  navigator.vibrate?.([300, 100, 300]);
  state.current = null; // Die letzte Karte zählt nicht.
  lastAction = Date.now();
  go('review');
}

function confirmTurn() {
  // Wer beim Buzzer gerade noch tippt, soll nicht versehentlich bestätigen.
  if (Date.now() - lastAction < 700) return;
  state.scores[team()] += turnPoints();
  state.log = [];
  state.turn += 1;
  go(state.turn >= totalTurns() ? 'end' : 'ready');
}

function quitGame() {
  pause(); // Die Uhr soll während der Rückfrage nicht weiterlaufen.
  if (!confirm('Spiel beenden und ganz von vorn anfangen? Namen und Punkte werden gelöscht.')) return;
  state.players = [[], []];
  state.scores = [0, 0];
  state.turn = 0;
  state.log = [];
  state.current = null;
  paused = false;
  go('setup');
}

/* ---------- Ansichten ---------- */

const quitButton = () => h('button', { className: 'quiet', onclick: quitGame }, 'Spiel beenden');
const timeLeft = () => `${(state.remaining / (state.seconds * 1000)) * 100}%`;


const scoreboard = () => h('div', { className: 'score' }, TEAMS.map((name, i) =>
  h('div', { 'data-team': i }, h('b', {}, String(state.scores[i]).replace('-', '−')), name)));

function teamPanel(i) {
  const input = h('input', {
    id: `add-${i}`, type: 'text', maxLength: 24, placeholder: 'Name',
    autocomplete: 'off', enterKeyHint: 'done', 'aria-label': `Name für ${TEAMS[i]}`,
  });
  const submit = (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    state.players[i].push(name);
    save();
    // Einen noch nicht hinzugefügten Namen im anderen Team behalten.
    const other = document.getElementById(`add-${1 - i}`).value;
    render();
    document.getElementById(`add-${1 - i}`).value = other;
    document.getElementById(`add-${i}`).focus();
  };
  return h('section', { className: 'panel', 'data-team': i },
    h('div', { className: 'head' }, mascot(i), h('h2', {}, TEAMS[i])),
    state.players[i].length ? h('ul', { className: 'players' }, state.players[i].map((name, n) =>
      h('li', {}, h('span', {}, name), h('button', {
        type: 'button', 'aria-label': `${name} entfernen`,
        onclick: () => { state.players[i].splice(n, 1); save(); render(); },
      }, '✕')))) : null,
    h('form', { className: 'add', onsubmit: submit }, input, h('button', { type: 'submit' }, 'Hinzufügen')));
}

function select(label, key, options) {
  return h('label', {}, label, h('select', {
    onchange: (e) => { state[key] = Number(e.target.value); save(); render(); },
  }, options.map(([value, text]) => h('option', { value, selected: state[key] === value }, text))));
}

const views = {
  setup() {
    const ready = state.players.every((p) => p.length >= MIN_PLAYERS);
    return [
      h('h1', {}, 'Tabu'),
      teamPanel(0),
      teamPanel(1),
      h('div', { className: 'options' },
        select('Zeit pro Zug', 'seconds', [30, 45, 60, 90, 120].map((s) => [s, `${s} Sekunden`])),
        select('Runden', 'rounds', [1, 2, 3, 4, 5].map((r) => [r, r === 1 ? '1 Runde' : `${r} Runden`]))),
      h('p', { className: 'muted' }, ready
        ? `${totalTurns()} Züge insgesamt. ✓ gibt +1, ✕ gibt −1.`
        : `Jedes Team braucht mindestens ${MIN_PLAYERS} Personen.`),
      h('button', { className: 'primary push', disabled: !ready, onclick: startGame }, 'Spiel starten'),
    ];
  },

  ready() {
    return [
      scoreboard(),
      h('div', { className: 'center' },
        mascot(team()),
        h('p', {}, 'Gerät weitergeben an'),
        h('h1', {}, explainer()),
        h('p', {}, `erklärt für die ${TEAMS[team()]}`),
        h('p', { className: 'muted' }, `Zug ${state.turn + 1} von ${totalTurns()}`)),
      h('button', { className: 'primary', onclick: startTurn }, 'Zug starten'),
      quitButton(),
    ];
  },

  play() {
    const seconds = Math.ceil(state.remaining / 1000);
    const top = h('div', { className: 'bar' },
      h('span', { className: `time${seconds <= 10 ? ' low' : ''}`, role: 'timer' }, String(seconds)),
      h('span', {}, `Dieser Zug: ${signed(turnPoints())}`),
      paused ? null : h('button', { onclick: pause }, 'Pause'));
    const track = h('div', { className: 'track' }, h('div', { style: `width:${timeLeft()}` }));
    if (paused) {
      return [top, track,
        h('div', { className: 'center' }, h('h1', {}, 'Pause'), h('p', {}, `${explainer()} ist dran.`)),
        h('button', { className: 'primary', onclick: resume }, 'Weiterspielen'),
        quitButton()];
    }
    const c = card(state.current);
    return [top, track,
      h('article', { className: 'word' }, h('h1', {}, c.begriff), h('ul', {}, c.tabu.map((t) => h('li', {}, t)))),
      h('div', { className: 'actions' },
        ['no', 'ok'].map((key) => h('button', {
          className: key, 'aria-label': RESULTS[key].label, onclick: () => answer(key),
        }, icon(key)))),
      quitButton()];
  },

  review() {
    const count = (key) => state.log.filter((e) => e.result === key).length;
    return [
      h('div', { className: 'center' },
        h('h1', {}, 'Zeit ist um!'),
        h('div', { className: 'summary' },
          h('div', { className: 'ok' }, h('b', {}, String(count('ok'))), 'richtig'),
          h('div', { className: 'no' }, h('b', {}, String(count('no'))), 'falsch')),
        h('p', { className: 'total' }, `${TEAMS[team()]}: ${signed(turnPoints())}`)),
      h('button', { className: 'primary', onclick: confirmTurn }, 'Weiter'),
      quitButton(),
    ];
  },

  end() {
    const [a, b] = state.scores;
    return [
      scoreboard(),
      h('div', { className: 'center' },
        a === b ? h('div', { className: 'duo' }, mascot(0), mascot(1)) : mascot(a > b ? 0 : 1),
        h('h1', {}, a === b ? 'Unentschieden!' : TEAMS[a > b ? 0 : 1]),
        a === b ? null : h('p', {}, 'gewinnen das Spiel!')),
      h('button', { className: 'primary', onclick: startGame }, 'Revanche'),
      h('button', { onclick: () => go('setup') }, 'Teams ändern'),
      quitButton(),
    ];
  },
};

function render() {
  const { phase } = state;
  if (phase === 'ready' || phase === 'play' || phase === 'review') app.dataset.team = team();
  else if (phase === 'end' && state.scores[0] !== state.scores[1]) app.dataset.team = state.scores[0] > state.scores[1] ? 0 : 1;
  else delete app.dataset.team;
  app.replaceChildren(...views[phase]());
}

/* ---------- Start ---------- */

async function loadWords() {
  if (location.protocol !== 'file:') {
    try {
      const response = await fetch('words.json', { cache: 'no-cache' });
      if (response.ok) return await response.json();
    } catch { /* weiter mit words.js */ }
  }
  // words.js darf die Liste TABU_KARTEN oder WORDS nennen.
  if (typeof TABU_KARTEN !== 'undefined') return TABU_KARTEN;
  return window.WORDS || [];
}

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved) state = { ...state, ...saved };
  } catch { /* mit neuem Spiel beginnen */ }
  // Karten, die inzwischen aus words.json entfernt wurden
  state.seen = state.seen.filter(card);
  state.log = state.log.filter((e) => card(e.id) && RESULTS[e.result]);
  if (state.phase === 'play') {
    if (!card(state.current)) draw();
    paused = true;
  }
}

document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

loadWords().then((list) => {
  words = list;
  if (!words.length) {
    app.replaceChildren(h('p', { className: 'error' }, 'Die Karten konnten nicht geladen werden. Liegt words.json neben index.html?'));
    return;
  }
  restore();
  render();
});
