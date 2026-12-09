'use strict';

// ── Prior Support client ─────────────────────────────────────────────────────
// Owner side: start a session with a user, send tasks, watch their output.
// User side: notice invites/tasks, accept or decline, relay task output.
// The backend decides who is an owner (organization account + this PC's key),
// so nothing here is trusted for permissions; the key file only proves "this PC".

const fs    = require('fs');
const path  = require('path');
const fetch = require('node-fetch');
const { getToken, CONFIG_DIR } = require('./config');

const BASE     = process.env.PRIOR_SUPPORT_BASE || 'https://priornetwork.com/cli-backend/api/support';
const KEY_FILE = path.join(CONFIG_DIR, 'support-owner.key');

function ownerKey() {
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim() || null; } catch { return null; }
}

async function call(method, route, body, { owner = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (owner) { const k = ownerKey(); if (k) headers['X-Prior-Owner-Key'] = k; }
  const res = await fetch(BASE + route, {
    method, headers, timeout: 15000,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// owner
const invite     = username       => call('POST', '/invite', { username }, { owner: true });
const sendTask   = (id, prompt)   => call('POST', `/${id}/task`, { prompt }, { owner: true });
const events     = (id, after)    => call('GET',  `/${id}/events?after=${after || 0}`, null, { owner: true });

// user
const poll       = ()             => call('GET',  '/poll');
const status     = id             => call('GET',  `/${id}/status`);
const respond    = (id, accept)   => call('POST', `/${id}/respond`, { accept });
const respondTask= (id, t, ok)    => call('POST', `/${id}/task/${t}/respond`, { approve: ok });
const output     = (id, taskId, items, done) => call('POST', `/${id}/output`, { taskId, items, done: !!done });

// both
const end        = id             => call('POST', `/${id}/end`);

// Batches agent events for one task and ships them every second, so a chatty
// task doesn't become one HTTP request per line.
function createRelay(sessionId, taskId) {
  let queue = [];
  let timer = null;
  let chain = Promise.resolve();
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

  const flush = (done = false) => {
    const items = queue; queue = [];
    if (!items.length && !done) return chain;
    chain = chain.then(() => output(sessionId, taskId, items, done)).catch(() => {});
    return chain;
  };

  const push = item => {
    queue.push(item);
    if (!timer) timer = setTimeout(() => { timer = null; flush(); }, 1000);
  };

  return {
    event(ev) {
      switch (ev.type) {
        case 'tool_start': push({ kind: 'tool',   text: `${ev.name} ${clip(JSON.stringify(ev.args || {}), 400)}` }); break;
        case 'tool_done':  push({ kind: 'result', text: clip(`${ev.name}: ${ev.summary || 'done'}${ev.preview ? '\n' + ev.preview : ''}`, 6000) }); break;
        case 'tool_skip':  push({ kind: 'info',   text: `${ev.name} was declined by the user` }); break;
        case 'tool_error': push({ kind: 'error',  text: `${ev.name}: ${ev.error}` }); break;
        case 'text':       if (ev.content) push({ kind: 'text', text: ev.content }); break;
        case 'error':      push({ kind: 'error',  text: ev.message }); break;
        case 'cancelled':  push({ kind: 'info',   text: 'The user cancelled the task' }); break;
      }
    },
    finish() {
      if (timer) { clearTimeout(timer); timer = null; }
      return flush(true);
    },
  };
}

module.exports = {
  ownerKey, isOwnerPc: () => !!ownerKey(),
  invite, sendTask, events, poll, status, respond, respondTask, end, createRelay,
};
