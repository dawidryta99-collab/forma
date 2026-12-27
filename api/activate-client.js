// FORMA 2.0.5 — zaproszenie do ISTNIEJĄCEGO profilu offline.
// Backend only: SUPABASE_SERVICE_ROLE_KEY is a Vercel secret, never in index.html.
const SITE_URL = 'https://forma-red-kappa.vercel.app';
const json = (res, code, body) => res.status(code).json(body);
async function readJson(response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}
const uuid = (id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return json(res, 405, { error: 'Dozwolony jest tylko POST.' });
  const base = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const anon = process.env.SUPABASE_PUBLISHABLE_KEY || '';
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!base || !anon || !secret || !base.startsWith('https://'))
    return json(res, 503, { error: 'Brak SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY lub SUPABASE_SERVICE_ROLE_KEY na Vercel.' });
  const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!bearer) return json(res, 401, { error: 'Zaloguj się jako trenerka.' });
  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return {}; } })() : (req.body || {});
  const draft_id = String(body.draft_id || '');
  const email = String(body.email || '').trim().toLowerCase();
  if (!uuid(draft_id) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return json(res, 400, { error: 'Wybierz profil podopiecznej i podaj prawidłowy e-mail.' });
  const adminHeaders = { apikey: secret, Authorization: 'Bearer ' + secret };
  try {
    // Verify token with Auth, independently check current trainer role from DB.
    const who = await fetch(base + '/auth/v1/user', {
      headers: { apikey: anon, Authorization: 'Bearer ' + bearer }, signal: AbortSignal.timeout(10000)
    });
    if (!who.ok) return json(res, 401, { error: 'Sesja wygasła. Zaloguj się ponownie.' });
    const current = await readJson(who);
    if (!uuid(current.id)) return json(res, 401, { error: 'Nieprawidłowa sesja.' });
    const roleResp = await fetch(base + '/rest/v1/profiles?select=role&id=eq.' + encodeURIComponent(current.id), {
      headers: adminHeaders, signal: AbortSignal.timeout(10000)
    });
    if (!roleResp.ok) return json(res, 502, { error: 'Nie udało się potwierdzić roli.' });
    const roles = await readJson(roleResp);
    if (!Array.isArray(roles) || roles[0]?.role !== 'trainer')
      return json(res, 403, { error: 'Tylko trenerka może zaprosić podopieczną.' });
    const profileResp = await fetch(base + '/rest/v1/profiles?select=id,role,full_name,forma_access_status,auth_owner_id&id=eq.' + encodeURIComponent(draft_id), {
      headers: adminHeaders, signal: AbortSignal.timeout(10000)
    });
    if (!profileResp.ok) return json(res, 502, { error: 'Nie udało się sprawdzić profilu podopiecznej.' });
    const profiles = await readJson(profileResp);
    const p = Array.isArray(profiles) ? profiles[0] : null;
    if (!p || p.role !== 'client' || p.forma_access_status !== 'draft' || p.auth_owner_id)
      return json(res, 409, { error: 'Ta podopieczna ma już konto lub zaproszenie.' });

    // Supabase invite creates a new, unconfirmed Auth user and sends invitation.
    // Never use the invited email to silently attach an unrelated existing account.
    const site = process.env.FORMA_SITE_URL || SITE_URL;
    const inviteResp = await fetch(base + '/auth/v1/invite?redirect_to=' + encodeURIComponent(site), {
      method: 'POST', headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, data: { full_name: p.full_name } }),
      signal: AbortSignal.timeout(15000)
    });
    const inviteData = await readJson(inviteResp);
    if (!inviteResp.ok) {
      const reason = String(inviteData.msg || inviteData.message || inviteData.error_description || '').slice(0, 180);
      return json(res, inviteResp.status === 429 ? 429 : 409, {
        error: inviteResp.status === 429
          ? 'Supabase ograniczył wysyłkę e-maili. Spróbuj później.'
          : 'Nie można wysłać zaproszenia. Ten e-mail może być już zarejestrowany. ' + reason
      });
    }
    const auth_id = inviteData.id || inviteData.user?.id;
    if (!uuid(auth_id))
      return json(res, 502, { error: 'Zaproszenie mogło zostać wysłane, ale nie otrzymano ID Auth. Nie ponawiaj bez sprawdzenia Supabase Auth.' });

    // Atomic, server-only rekey + FK cascades, so workouts/history stay attached.
    const rpcResp = await fetch(base + '/rest/v1/rpc/forma23_attach_auth_user', {
      method: 'POST', headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_draft_id: draft_id, p_auth_id: auth_id, p_email: email }),
      signal: AbortSignal.timeout(20000)
    });
    if (!rpcResp.ok) {
      const info = await readJson(rpcResp);
      return json(res, 502, { error: 'Zaproszenie wysłano, ale nie udało się powiązać konta z historią treningów. Nie wysyłaj kolejnego zaproszenia! Sprawdź Supabase i skontaktuj się z administratorem. ' + String(info.message || info.code || '').slice(0, 200) });
    }
    return json(res, 200, { id: auth_id, email, invited: true });
  } catch (_) {
    return json(res, 502, { error: 'Błąd połączenia z Supabase. Sprawdź konfigurację i logi Vercel.' });
  }
};
