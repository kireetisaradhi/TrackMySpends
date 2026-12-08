const expenseCategories = ['Groceries', 'Fuel', 'Travel', 'Electricity', 'Eating out', 'Recharge', 'Rent', 'Other / Misc expenses'];
const savingCategories = ['NPS', 'PPF', 'ELSS', 'Tax saving', 'Other savings'];
const allCategories = new Set([...expenseCategories, ...savingCategories]);
const encoder = new TextEncoder();
import { json, dbUnavailable, validOrigin, readJson, hashPassword, equalText, createSession, clearSessionCookie, currentUser, deleteCurrentSession } from './auth.js';

function reply(data, status = 200, headers = {}) { return json(data, status, headers); }
function phoneNumber(value) { return String(value || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, ''); }
function validPhone(value) { return /^[6-9]\d{9}$/.test(value); }
function cents(value) { const number = Number(value); return Number.isFinite(number) && number > 0 && number <= 10000000000 ? Math.round(number * 100) : 0; }
function validMonth(value) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(value || ''); }
function validDate(value) { return /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)); }
function userView(user) { return { id: user.id, phone: user.phone, name: user.display_name }; }
async function body(request, limit = 2_000_000) { const raw = await request.text(); if (raw.length > limit) throw new Error('Request is too large.'); return JSON.parse(raw || '{}'); }
async function hashIp(value) { return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value || 'unknown'))))); }
async function overLoginLimit(env, phone, ip) {
  const cutoff = Date.now() - 15 * 60 * 1000;
  const result = await env.DB.prepare('SELECT COUNT(*) AS n FROM cloud_login_attempts WHERE phone = ? AND ip_hash = ? AND attempted_at > ?').bind(phone, ip, cutoff).first();
  return Number(result?.n || 0) >= 10;
}
async function failedLogin(env, phone, ip) {
  await env.DB.prepare('DELETE FROM cloud_login_attempts WHERE attempted_at < ?').bind(Date.now() - 24 * 60 * 60 * 1000).run();
  await env.DB.prepare('INSERT INTO cloud_login_attempts (phone, ip_hash, attempted_at) VALUES (?, ?, ?)').bind(phone, ip, Date.now()).run();
}
async function clearLoginFailures(env, phone, ip) {
  await env.DB.prepare('DELETE FROM cloud_login_attempts WHERE phone = ? AND ip_hash = ?').bind(phone, ip).run();
}
async function batch(env, statements) {
  for (let i = 0; i < statements.length; i += 80) await env.DB.batch(statements.slice(i, i + 80));
}
async function authRoute(request, env, path) {
  if (!validOrigin(request)) return reply({ error: 'This request is not allowed.' }, 403);
  if (path === '/api/auth/register' && request.method === 'POST') {
    const data = await body(request, 16000), phone = phoneNumber(data.phone), name = String(data.name || '').trim(), pin = String(data.pin || '');
    if (!validPhone(phone)) return reply({ error: 'Enter a valid 10-digit mobile number.' }, 400);
    if (name.length < 2 || name.length > 60) return reply({ error: 'Enter your name (2 to 60 characters).' }, 400);
    if (!/^\d{4,8}$/.test(pin)) return reply({ error: 'Choose a PIN with 4 to 8 digits.' }, 400);
    const exists = await env.DB.prepare('SELECT id FROM cloud_users WHERE phone = ?').bind(phone).first();
    if (exists) return reply({ error: 'A profile with this mobile number already exists. Sign in instead.' }, 409);
    const id = crypto.randomUUID(), now = Date.now(), secret = await hashPassword(pin);
    await env.DB.prepare('INSERT INTO cloud_users (id, phone, display_name, pin_salt, pin_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, phone, name, secret.salt, secret.hash, now).run();
    const user = { id, phone, display_name: name }, cookie = await createSession(env, id);
    return reply({ user: userView(user) }, 201, { 'Set-Cookie': cookie });
  }
  if (path === '/api/auth/login' && request.method === 'POST') {
    const data = await body(request, 16000), phone = phoneNumber(data.phone), pin = String(data.pin || ''), ip = await hashIp(request.headers.get('CF-Connecting-IP') || 'unknown');
    if (!validPhone(phone) || !/^\d{4,8}$/.test(pin)) return reply({ error: 'The mobile number or PIN is not correct.' }, 401);
    if (await overLoginLimit(env, phone, ip)) return reply({ error: 'Too many sign-in attempts. Wait 15 minutes, then try again.' }, 429);
    const user = await env.DB.prepare('SELECT id, phone, display_name, pin_salt, pin_hash FROM cloud_users WHERE phone = ?').bind(phone).first();
    const secret = await hashPassword(pin, user?.pin_salt || 'AAAAAAAAAAAAAAAAAAAAAA==');
    if (!user || !equalText(secret.hash, user.pin_hash)) { await failedLogin(env, phone, ip); return reply({ error: 'The mobile number or PIN is not correct.' }, 401); }
    await clearLoginFailures(env, phone, ip);
    return reply({ user: userView(user) }, 200, { 'Set-Cookie': await createSession(env, user.id) });
  }
  if (path === '/api/auth/me' && request.method === 'GET') {
    const user = await currentUser(request, env);
    return user ? reply({ user: userView(user) }) : reply({ error: 'Please sign in again.' }, 401);
  }
  if (path === '/api/auth/logout' && request.method === 'POST') {
    await deleteCurrentSession(request, env);
    return reply({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
  }
  return null;
}
async function dataRoute(request, env, path) {
  if (!validOrigin(request)) return reply({ error: 'This request is not allowed.' }, 403);
  const user = await currentUser(request, env);
  if (!user) return reply({ error: 'Please sign in again.' }, 401);
  if (path === '/api/data' && request.method === 'GET') {
    const [entryRows, budgetRows, deletedRows] = await Promise.all([
      env.DB.prepare('SELECT id, kind, category, amount_paise, note, entry_date, created_at FROM cloud_entries WHERE user_id = ? ORDER BY entry_date DESC, created_at DESC').bind(user.id).all(),
      env.DB.prepare('SELECT month, amount_paise FROM cloud_budgets WHERE user_id = ?').bind(user.id).all(),
      env.DB.prepare('SELECT entry_id FROM cloud_deleted_entries WHERE user_id = ?').bind(user.id).all(),
    ]);
    const entries = (entryRows.results || []).map(row => ({ id: row.id, kind: row.kind, category: row.category, amount: row.amount_paise / 100, note: row.note, date: row.entry_date, time: new Date(row.created_at).toISOString() }));
    const budgets = Object.fromEntries((budgetRows.results || []).map(row => [row.month, row.amount_paise / 100]));
    return reply({ entries, budgets, deletedEntryIds: (deletedRows.results || []).map(row => row.entry_id) });
  }
  if (path === '/api/data/sync' && request.method === 'POST') {
    const data = await body(request), sourceEntries = Array.isArray(data.entries) ? data.entries : [], budgets = data.budgets && typeof data.budgets === 'object' ? data.budgets : {}, updates = data.updatedBudgets && typeof data.updatedBudgets === 'object' ? data.updatedBudgets : {}, deleted = Array.isArray(data.deletedEntryIds) ? [...new Set(data.deletedEntryIds.map(String))].slice(0, 500) : [], clearEntries = data.clearEntries === true;
    if (sourceEntries.length > 12000) return reply({ error: 'Too many entries to sync in one request.' }, 413);
    const statements = [];
    if (clearEntries) {
      statements.push(env.DB.prepare('INSERT OR IGNORE INTO cloud_deleted_entries (user_id, entry_id, deleted_at) SELECT user_id, id, ? FROM cloud_entries WHERE user_id = ?').bind(Date.now(), user.id));
      statements.push(env.DB.prepare('DELETE FROM cloud_entries WHERE user_id = ?').bind(user.id));
    } else for (const id of deleted) {
      if (!id || id.length > 100) continue;
      statements.push(env.DB.prepare('INSERT OR IGNORE INTO cloud_deleted_entries (user_id, entry_id, deleted_at) VALUES (?, ?, ?)').bind(user.id, id, Date.now()));
      statements.push(env.DB.prepare('DELETE FROM cloud_entries WHERE user_id = ? AND id = ?').bind(user.id, id));
    }
    for (const item of sourceEntries) {
      const id = String(item?.id || ''), kind = item?.kind === 'savings' ? 'savings' : 'expense', category = String(item?.category || ''), amount = cents(item?.amount), date = String(item?.date || ''), createdAt = Date.parse(item?.time || `${date}T12:00:00Z`), note = String(item?.note || '').slice(0, 100);
      if (!id || id.length > 100 || !allCategories.has(category) || !amount || !validDate(date) || !Number.isFinite(createdAt) || (kind === 'expense') !== expenseCategories.includes(category)) continue;
      statements.push(env.DB.prepare(`INSERT INTO cloud_entries (user_id, id, kind, category, amount_paise, note, entry_date, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM cloud_deleted_entries WHERE user_id = ? AND entry_id = ?)
        ON CONFLICT(user_id, id) DO NOTHING`).bind(user.id, id, kind, category, amount, note, date, createdAt, user.id, id));
    }
    for (const [month, value] of Object.entries(budgets)) {
      const amount = cents(value); if (!validMonth(month) || !amount) continue;
      statements.push(env.DB.prepare('INSERT INTO cloud_budgets (user_id, month, amount_paise, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, month) DO NOTHING').bind(user.id, month, amount, Date.now()));
    }
    for (const [month, value] of Object.entries(updates)) {
      const amount = cents(value); if (!validMonth(month) || !amount) continue;
      statements.push(env.DB.prepare('INSERT INTO cloud_budgets (user_id, month, amount_paise, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, month) DO UPDATE SET amount_paise = excluded.amount_paise, updated_at = excluded.updated_at').bind(user.id, month, amount, Date.now()));
    }
    await batch(env, statements);
    return reply({ ok: true });
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (url.pathname === '/api/status' && request.method === 'GET') return reply({ ready: !dbUnavailable(env) });
    if (dbUnavailable(env)) return reply({ error: 'Cloud backup is not connected yet. Your entries are still saved on this device.' }, 503);
    try {
      if (url.pathname.startsWith('/api/auth/')) {
        const result = await authRoute(request, env, url.pathname);
        return result || reply({ error: 'Not found.' }, 404);
      }
      if (url.pathname === '/api/data' || url.pathname === '/api/data/sync') {
        const result = await dataRoute(request, env, url.pathname);
        return result || reply({ error: 'Not found.' }, 404);
      }
      if (url.pathname === '/api/ai-help') return aiHelp(request, env, url);
      return reply({ error: 'Not found.' }, 404);
    } catch (error) {
      return reply({ error: error instanceof SyntaxError ? 'The request data is not valid.' : 'Cloud backup could not be reached. Your entries remain on this device until sync succeeds.' }, error instanceof SyntaxError ? 400 : 500);
    }
  },
};

async function aiHelp(request, env, url) {
  if (!validOrigin(request)) return reply({ error: 'This request is not allowed.' }, 403);
  if (request.method !== 'POST') return reply({ error: 'Use the AI help button in TrackMySpends.' }, 405);
  if (!env.AI || !env.AI_RATE_LIMITER) return reply({ error: 'AI help is not connected in Cloudflare yet.' }, 503);
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown', limit = await env.AI_RATE_LIMITER.limit({ key: `ai-help:${ip}` });
    if (!limit.success) return reply({ error: 'Please wait a minute before asking for another tip.' }, 429);
    const data = await body(request, 5000);
    if (!/^\d{4}-\d{2}$/.test(data.month || '')) return reply({ error: 'The month is not valid.' }, 400);
    const monthlyBudget = Number(data.monthlyBudget), totalSavings = Number(data.totalSavings);
    const expenseByCategory = Array.isArray(data.expenseByCategory) ? data.expenseByCategory.slice(0, expenseCategories.length).map(row => ({ category: String(row?.category || ''), amount: Number(row?.amount) })).filter(row => expenseCategories.includes(row.category) && Number.isFinite(row.amount) && row.amount >= 0) : [];
    if (!Number.isFinite(monthlyBudget) || monthlyBudget < 0 || monthlyBudget > 1e9 || !Number.isFinite(totalSavings) || totalSavings < 0 || totalSavings > 1e9) return reply({ error: 'The budget or savings total is not valid.' }, 400);
    const summary = { month: data.month, monthlyExpenseBudget: Math.round(monthlyBudget), expenseByCategory: expenseByCategory.map(row => ({ ...row, amount: Math.round(row.amount) })), totalExpenses: Math.round(expenseByCategory.reduce((sum, row) => sum + row.amount, 0)), totalSavings: Math.round(totalSavings) };
    const result = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', { messages: [{ role: 'system', content: 'You are a kind, practical budgeting helper. Use plain English and Indian rupees. Give at most two short suggestions based only on the summary. Do not give tax, investment, loan, or product advice. Do not shame the person. If spending is over budget, gently say so and suggest one realistic next step. Do not invent missing facts.' }, { role: 'user', content: JSON.stringify(summary) }], max_tokens: 140, temperature: 0.25 });
    const tip = typeof result?.response === 'string' ? result.response.trim() : '';
    return tip ? reply({ tip }) : reply({ error: 'AI did not return a tip. Please try again.' }, 502);
  } catch { return reply({ error: 'AI help could not reply right now. Please try again shortly.' }, 503); }
}
