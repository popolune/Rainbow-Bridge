// Cloudflare Pages Function: /api/dogs  — 모두의 '우리 아이들' 목록 (Cloudflare KV, 무료 한도 안에서 동작)
// Pages 설정 > 바인딩 > KV 네임스페이스: 변수 이름 DOGS 로 연결해 주세요.
// (선택) 변수 및 비밀에 ADMIN_KEY 를 넣으면, 사이트 주소 뒤에 #admin=그키 로 한 번 들어가 아무 아이나 목록에서 지울 수 있어요.

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const okWav = (u, max) => typeof u === 'string' && /^data:audio\/wav;base64,[A-Za-z0-9+/=]+$/.test(u) && u.length <= max;
const okImg = (u, max) => typeof u === 'string' && /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/.test(u) && u.length <= max;

// 목록은 'index' 키 하나에 모아 둠 (list 조회는 하루 1,000회 한도라 아끼기 위해)
async function readIndex(env) {
  const v = await env.DOGS.get('index', 'json');
  if (Array.isArray(v)) return v;
  const out = []; let cursor;
  do {
    const r = await env.DOGS.list({ prefix: 'dog:', cursor });
    for (const k of r.keys) if (k.metadata) out.push({ id: k.name.slice(4), ...k.metadata });
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor && out.length < 5000);
  out.sort((a, b) => (b.t || 0) - (a.t || 0));
  await env.DOGS.put('index', JSON.stringify(out));
  return out;
}

function imgResponse(dataUrl) {
  const [head, b64] = dataUrl.split(',');
  const type = head.slice(5, head.indexOf(';'));
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' } });
}

export async function onRequestGet({ request, env }) {
  if (!env.DOGS) return J({ error: 'KV(DOGS)가 연결되지 않았어요.' }, 500);
  const q = new URL(request.url).searchParams;
  const voices = q.get('voices'), voice = q.get('voice');
  if (voices) return J((await env.DOGS.get('vi:' + voices, 'json')) || []);
  if (voice) {
    const v = await env.DOGS.get('v:' + voice);
    return v ? imgResponse(v) : new Response('not found', { status: 404 });
  }
  const img = q.get('img'), th = q.get('th');
  if (img || th) {
    const v = await env.DOGS.get((img ? 'dog:' : 'th:') + (img || th));
    return v ? imgResponse(v) : new Response('not found', { status: 404 });
  }
  return J(await readIndex(env));
}

export async function onRequestPost({ request, env }) {
  if (!env.DOGS) return J({ error: 'KV(DOGS)가 연결되지 않았어요.' }, 500);
  let b; try { b = await request.json(); } catch { return J({ error: '잘못된 요청이에요.' }, 400); }
  if (b.voiceFor) return addVoice(env, b);
  const name = clean(b.name, 12), dates = clean(b.dates, 30);
  const w = Math.round(+b.w), h = Math.round(+b.h);
  if (!name) return J({ error: '이름이 필요해요.' }, 400);
  if (!okImg(b.img, 700000) || !okImg(b.thumb, 40000)) return J({ error: '이미지가 너무 크거나 형식이 맞지 않아요.' }, 400);
  if (!(w > 0 && w <= 2000 && h > 0 && h <= 2000)) return J({ error: '크기 정보가 잘못됐어요.' }, 400);
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const token = crypto.randomUUID();
  await env.DOGS.put('th:' + id, b.thumb);
  await env.DOGS.put('tk:' + id, token);
  const meta = { name, dates, w, h, t: Date.now() };
  await env.DOGS.put('dog:' + id, b.img, { metadata: meta });
  const idx = await readIndex(env);
  if (!idx.some(d => d.id === id)) { idx.unshift({ id, ...meta }); await env.DOGS.put('index', JSON.stringify(idx)); }
  return J({ id, token, name, dates, w, h });
}

export async function onRequestDelete({ request, env }) {
  if (!env.DOGS) return J({ error: 'KV(DOGS)가 연결되지 않았어요.' }, 500);
  let b; try { b = await request.json(); } catch { return J({ error: '잘못된 요청이에요.' }, 400); }
  const id = clean(b.id, 40);
  if (!(await canEdit(env, id, b))) return J({ error: '등록한 사람만 지울 수 있어요.' }, 403);
  if (b.voice) {
    const vid = clean(b.voice, 60), list = ((await env.DOGS.get('vi:' + id, 'json')) || []).filter(v => v !== vid);
    await env.DOGS.delete('v:' + vid); await env.DOGS.put('vi:' + id, JSON.stringify(list));
    return J({ ok: true, voices: list });
  }
  const vs = (await env.DOGS.get('vi:' + id, 'json')) || [];
  await Promise.all([...['dog:', 'th:', 'tk:', 'vi:'].map(p => env.DOGS.delete(p + id)), ...vs.map(v => env.DOGS.delete('v:' + v))]);
  const idx = await readIndex(env);
  await env.DOGS.put('index', JSON.stringify(idx.filter(d => d.id !== id)));
  return J({ ok: true });
}

async function canEdit(env, id, b) {
  const tk = await env.DOGS.get('tk:' + id);
  return !!((env.ADMIN_KEY && b.admin === env.ADMIN_KEY) || (tk && b.token === tk));
}

// 목소리: 아이를 등록한 사람만 올릴 수 있고, 꺼내 둔 모든 사람에게 들려요 (아이당 최대 12개)
async function addVoice(env, b) {
  const id = clean(b.voiceFor, 40);
  if (!(await canEdit(env, id, b))) return J({ error: '등록한 사람만 목소리를 올릴 수 있어요.' }, 403);
  if (!okWav(b.audio, 400000)) return J({ error: '소리 파일이 너무 크거나 형식이 맞지 않아요.' }, 400);
  const list = (await env.DOGS.get('vi:' + id, 'json')) || [];
  if (list.length >= 12) return J({ error: '목소리는 12개까지 넣을 수 있어요.' }, 400);
  const vid = id + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 10);
  await env.DOGS.put('v:' + vid, b.audio);
  list.push(vid); await env.DOGS.put('vi:' + id, JSON.stringify(list));
  return J({ ok: true, voice: vid, voices: list });
}
