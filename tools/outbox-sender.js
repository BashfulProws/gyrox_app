// GYROX WhatsApp outbox sender. Runs on the admin PC next to send.js (same WhatsApp login).
// It sends ONLY messages an admin has approved with "Send to group" in the admin page,
// to the one group named in the admin page's settings, then marks them sent.
//
//   node outbox-sender.js            dry run: logs in, shows what it would send, sends nothing to WhatsApp
//   node outbox-sender.js --live     really sends approved messages to the WhatsApp group
//
// Sign-in: your admin username and password are asked once; the session is kept in
// .gyrox-session.json in this folder (delete it to sign out). Or set GYROX_USER / GYROX_PASS.
// Copy this file into the whatsapp-group folder (it needs that folder's node_modules and .wwebjs_auth).

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const LIVE = process.argv.includes('--live');
const SITE = process.env.GYROX_SITE || 'https://bashfulprows.github.io/gyrox_app/';
const SESSION_FILE = path.join(__dirname, '.gyrox-session.json');
const POLL_MS = 3000;
const MAX_AGE_MIN = 10; // approved longer ago than this (sender was off): not sent, admin re-approves
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

let URL_ = process.env.SUPABASE_URL;
let KEY = process.env.SUPABASE_ANON_KEY;
let session = null;

async function loadConfig() {
  if (URL_ && KEY) return;
  const txt = await (await fetch(SITE + 'js/config.js')).text();
  URL_ = txt.match(/SUPABASE_URL\s*=\s*'([^']+)'/)[1];
  KEY = txt.match(/SUPABASE_ANON_KEY\s*=\s*'([^']+)'/)[1];
}

function ask(q, hidden = false) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
  return new Promise((res) => rl.question(q, (a) => { rl.close(); if (hidden) console.log(); res(a.trim()); }));
}

async function auth(body, grant) {
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=${grant}`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.msg || j.error || r.status);
  session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + j.expires_in * 1000 };
  fs.writeFileSync(SESSION_FILE, JSON.stringify({ refresh_token: session.refresh_token }), { mode: 0o600 });
}

async function signIn() {
  if (fs.existsSync(SESSION_FILE)) {
    try { await auth({ refresh_token: JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')).refresh_token }, 'refresh_token'); return; } catch { /* ask again */ }
  }
  const u = process.env.GYROX_USER || await ask('GYROX admin username: ');
  const p = process.env.GYROX_PASS || await ask('Password: ', true);
  const email = u.includes('@') ? u : `${u.toLowerCase()}@gyrox.app`;
  await auth({ email, password: p }, 'password');
}

async function api(method, pathQ, body, prefer) {
  if (Date.now() > session.expires_at - 120000) await auth({ refresh_token: session.refresh_token }, 'refresh_token');
  const headers = { apikey: KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${URL_}/rest/v1/${pathQ}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { await auth({ refresh_token: session.refresh_token }, 'refresh_token'); return api(method, pathQ, body, prefer); }
  const txt = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${txt}`);
  return txt ? JSON.parse(txt) : null;
}

// ---------------------------------------------------------------- WhatsApp
let client = null;
let groupId = null;
let groupName = null;

function startWhatsApp() {
  const { Client, LocalAuth } = require('whatsapp-web.js');
  const qrcode = require('qrcode-terminal');
  const BROWSER = process.env.BROWSER_PATH || [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].find((p) => fs.existsSync(p));
  client = new Client({ authStrategy: new LocalAuth({ dataPath: path.join(__dirname, '.wwebjs_auth') }), puppeteer: { executablePath: BROWSER, headless: true } });
  return new Promise((resolve, reject) => {
    let done = false;
    const ok = () => { if (!done) { done = true; resolve(); } };
    client.on('qr', (qr) => { log('WhatsApp not linked. Phone: WhatsApp > Settings > Linked devices > Link a device'); qrcode.generate(qr, { small: true }); });
    client.on('auth_failure', (m) => reject(new Error('WhatsApp login failed: ' + m)));
    client.on('ready', ok);
    client.on('disconnected', (r) => { log('WhatsApp disconnected:', r, '- restart this script.'); process.exit(1); });
    client.on('authenticated', () => setTimeout(async () => {
      // whatsapp-web.js sometimes logs in but never fires "ready" (same fix as send.js)
      const has = () => client.pupPage.evaluate(() => typeof window.WWebJS !== 'undefined');
      if (!(await has())) {
        const { LoadUtils } = require('whatsapp-web.js/src/util/Injected/Utils');
        await Promise.race([client.pupPage.evaluate(LoadUtils), sleep(30000)]);
      }
      if (await has()) ok();
    }, 60000));
    client.initialize().catch(reject);
  });
}

async function findGroup(name) {
  if (groupId && groupName === name) return groupId;
  const m = (await client.getChats()).filter((c) => c.isGroup && c.name === name);
  if (m.length !== 1) throw new Error(`Found ${m.length} WhatsApp groups called "${name}"`);
  groupId = m[0].id._serialized; groupName = name;
  return groupId;
}

// ---------------------------------------------------------------- main loop
let cfg = {};
let lastBeat = 0;
async function tick() {
  if (Date.now() - lastBeat > 15000) { // heartbeat shown as "Sender on" in the admin page
    const rows = await api('PATCH', 'event_config?id=eq.1', { sender_seen_at: new Date().toISOString(), sender_mode: LIVE ? 'live' : 'dry run' }, 'return=representation');
    cfg = rows?.[0]?.cfg || cfg;
    lastBeat = Date.now();
  }
  const [m] = await api('GET', 'outbox?status=eq.approved&simulation=not.is.true&order=approved_at.asc&limit=1');
  if (!m) return;
  // Claim it so two senders never send the same message.
  const claimed = await api('PATCH', `outbox?id=eq.${m.id}&status=eq.approved`, { status: 'sending' }, 'return=representation');
  if (!claimed?.length) return;
  if (m.simulation || cfg?.sandbox) { log('Blocked (simulation):', m.body.split('\n')[0]); return api('PATCH', `outbox?id=eq.${m.id}`, { status: 'skipped', error: 'Simulation: not sent' }); }
  const mark = (patch) => api('PATCH', `outbox?id=eq.${m.id}`, patch);
  if (Date.now() - new Date(m.approved_at).getTime() > MAX_AGE_MIN * 60000) {
    log('Not sent (approved too long ago):', m.body.split('\n')[0]);
    return mark({ status: 'failed', error: `approved over ${MAX_AGE_MIN} min ago while the sender was off; tap Retry to send now` });
  }
  if (m.target !== 'group') return mark({ status: 'failed', error: 'only group messages are supported' });
  const name = cfg.group_name || 'Gyrox 2026';
  if (!LIVE) {
    log(`[DRY RUN] would send to "${name}":\n---\n${m.body}\n---`);
    return mark({ status: 'sent', sent_at: new Date().toISOString(), error: 'dry run: not sent to WhatsApp' });
  }
  try {
    await client.sendMessage(await findGroup(name), m.body);
    log(`Sent to "${name}":`, m.body.split('\n')[0]);
    await mark({ status: 'sent', sent_at: new Date().toISOString(), error: null });
    await sleep(4000); // keep sends spaced out
  } catch (e) {
    log('FAILED:', e.message);
    await mark({ status: 'failed', error: String(e.message || e).slice(0, 300) });
  }
}

(async () => {
  await loadConfig();
  await signIn();
  log(`Signed in to GYROX. Mode: ${LIVE ? 'LIVE (approved messages go to WhatsApp)' : 'DRY RUN (nothing goes to WhatsApp; add --live to send)'}`);
  if (LIVE) {
    log('Starting WhatsApp (can take a minute)...');
    await startWhatsApp();
    log(`WhatsApp ready as +${client.info?.wid?.user || '?'}. Waiting for approved messages.`);
  }
  for (;;) {
    try { await tick(); } catch (e) { log('Error:', e.message); }
    await sleep(POLL_MS);
  }
})().catch((e) => { console.error('Error:', e.message); process.exit(1); });
