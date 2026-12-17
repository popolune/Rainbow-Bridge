// Cloudflare Pages Function: /api/dogs  — 모두의 '우리 아이들' 목록 (Cloudflare KV, 무료 한도 안에서 동작)
// Pages 설정 > 바인딩 > KV 네임스페이스: 변수 이름 DOGS 로 연결해 주세요.
// (선택) 변수 및 비밀에 ADMIN_KEY 를 넣으면, 사이트 주소 뒤에 #admin=그키 로 한 번 들어가 아무 아이나 목록에서 지울 수 있어요.

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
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
  const tk = await env.DOGS.get('tk:' + id);
  const admin = env.ADMIN_KEY && b.admin === env.ADMIN_KEY;
  if (!admin && !(tk && b.token === tk)) return J({ error: '등록한 사람만 지울 수 있어요.' }, 403);
  await Promise.all(['dog:', 'th:', 'tk:'].map(p => env.DOGS.delete(p + id)));
  const idx = await readIndex(env);
  await env.DOGS.put('index', JSON.stringify(idx.filter(d => d.id !== id)));
  return J({ ok: true });
}
