// Optional AI helper. Off unless AI_API_KEY is set. Uses an OpenAI-compatible
// Chat Completions endpoint, so it works with OpenAI, OpenRouter, Groq, etc.
//   AI_API_KEY   (required to enable)
//   AI_BASE_URL  (default https://api.openai.com/v1)
//   AI_MODEL     (default gpt-4o-mini)
const KEY = () => process.env.AI_API_KEY || '';
const BASE = () => (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const MODEL = () => process.env.AI_MODEL || 'gpt-4o-mini';
const configured = () => !!KEY();

async function complete(system, user, { json = false, maxTokens = 500 } = {}) {
  if (!configured()) throw new Error('AI is not configured on this server.');
  const res = await fetch(`${BASE()}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY()}` },
    body: JSON.stringify({
      model: MODEL(),
      temperature: 0.6,
      max_tokens: maxTokens,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (!res.ok) {
    let detail = '';
    try { const t = await res.text(); try { const j = JSON.parse(t); detail = j.error?.message || j.message || ''; } catch { detail = t.slice(0, 160); } } catch {}
    if (res.status === 404) detail = detail || 'Not found — check AI_BASE_URL ends in the API path (e.g. .../openai/v1) and that AI_MODEL is a valid model id.';
    throw new Error(`AI request failed (${res.status})${detail ? ': ' + detail : ''}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

// One short, specific opening line for a cold email to this business.
async function personalizeLine({ business, settings }) {
  const sys = 'You write a single short, warm opening sentence for a B2B cold email. '
    + 'Be specific to the business and plausible; never invent facts, awards or figures. '
    + 'No greeting, no sign-off, no quotes — just one sentence under 25 words.';
  const user = `Business: ${business.name}`
    + (business.category ? `\nType: ${business.category}` : '')
    + (business.city || business.state ? `\nLocation: ${[business.city, business.state].filter(Boolean).join(', ')}` : '')
    + `\nWhat I offer: ${settings.offer || 'a service that could help them'}`
    + (settings.site_summary ? `\nAbout my business (from my website): ${settings.site_summary}` : '')
    + (settings.ai_instructions ? `\nExtra guidance: ${settings.ai_instructions}` : '');
  const line = await complete(sys, user, { maxTokens: 80 });
  return line.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
}

// 3–5 ideal-customer profiles with fit scores, from the user's offer/website.
async function suggestICP({ settings }) {
  if (!settings.offer && !settings.site_summary) {
    throw new Error('Add your offer (or click “Learn my niche from my website”) in Settings first.');
  }
  const sys = 'You are a B2B go-to-market analyst. Given what a business sells, propose ideal customer '
    + 'profiles to cold-email. Return STRICT JSON: {"icps":[{"label","why","fit","query","categories"}]}. '
    + '"fit" is 0-100 (how strong a fit). "query" is a short business-search phrase like "hotels in Lagos, Nigeria". '
    + '"categories" is an array from: hotel, restaurant, event_centre, government, school, health, office, retail, small_business, religious, estate. '
    + '3 to 5 items, best fit first. No prose outside the JSON.';
  const user = `What I offer: ${settings.offer || '(not specified)'}`
    + (settings.site_summary ? `\nAbout my business (from my website): ${settings.site_summary}` : '')
    + (settings.website ? `\nWebsite: ${settings.website}` : '')
    + (settings.sender_name ? `\nBusiness: ${settings.sender_name}` : '')
    + '\n\nReturn ONLY the JSON object, no markdown fences and no other text.';
  const raw = await complete(sys, user, { maxTokens: 1000 });
  const parsed = extractJson(raw);
  if (!parsed) throw new Error('AI returned an unreadable response — try again.');
  // The list may be a bare array, under a known key, or under some other key.
  let list = Array.isArray(parsed) ? parsed
    : (parsed.icps || parsed.ICPs || parsed.profiles || parsed.segments || parsed.results || parsed.data);
  if (!Array.isArray(list)) list = Object.values(parsed).find(v => Array.isArray(v));
  list = Array.isArray(list) ? list : [];
  const arr = (v) => Array.isArray(v) ? v : (v ? [v] : []);
  const out = list.map(i => ({
    label: String(i.label || i.name || i.title || i.profile || i.segment || i.industry || '').slice(0, 80),
    why: String(i.why || i.reason || i.rationale || i.description || i.notes || '').slice(0, 240),
    fit: Math.max(0, Math.min(100, Math.round(Number(i.fit ?? i.score ?? i.fit_score ?? i.match ?? 0)) || 0)),
    query: String(i.query || i.search || i.search_query || i.q || '').slice(0, 120),
    categories: arr(i.categories || i.category).slice(0, 6),
  })).filter(i => i.label).slice(0, 5);
  if (!out.length) {
    console.error('ICP parse yielded nothing. Raw:', raw.slice(0, 400));
    throw new Error('The AI gave no usable suggestions — try again, or add more detail to your offer. (got: ' + raw.replace(/\s+/g, ' ').slice(0, 140) + '…)');
  }
  return out;
}

// Pull a JSON value out of a model response, tolerating code fences / stray prose.
function extractJson(s) {
  if (!s) return null;
  s = s.replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(s); } catch {}
  const o1 = s.indexOf('{'), o2 = s.lastIndexOf('}');
  if (o1 >= 0 && o2 > o1) { try { return JSON.parse(s.slice(o1, o2 + 1)); } catch {} }
  const a1 = s.indexOf('['), a2 = s.lastIndexOf(']');
  if (a1 >= 0 && a2 > a1) { try { return JSON.parse(s.slice(a1, a2 + 1)); } catch {} }
  return null;
}

// Fetch a website and return its readable text (tags stripped), for "learn my niche".
async function fetchSiteText(url) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let host = '';
  try { host = new URL(url).hostname; } catch { throw new Error('That does not look like a valid website address.'); }
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/i.test(host)) throw new Error('That address is not allowed.');
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 12000);
  let res;
  try { res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'NudgeLabBot/1.0 (+website summary)' } }); }
  catch { throw new Error("Couldn't reach that website — check the address."); }
  finally { clearTimeout(to); }
  if (!res.ok) throw new Error(`Couldn't read that website (${res.status}).`);
  const html = await res.text();
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, 6000);
}

// Read the user's website and write a short niche profile for personalization/ICP.
async function learnSite(url) {
  const text = await fetchSiteText(url);
  if (text.length < 40) throw new Error('That page had almost no readable text to learn from.');
  const sys = 'Summarize a business from its website text, for use in cold-email personalization. '
    + 'In 2-3 plain sentences: what they sell, who their ideal customers are, and their tone of voice. No preamble.';
  return (await complete(sys, text, { maxTokens: 220 })).trim();
}

const info = () => ({ configured: configured(), base: BASE(), model: MODEL() });

// List the model IDs this key can actually use (for the Settings "Test AI" check)
async function listModels() {
  if (!configured()) throw new Error('AI is not configured.');
  const res = await fetch(`${BASE()}/models`, { headers: { Authorization: `Bearer ${KEY()}` } });
  if (!res.ok) {
    let d = ''; try { const t = await res.text(); try { d = JSON.parse(t).error?.message || ''; } catch { d = t.slice(0, 160); } } catch {}
    if (res.status === 404) d = d || 'Not found — check AI_BASE_URL ends in the API path, e.g. …/openai/v1.';
    throw new Error(`Couldn't list models (${res.status})${d ? ': ' + d : ''}`);
  }
  const data = await res.json();
  return (data.data || data.models || []).map(m => m.id || m).filter(Boolean);
}

module.exports = { configured, complete, personalizeLine, suggestICP, learnSite, info, listModels };
