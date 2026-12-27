// FORMA 2.0.5.1 — tworzenie profilu podopiecznej BEZ konta logowania.
// Działa tylko dla zalogowanej trenerki, weryfikowanej w Supabase Auth i DB.
// Secret jest używany TYLKO na serwerze (Vercel Environment Variables).
const { randomUUID } = require('node:crypto');
const json=(res,status,body)=>res.status(status).json(body);
const uuid=s=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s||'');
async function readJson(r){const t=await r.text();try{return t?JSON.parse(t):null}catch{return null}}
module.exports=async function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST')return json(res,405,{error:'Dozwolony jest tylko POST.'});
  const base=(process.env.SUPABASE_URL||'').trim().replace(/\/$/,'');
  const anon=(process.env.SUPABASE_PUBLISHABLE_KEY||'').trim();
  const secret=(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();
  if(!base.startsWith('https://')||!anon||!secret)return json(res,503,{error:'Brak zmiennych SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY lub SUPABASE_SERVICE_ROLE_KEY w Vercel.'});
  const bearer=/^Bearer (.+)$/i.exec(req.headers.authorization||'')?.[1];
  if(!bearer)return json(res,401,{error:'Musisz być zalogowana jako trenerka.'});
  const body=typeof req.body==='string'?(()=>{try{return JSON.parse(req.body)}catch{return {}}})():(req.body||{});
  const name=String(body.full_name||'').trim().replace(/\s+/g,' ');
  if(name.length<2||name.length>150)return json(res,400,{error:'Podaj imię i nazwisko (2–150 znaków).'});
  const admin={apikey:secret,Authorization:'Bearer '+secret};
  try{
    const who=await fetch(base+'/auth/v1/user',{headers:{apikey:anon,Authorization:'Bearer '+bearer},signal:AbortSignal.timeout(10000)});
    if(!who.ok)return json(res,401,{error:'Sesja wygasła. Zaloguj się ponownie.'});
    const current=await readJson(who);
    if(!uuid(current?.id))return json(res,401,{error:'Nieprawidłowa sesja.'});
    const roleResp=await fetch(base+'/rest/v1/profiles?select=id,role&id=eq.'+encodeURIComponent(current.id),{headers:admin,signal:AbortSignal.timeout(10000)});
    if(!roleResp.ok)return json(res,502,{error:'Nie można zweryfikować roli konta trenerki.'});
    const roles=await readJson(roleResp);
    if(!Array.isArray(roles)||roles[0]?.role!=='trainer')return json(res,403,{error:'Tylko trenerka może dodawać podopieczne.'});
    const id=randomUUID();
    const add=await fetch(base+'/rest/v1/profiles?select=id,full_name,role,forma_access_status',{
      method:'POST',headers:{...admin,'Content-Type':'application/json',Prefer:'return=representation'},
      body:JSON.stringify({id,full_name:name,role:'client',trainer_id:current.id,forma_access_status:'draft',auth_owner_id:null}),
      signal:AbortSignal.timeout(12000)
    });
    const result=await readJson(add);
    if(!add.ok){
      const code=String(result?.code||'');
      const details=String(result?.message||'').slice(0,200);
      return json(res,502,{error:'Supabase odmówił zapisu profilu'+(code?' ('+code+')':'')+': '+details});
    }
    if(!Array.isArray(result)||result[0]?.id!==id)return json(res,502,{error:'Zapis mógł się udać, ale serwer nie potwierdził identyfikatora. Przed kolejną próbą sprawdź listę podopiecznych.'});
    return json(res,201,{id,full_name:name,forma_access_status:'draft'});
  }catch(err){return json(res,502,{error:'Błąd połączenia z Supabase: '+String(err?.message||'nieznany').slice(0,160)});}
};
