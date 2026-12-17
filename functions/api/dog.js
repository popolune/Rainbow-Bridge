// Cloudflare Pages Function: POST /api/dog
// 아이 사진을 받아 Gemini 이미지 모델로 '실사 전신 + 초록 배경' 이미지를 만들어 돌려줍니다.
// Pages 설정 > 환경 변수(비밀)에 GEMINI_API_KEY 를 넣어 주세요. (선택) GEMINI_IMAGE_MODEL 로 모델 변경 가능.

const PROMPT = `Create a new photorealistic photo of the EXACT same dog shown in the reference photo.
Keep its face, eyes, nose, ear shape, fur color, fur length, haircut and markings identical so the owner instantly recognizes it.
Full body, the whole dog visible from ears to paws and tail, standing on all four legs, facing the camera, slightly cute happy expression, centered, filling about 80% of the frame height.
Studio-quality natural lighting, sharp fur detail, real photograph look, not a painting, not a cartoon.
Background: one flat solid pure chroma-key green (#00FF00) everywhere, no floor, no shadow, no gradient, no props, no collar, no clothes, no text.`;

export async function onRequestPost({ request, env }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
  if (!env.GEMINI_API_KEY) return json({ error: 'GEMINI_API_KEY가 설정되지 않았어요.' }, 500);
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청이에요.' }, 400); }
  const { image, mime } = body || {};
  if (typeof image !== 'string' || image.length > 4_000_000) return json({ error: '사진이 너무 크거나 없어요.' }, 400);

  const model = env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mime || 'image/jpeg', data: image } }] }],
      generationConfig: { responseModalities: ['IMAGE'] }
    })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: data?.error?.message || `Gemini 오류 (${r.status})` }, 502);
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const img = parts.find(p => p.inlineData || p.inline_data);
  if (!img) return json({ error: '이미지를 만들지 못했어요. 다른 사진으로 해 주세요.' }, 502);
  const d = img.inlineData || img.inline_data;
  return json({ image: d.data, mime: d.mimeType || d.mime_type || 'image/png' });
}
