import { isPersonAccount, personLabel, profileOwner } from "./accounts.js";

const sections = [
  ["Home", [
    ["overview", "Overview"],
  ]],
  ["People", [
    ["users", "Users"],
  ]],
  ["Charts", [
    ["charts", "Layers"],
    ["alerts", "Alerts"],
  ]],
  ["Site", [
    ["markets", "Markets"],
    ["system", "System"],
    ["content", "Pages"],
  ]],
];
const nav = document.querySelector('#nav');
const main = document.querySelector('#main');
const dialog = document.querySelector('#detail');
const menu = document.querySelector('#menu');
const routes = Object.fromEntries(sections.flatMap(([, links]) => links.map(([key, title]) => [key, title])));
const statusColors = {
  Healthy: 'ok', Current: 'ok', Active: 'ok', Saved: 'ok', Signed: 'ok', Published: 'ok', Complete: 'ok',
  Delayed: 'warn', Triggered: 'warn', 'Past due': 'warn',
  Down: 'bad', Failed: 'bad', Empty: 'bad',
};
const chip = status => `<span class="status ${statusColors[status] || ''}">${esc(status)}</span>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const num = value => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const digits = Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 2 : 5;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
};
const ago = unix => {
  const seconds = Math.max(0, Math.round(Date.now() / 1000 - Number(unix || 0)));
  if (!unix) return '—';
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} hr ago`;
  return `${Math.round(seconds / 86400)} d ago`;
};
const tehran = unix => new Date(Number(unix) * 1000).toLocaleString('en-GB', {
  timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short',
});
const freshness = unix => {
  const age = Date.now() / 1000 - Number(unix || 0);
  if (!unix || age > 3600) return 'Down';
  if (age > 180) return 'Delayed';
  return 'Healthy';
};

nav.innerHTML = sections.map(([group, links]) => `<p class="nav-label">${group}</p>${links.map(([key, title]) =>
  `<a href="#${key}">${title}</a>`).join("")}`).join("");
function setMenu(open) {
  document.querySelector('#sidebar').classList.toggle('open', open);
  document.body.classList.toggle('menu-open', open);
  menu.setAttribute('aria-expanded', String(open));
}
menu.addEventListener('click', () => setMenu(menu.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('keydown', event => { if (event.key === 'Escape') setMenu(false); });
function heading(title, sub, control = "") {
  return `<div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div>${control ? `<div class="controls">${control}</div>` : ""}</div>`;
}

function readJson(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
// The chart stores the dev session and its server token under the dev prefix.
const ACCESS_TOKEN_KEY = 'forge.dev.forge.access.token.v1';
const ACCESS_API = '/api/forge-access/v1';
let me = null;
function accessToken() {
  try {
    return localStorage.getItem(ACCESS_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}
async function access(method, path, body) {
  const response = await fetch(ACCESS_API + path, {
    method,
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken()}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { code: data.error });
  return data;
}
function chartRoot() {
  const path = location.pathname;
  if (path.startsWith('/team')) return '/team/';
  if (path.startsWith('/dev')) return '/dev/';
  // The product admin lives at /admin/. Send everyone else to the product sign-in,
  // where a new account can be created. /dev/ does not accept sign-ups.
  return '/chart/?view=login';
}
function session() {
  const keys = location.pathname.startsWith('/dev') || location.pathname.startsWith('/team')
    ? ['forge.dev.forge.auth.session.v1']
    : ['forge.auth.session.v1', 'forge.dev.forge.auth.session.v1'];
  const row = keys.map(readJson).find((item) => item && me && String(item.username || '').toLowerCase() === me.username);
  if (!row) return null;
  return {
    userId: String(row.userId || ''),
    username: me.username,
    displayName: me.displayName,
    createdAt: Number(row.createdAt) || 0,
    safetyComplete: Boolean(row.safetyComplete),
  };
}
/** Keys of the signed-in account only. Other accounts on this browser stay private. */
function ownKeys(name) {
  const current = session();
  if (!current) return [];
  const id = current.userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'anon';
  return [`forge.dev.forge.u.${id}.${name}`];
}
let directoryProfiles = [];
let accessUsers = [];
let accessError = "";

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Product and development copies of one per-account list stored in this browser. */
function scopedLists(name) {
  const rows = [];
  const sites = [
    ['product', `forge.u.`],
    ['development', `forge.dev.forge.u.`],
  ];
  const known = new Map(browserAccounts().map(account => [account.username, account.displayName || account.username]));
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !key.endsWith(`.${name}`)) continue;
    for (const [site, prefix] of sites) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length, -(name.length + 1));
      const list = readJson(key);
      const items = Array.isArray(list) ? list : list ? [list] : [];
      for (const item of items) rows.push({ ...item, _site: site, _who: known.get(id) || id || site });
    }
  }
  for (const [site, key] of [['product', name], ['development', `forge.dev.${name}`]]) {
    const list = readJson(key);
    const items = Array.isArray(list) ? list : list ? [list] : [];
    for (const item of items) rows.push({ ...item, _site: site, _who: 'This browser' });
  }
  return rows;
}

async function loadDirectory() {
  const profiles = [];
  try {
    const dev = await access('GET', '/directory');
    for (const row of dev.profiles || []) profiles.push({ ...row, site: row.site || 'development' });
  } catch {
    /* the access service is older than the directory */
  }
  try {
    const response = await fetch('/api/forge-profile/v1/directory', {
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken()}` },
    });
    if (response.ok) {
      const data = await response.json();
      for (const row of data.profiles || []) profiles.push({ ...row, site: 'product' });
    }
  } catch {
    /* product profiles are unreachable from here */
  }
  const names = new Map();
  for (const account of browserAccounts()) names.set(account.username, account.displayName || '');
  accessUsers = [];
  accessError = "";
  try {
    accessUsers = (await access("GET", "/users")).users || [];
    for (const user of accessUsers) names.set(user.username, user.displayName || "");
  } catch (error) {
    accessError = error.message || "unavailable";
  }
  try {
    const response = await fetch('/api/forge-profile/v1/people', {
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken()}` },
    });
    if (response.ok) {
      const data = await response.json();
      for (const person of data.people || []) {
        const username = String(person.username || '').trim().toLowerCase();
        if (!username) continue;
        names.set(username, person.displayName || names.get(username) || '');
        accessUsers.push({
          username,
          displayName: person.displayName || '',
          status: 'user',
          site: person.site === 'development' ? 'development' : 'product',
          seenAt: person.lastSeen || person.createdAt || 0,
          attempts: Number(person.signups) || 0,
          sessions: Number(person.logins) || 0,
        });
      }
    }
  } catch {
    /* sign-ups recorded on the product host are unreachable from here */
  }
  const hashes = new Map();
  for (const username of names.keys()) hashes.set(await sha256Hex(username), username);
  for (const profile of profiles) {
    if (profile.username) continue;
    const match = hashes.get(String(profile.accountKey || '').toLowerCase());
    if (match) {
      profile.username = match;
      profile.displayName = names.get(match) || '';
    }
  }
  directoryProfiles = profiles;
  return profiles;
}

function storedList(keys) {
  const rows = [];
  for (const key of keys) {
    const list = readJson(key);
    if (Array.isArray(list)) rows.push(...list.map(item => ({ ...item, _store: key })));
  }
  return rows;
}

const cache = { quote: null, catalog: null, probes: [] };
async function timed(name, url) {
  const start = performance.now();
  try {
    const response = await fetch(url, { cache: 'no-store' });
    const ms = Math.round(performance.now() - start);
    const data = response.ok ? await response.json() : null;
    return { name, ok: response.ok && data, ms, status: response.status, data };
  } catch {
    return { name, ok: false, ms: Math.round(performance.now() - start), status: 0, data: null };
  }
}
async function loadCore() {
  if (cache.quote && cache.catalog) return;
  const [quote, catalog] = await Promise.all([
    timed('Gold quote', '/iran-gold/quote'),
    timed('Tehran board', '/iran-gold/tsetmc/catalog'),
  ]);
  cache.quote = quote;
  cache.catalog = catalog;
  cache.probes = [quote, catalog];
}
const periods = {
  '24h': { symbol: 'FXCM:EURUSD', resolution: '60', label: 'EURUSD · 1 hour' },
  '7d': { symbol: 'FXCM:EURUSD', resolution: '240', label: 'EURUSD · 4 hours' },
  '30d': { symbol: 'FXCM:EURUSD', resolution: '1D', label: 'EURUSD · daily' },
};
let activePeriod = '7d';
async function loadSeries() {
  const spec = periods[activePeriod];
  return timed(spec.label, `/tv-history?symbol=${encodeURIComponent(spec.symbol)}&resolution=${spec.resolution}&count=40`);
}

function showOverview() {
  const quote = cache.quote?.data;
  const catalog = cache.catalog?.data;
  const peopleRows = collectPeople();
  const layouts = directoryProfiles.reduce((sum, profile) => sum + (profile.charts || []).length, 0);
  const latencies = cache.probes.filter(probe => probe.ms).map(probe => probe.ms);
  const latency = latencies.length ? Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length) : "—";
  const cards = [
    ["People", String(peopleRows.length), "Signed-in accounts"],
    ["Layouts", String(layouts), "Saved chart layouts"],
    ["Tehran names", num(catalog?.total || 0), "Board symbols"],
    ["Feed check", latency === "—" ? "—" : `${latency} ms`, "This browser"],
  ].map(([label, value, note]) => `<article class="card"><p>${label}</p><strong>${esc(value)}</strong><small>${esc(note)}</small></article>`).join("");
  const health = [
    ["Gold quote", cache.quote?.ok ? freshness(quote?.ts) : "Down"],
    ["Tehran board", catalog?.total > 0 ? "Healthy" : "Down"],
    ["Product profiles", directoryProfiles.some(profile => profile.site === "product") ? "Healthy" : "Empty"],
  ];
  const recent = peopleRows.slice(0, 6);
  main.innerHTML = heading("Overview", "Accounts, layouts, and whether the feeds are answering.") +
    `<div class="cards">${cards}</div>
    <div class="split">
      <section class="panel"><div class="panel-head"><h2>People</h2><a href="#users">All users</a></div>
        ${recent.length ? `<ul class="people">${recent.map(person => `<li><span><strong>${esc(person.label)}</strong><small>${esc(person.account)}</small></span><span class="status ${userStatus[person.status]?.[1] || ""}">${esc(userStatus[person.status]?.[0] || person.status)}</span></li>`).join("")}</ul>` : `<p class="empty">No accounts yet.</p>`}
      </section>
      <section class="panel"><div class="panel-head"><h2>Services</h2><a href="#system">System</a></div>
        <div class="feed-links">${health.map(([title, status]) => `<a href="#system"><span>${esc(title)}</span>${chip(status)}</a>`).join("")}</div>
      </section>
    </div>`;
}

function showTable(key, description, headers, rows, note) {
  const options = [...new Set(rows.map(row => row.at(-1)))];
  main.innerHTML = heading(routes[key], description) + `<section class="panel">
    <div class="panel-head"><h2>Records</h2><div class="table-controls">
    <input type="search" id="filtered-search" placeholder="Search records" aria-label="Search records">
    <select id="filtered-status" aria-label="Filter by status"><option value="">All statuses</option>${options.map(status => `<option>${esc(status)}</option>`).join('')}</select></div></div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="Records table">
    <table><thead><tr>${headers.map(label => `<th scope="col">${esc(label)}</th>`).join('')}<th scope="col">Details</th></tr></thead><tbody id="records"></tbody></table></div>
    <p class="section-note">${esc(note)}</p></section>`;
  const search = document.querySelector('#filtered-search');
  const filter = document.querySelector('#filtered-status');
  const body = document.querySelector('#records');
  function updateRows() {
    const query = search.value.trim().toLowerCase();
    const visible = rows.map((row, index) => ({ row, index })).filter(({ row }) => {
      if (filter.value && row.at(-1) !== filter.value) return false;
      return row.join(' ').toLowerCase().includes(query);
    });
    body.innerHTML = visible.map(({ row, index }) => `<tr>${row.slice(0, -1).map(value => `<td>${esc(value)}</td>`).join('')}<td>${chip(row.at(-1))}</td><td><button data-record="${index}" aria-label="View ${esc(row[0])}">View</button></td></tr>`).join('')
      || `<tr><td colspan="${headers.length + 1}">No matching records</td></tr>`;
  }
  search.addEventListener('input', updateRows);
  filter.addEventListener('change', updateRows);
  body.addEventListener('click', event => {
    const button = event.target.closest('[data-record]');
    if (!button) return;
    const row = rows[Number(button.dataset.record)];
    document.querySelector('#detail-body').innerHTML = `<h2 id="detail-title">${esc(row[0])}</h2><p class="subtle">Live record</p>
    <dl class="detail-list">${headers.map((label, index) => `<dt>${esc(label)}</dt><dd>${esc(row[index])}</dd>`).join('')}</dl>`;
    dialog.setAttribute('aria-labelledby', 'detail-title');
    dialog.showModal();
  });
  updateRows();
}

function marketRows() {
  const quote = cache.quote?.data;
  const prices = quote?.prices || {};
  const gold = [
    ['18k gram', 'Gold', num(prices.price_18k_per_gram), ago(quote?.ts)],
    ['Mesghal', 'Gold', num(prices.mesghal_17), ago(quote?.ts)],
    ['24k gram', 'Gold', num(prices.price_24k_per_gram), ago(quote?.ts)],
    ['Emami coin', 'Gold', num(prices.coin_emami), ago(quote?.ts)],
    ['Half coin', 'Gold', num(prices.coin_half), ago(quote?.ts)],
    ['Quarter coin', 'Gold', num(prices.coin_quarter), ago(quote?.ts)],
    ['Ounce', 'Gold', num(prices.ounce_usd), ago(quote?.ts)],
  ].map(row => [...row, cache.quote?.ok ? freshness(quote?.ts) : 'Down']);
  const rows = (cache.catalog?.data?.rows || [])
    .filter(row => row && row.kind === 'stock' && Number(row.volume) > 0)
    .sort((a, b) => Number(b.volume) - Number(a.volume))
    .slice(0, 12)
    .map(row => [row.symbol, 'Tehran', num(row.last), num(row.volume), row.kind === 'stock' ? 'Healthy' : 'Delayed']);
  return { gold, tehran: rows };
}

async function brokerRows() {
  const specs = [
    ['EURUSD', 'FXCM:EURUSD'],
    ['XAUUSD', 'FOREXCOM:XAUUSD'],
    ['BTCUSDT', 'BINANCE:BTCUSDT'],
  ];
  const probes = await Promise.all(specs.map(([label, symbol]) => timed(label, `/tv-history?symbol=${encodeURIComponent(symbol)}&resolution=1&count=2`)));
  cache.probes = [...cache.probes.filter(probe => probe.name === 'Gold quote' || probe.name === 'Tehran board'), ...probes];
  return probes.map(probe => {
    const bars = Array.isArray(probe.data?.bars) ? probe.data.bars : [];
    const last = bars.at(-1);
    return [probe.name, 'Broker book', last ? num(last[4]) : '—', last ? ago(last[0]) : '—', probe.ok && last ? freshness(last[0]) : 'Down'];
  });
}

async function pageRows(key) {
  if (key === 'markets') {
    const { gold, tehran } = marketRows();
    const brokers = await brokerRows();
    return ['Live gold, broker books, and the busiest Tehran stocks.', ['Feed', 'Source', 'Last', 'Detail', 'Status'], [...gold, ...brokers, ...tehran], 'Gold detail is the quote age. Tehran detail is today’s volume.'];
  }
  if (key === 'charts') {
    return ['', [], [], ''];
  }
  if (key === 'alerts') {
    const rows = scopedLists('forge.alerts.v1').map(alert => [
      `${alert.ticker || '—'} ${alert.condition || ''} ${alert.price ?? ''}`.trim(),
      alert._who || '—',
      alert._site === 'product' ? 'Product' : 'Development',
      alert.condition || '—',
      alert.createdAt ? ago(alert.createdAt / 1000) : '—',
      alert.status === 'triggered' ? 'Triggered' : 'Active',
    ]);
    return ['Price alerts stored in this browser, for product and development.', ['Rule', 'Account', 'Site', 'Condition', 'Created', 'Status'], rows, 'Alerts stay on the browser that created them. There is no separate delivery log.'];
  }
  if (key === 'billing') {
    const rows = [];
    for (const choice of scopedLists('forge.billing.choice.v1')) {
      if (!choice.plan) continue;
      rows.push([
        choice.plan === 'year' ? 'Year' : 'Month',
        choice._who || 'This browser',
        choice._site === 'product' ? 'Product' : 'Development',
        choice.currency || '—',
        choice.chosenAt ? tehran(choice.chosenAt / 1000) : '—',
        'Saved',
      ]);
    }
    return ['Plan choices saved in this browser, on product and on development.', ['Plan', 'Account', 'Site', 'Currency', 'Chosen', 'Status'], rows, 'No invoice service is connected. This is the saved plan choice only.'];
  }
  if (key === 'support') {
    return ['Support tickets.', ['Ticket', 'Subject', 'Queue', 'Updated', 'Status'], [], 'Forge does not store a support queue yet.'];
  }
  if (key === 'content') {
    return ['Pages that are published on this site.', ['Page', 'Address', 'Locale', 'Updated', 'Status'], [
      ['Product landing', '/', 'EN / FA', 'Live', 'Published'],
      ['Product charts', '/charts/', 'EN / FA', 'Live', 'Published'],
      ['Dev landing', '/dev/landing/', 'EN / FA', 'Live', 'Published'],
      ['Dev admin', '/dev/landing/admin/#overview', 'EN', 'Live', 'Published'],
    ], 'The product homepage and the development site use the same landing. English uses Manrope. Farsi uses Vazirmatn.'];
  }
  if (key === 'security') {
    const current = session();
    const rows = current ? [[
      'Signed in',
      current.displayName || current.username,
      current.safetyComplete ? 'Safety complete' : 'Safety incomplete',
      current.createdAt ? tehran(current.createdAt / 1000) : '—',
      'Signed',
    ]] : [];
    return ['The session in this browser. Tokens are not shown.', ['Event', 'Account', 'Scope', 'Since', 'Status'], rows, 'There is no server audit log on this page.'];
  }
  const probes = await Promise.all([
    cache.quote || timed('Gold quote', '/iran-gold/quote'),
    cache.catalog || timed('Tehran board', '/iran-gold/tsetmc/catalog'),
    timed('EURUSD', '/tv-history?symbol=FXCM:EURUSD&resolution=1&count=2'),
    timed('XAUUSD', '/tv-history?symbol=FOREXCOM:XAUUSD&resolution=1&count=2'),
    timed('BTCUSDT', '/tv-history?symbol=BINANCE:BTCUSDT&resolution=1&count=2'),
  ]);
  cache.probes = probes;
  return ['Round trip from this browser to each live service.', ['Service', 'Check', 'Latency', 'Result', 'Status'], probes.map(probe => [
    probe.name,
    probe.ok ? 'JSON' : 'Request',
    `${probe.ms} ms`,
    probe.ok ? 'Answered' : `HTTP ${probe.status || 'failed'}`,
    probe.ok ? (probe.ms > 2500 ? 'Delayed' : 'Healthy') : 'Down',
  ]), 'Latency is measured in this browser, not inside the market service.'];
}

const userStatus = {
  owner: ["Owner", "ok"],
  admin: ["Admin", "ok"],
  invite: ["Invite pending", "warn"],
  requested: ["Asked for access", "warn"],
  user: ["User", ""],
  browser: ["This browser", ""],
};
const statusRank = { owner: 0, admin: 1, invite: 2, requested: 3, user: 4, browser: 5 };

function asMillis(value) {
  const n = Number(value) || 0;
  if (!n) return 0;
  return n > 1e12 ? n : n * 1000;
}

function siteName(site) {
  if (site === "product") return "Product";
  if (site === "browser") return "This browser";
  return "Development";
}

function blankPerson(key) {
  return {
    username: key,
    displayName: "",
    status: "user",
    registered: isPersonAccount(key),
    sites: new Set(),
    charts: 0,
    seenAt: 0,
    attempts: 0,
    sessions: 0,
    layers: [],
  };
}

/** One row per person. Layers from one profile never move onto another person. */
function collectPeople() {
  const byName = new Map();
  const touch = (key, patch) => {
    const name = String(key || "").trim().toLowerCase();
    if (!name) return;
    const prev = byName.get(name) || blankPerson(name);
    if ((statusRank[patch.status] ?? 9) < (statusRank[prev.status] ?? 9)) prev.status = patch.status;
    const label = String(patch.displayName || "").trim();
    if (label && !prev.displayName) prev.displayName = label;
    if (patch.registered) prev.registered = true;
    if (patch.site) prev.sites.add(patch.site);
    prev.charts += Number(patch.charts) || 0;
    prev.seenAt = Math.max(prev.seenAt, asMillis(patch.seenAt));
    prev.attempts = Math.max(prev.attempts, Number(patch.attempts) || 0);
    prev.sessions = Math.max(prev.sessions, Number(patch.sessions) || 0);
    if (Array.isArray(patch.layers)) prev.layers.push(...patch.layers);
    byName.set(name, prev);
  };
  for (const user of accessUsers) {
    if (!isPersonAccount(user.username)) continue;
    touch(user.username, {
      displayName: user.displayName,
      status: user.status || "user",
      registered: true,
      site: user.site === "product" ? "product" : "development",
      seenAt: user.seenAt,
      attempts: user.attempts,
      sessions: user.sessions,
    });
  }
  for (const profile of directoryProfiles) {
    const owner = profileOwner(profile);
    // A chart title is not an account. Only a real sign-in name owns layers.
    if (!owner || !owner.registered) continue;
    let key = owner.key;
    if (key.startsWith("name:")) {
      const folded = owner.label.toLowerCase();
      for (const person of byName.values()) {
        const shown = personLabel(person.username, person.displayName).toLowerCase();
        if (shown === folded) {
          key = person.username;
          break;
        }
      }
    }
    const site = profile.site === "product" ? "product" : "development";
    const layers = (profile.charts || []).map(chart => ({
      name: chart.name || "Untitled",
      symbol: chart.symbol || "—",
      resolution: chart.resolution || "—",
      updatedAt: chart.updatedAt,
      site,
    }));
    touch(key, {
      displayName: owner.label,
      status: "user",
      registered: owner.registered,
      site,
      charts: layers.length,
      seenAt: profile.updatedAt,
      layers,
    });
  }
  return [...byName.values()]
    .map(person => ({
      ...person,
      label: person.displayName || personLabel(person.username, ""),
      account: person.registered && isPersonAccount(person.username) ? person.username : "Not registered",
      sitesLabel: ["product", "development", "browser"].filter(site => person.sites.has(site)).map(siteName).join(", ") || "—",
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "en"));
}

function showLayers() {
  const people = collectPeople().filter(person => person.layers.length);
  const blocks = people.map(person => {
    const rows = person.layers.map(layer => `<tr><td>${esc(layer.name)}</td><td>${esc(layer.symbol)}</td><td>${esc(layer.resolution)}</td><td>${esc(siteName(layer.site))}</td><td>${layer.updatedAt ? esc(ago(layer.updatedAt > 1e12 ? layer.updatedAt / 1000 : layer.updatedAt)) : "—"}</td></tr>`).join("");
    return `<section class="panel"><div class="panel-head"><h2>${esc(person.label)}</h2><span class="subtle">${esc(person.account)}</span></div>
      <div class="table-scroll"><table><thead><tr><th>Layer</th><th>Symbol</th><th>Interval</th><th>Site</th><th>Saved</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join("");
  main.innerHTML = heading("Layers", "Each person keeps their own layers. Nothing here is mixed across accounts.") +
    (blocks || `<section class="panel"><p class="empty">No saved layers yet.</p></section>`);
}

// Site accounts created in this browser, on forgechart.ir/chart/ or the dev chart.
// They are kept only in the browser, so the access service has never seen them.
function browserAccounts() {
  const found = new Map();
  for (const key of ['forge.auth.users.v1', 'forge.dev.forge.auth.users.v1']) {
    const rows = readJson(key);
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const username = String(row?.username || '').trim().toLowerCase();
      if (!username || found.has(username)) continue;
      found.set(username, { username, displayName: String(row.displayName || ''), createdAt: Number(row.createdAt) || 0 });
    }
  }
  return [...found.values()];
}

function grantNote(granted) {
  return granted.invite
    ? `Granted ${esc(granted.username)}. Invite code: <strong>${esc(granted.invite)}</strong>. It is shown only now. They enter it at their first sign-in on /dev/ or /team/.`
    : `Granted ${esc(granted.username)}. They sign in with the password they already have here.`;
}

function personAction(person) {
  if (person.status === "owner") return "";
  if (person.status === "admin" || person.status === "invite") {
    return `<button type="button" data-revoke="${esc(person.username)}">Remove admin</button>`;
  }
  if (person.username.includes("@")) return `<button type="button" data-grant="${esc(person.username)}">Grant admin</button>`;
  return "";
}

function renderPeople(rerender) {
  const people = collectPeople();
  const product = people.filter(person => person.sites.has("product")).length;
  const development = people.filter(person => person.sites.has("development")).length;
  const admins = people.filter(person => person.status === "owner" || person.status === "admin" || person.status === "invite").length;
  const stats = [
    ["People", people.length],
    ["Product", product],
    ["Development", development],
    ["Admins", admins],
  ].map(([label, value]) => `<article class="card"><p>${label}</p><strong>${esc(value)}</strong></article>`).join("");
  const counts = Object.fromEntries(Object.keys(userStatus).map(key => [key, people.filter(person => person.status === key).length]));
  main.insertAdjacentHTML("beforeend", `<div class="cards">${stats}</div>
    <section class="panel" id="user-directory"><div class="panel-head"><h2>Directory</h2>
    <div class="table-controls"><input type="search" id="user-search" placeholder="Search name or account" aria-label="Search users">
    <select id="user-filter" aria-label="Filter users"><option value="">Everyone</option>${Object.entries(userStatus).filter(([key]) => counts[key]).map(([key, [label]]) => `<option value="${key}">${esc(label)} (${counts[key]})</option>`).join("")}</select></div></div>
    <div class="table-scroll"><table><thead><tr><th>Name</th><th>Account</th><th>Site</th><th>Role</th><th>Layers</th><th>Last seen</th><th></th></tr></thead><tbody id="user-rows"></tbody></table></div>
    <p class="section-note" id="directory-result">${accessError ? `The access list did not load (${esc(accessError)}). ` : ""}This list is people who signed up or signed in. A chart title is not a user. Safety answers are not shown.</p></section>`);
  const body = document.querySelector("#user-rows");
  const search = document.querySelector("#user-search");
  const filter = document.querySelector("#user-filter");
  const result = document.querySelector("#directory-result");
  const rowHtml = person => {
    const [label, tone] = userStatus[person.status] || [person.status, ""];
    return `<tr><td>${esc(person.label)}</td><td>${esc(person.account)}</td><td>${esc(person.sitesLabel)}</td>
      <td><span class="status ${tone}">${esc(label)}</span></td><td>${esc(person.charts)}</td>
      <td>${person.seenAt ? esc(tehran(person.seenAt / 1000)) : "—"}</td>
      <td class="actions">${personAction(person)}<button type="button" data-detail="${esc(person.username)}">Details</button></td></tr>`;
  };
  const update = () => {
    const query = search.value.trim().toLowerCase();
    const shown = people.filter(person => (!filter.value || person.status === filter.value)
      && `${person.username} ${person.label}`.toLowerCase().includes(query));
    body.innerHTML = shown.map(rowHtml).join("") || `<tr><td colspan="7">No matching people</td></tr>`;
  };
  search.addEventListener("input", update);
  filter.addEventListener("change", update);
  update();
  body.addEventListener("click", async event => {
    const button = event.target.closest("button");
    if (!button) return;
    const person = people.find(row => row.username === (button.dataset.grant || button.dataset.revoke || button.dataset.detail));
    if (button.dataset.detail && person) {
      document.querySelector("#detail-body").innerHTML = `<h2 id="detail-title">${esc(person.label)}</h2><p class="subtle">${esc(person.account)}</p>
        <dl class="detail-list"><dt>Site</dt><dd>${esc(person.sitesLabel)}</dd><dt>Role</dt><dd>${esc((userStatus[person.status] || [person.status])[0])}</dd>
        <dt>Layouts</dt><dd>${esc(person.charts)}</dd><dt>Last seen</dt><dd>${person.seenAt ? esc(tehran(person.seenAt / 1000)) : "—"}</dd>
        <dt>Sign-in tries</dt><dd>${esc(person.attempts || 0)}</dd><dt>Signed-in devices</dt><dd>${esc(person.sessions || 0)}</dd></dl>`;
      dialog.setAttribute("aria-labelledby", "detail-title");
      dialog.showModal();
      return;
    }
    try {
      if (button.dataset.grant) {
        const granted = await access("POST", "/admins", { username: button.dataset.grant });
        await loadDirectory();
        await rerender();
        document.querySelector("#directory-result").innerHTML = grantNote(granted);
      } else if (button.dataset.revoke) {
        if (!confirm(`Remove development access for ${button.dataset.revoke}?`)) return;
        await access("DELETE", `/admins?username=${encodeURIComponent(button.dataset.revoke)}`);
        await loadDirectory();
        await rerender();
      }
    } catch (error) {
      result.textContent = `Could not change access: ${error.message}`;
    }
  });
}

async function showAccess() {
  const owner = me.role === "owner";
  main.innerHTML = heading("Users", owner
    ? "People who can sign in. One row per account, on product and development."
    : "Only the owner changes who can open /dev/ and /team/.");
  if (!owner) {
    main.insertAdjacentHTML("beforeend", `<section class="panel"><p class="section-note">You are signed in as ${esc(me.username)}.</p></section>`);
    return;
  }
  main.insertAdjacentHTML("beforeend", `<section class="panel"><div class="panel-head"><h2>Grant access</h2></div>
    <form id="grant" class="grant"><label for="grant-email">Account</label><input type="text" id="grant-email" required placeholder="name@example.com" autocomplete="off">
    <button type="submit">Grant admin</button></form>
    <p class="section-note" id="grant-result">Use this for someone who is not in the directory yet. A new admin signs in once with the invite code shown here.</p>
    <p class="section-actions"><button type="button" id="signout-all" class="quiet">Sign out every other device</button></p></section>`);
  const result = document.querySelector("#grant-result");
  document.querySelector("#grant").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const granted = await access("POST", "/admins", { username: document.querySelector("#grant-email").value.trim() });
      await loadDirectory();
      await showAccess();
      document.querySelector("#grant-result").innerHTML = grantNote(granted);
    } catch (error) {
      result.textContent = `Could not grant: ${error.message}`;
    }
  });
  document.querySelector("#signout-all").addEventListener("click", async () => {
    if (!confirm("Sign out every device on /dev/ and /team/, except this one?")) return;
    try {
      const done = await access("POST", "/signout-all");
      await loadDirectory();
      await showAccess();
      document.querySelector("#grant-result").textContent = `Signed out ${done.signedOut} session${done.signedOut === 1 ? "" : "s"}.`;
    } catch (error) {
      result.textContent = `Could not sign everyone out: ${error.message}`;
    }
  });
  renderPeople(showAccess);
}

async function render() {
  const requested = location.hash.slice(1);
  const key = Object.hasOwn(routes, requested) ? requested : "overview";
  nav.querySelectorAll("a").forEach(link => {
    if (link.hash === "#" + key) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const crumb = document.querySelector("#crumb");
  if (crumb) crumb.textContent = routes[key];
  setMenu(false);
  main.innerHTML = heading(routes[key], "Loading…");
  if (key === "overview" || key === "users" || key === "charts") await loadDirectory();
  if (key === "overview" || key === "markets" || key === "system") await loadCore();
  if (key === "overview") showOverview();
  else if (key === "users") await showAccess();
  else if (key === "charts") showLayers();
  else {
    const [description, headers, rows, note] = await pageRows(key);
    showTable(key, description, headers, rows, note);
  }
  document.title = `${routes[key]} · Forge Admin`;
}
window.addEventListener('hashchange', () => {
  if (!me) return;
  render();
  main.focus({ preventScroll: true });
});
// Admins only. Anyone else goes back to the chart sign-in.
access('GET', '/me')
  .then(account => {
    me = account;
    const label = personLabel(account.username, account.displayName);
    const avatar = document.querySelector("#avatar");
    const who = document.querySelector("#who-name");
    if (avatar) {
      avatar.textContent = label.slice(0, 2).toUpperCase();
      avatar.title = account.username;
    }
    if (who) who.textContent = label;
    render();
  })
  .catch(() => location.replace(chartRoot()));
