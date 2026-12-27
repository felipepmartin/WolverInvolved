/*
 * Local text vectors for meaning-based matching. The C3 app used a hosted 1536-dimension embedding model; Anthropic
 * has no embeddings endpoint, so this rebuild uses TF-IDF vectors over the club text, with light stemming and a small
 * concept dictionary so related words ("machine learning", "AI") land on the same terms. The scoring code above it
 * (profile vs. best sentence, min-max scaling) is unchanged from the original, so a hosted embedding model can be
 * swapped in by replacing `vectorize` and `similarity`.
 */

import crypto from 'node:crypto';

const STOP = new Set(
  ('a about above after again against all also am an and any are as at be because been before being below between ' +
    'both but by can could did do does doing down during each few for from further had has have having he her here ' +
    'hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other ' +
    'our ours out over own same she should so some such than that the their theirs them then there these they this ' +
    'those through to too under until up very was we were what when where which while who whom why will with would ' +
    'you your yours yourself club clubs student students member members michigan university umich um week weeks year ' +
    'years every one two new get like want looking love really interested interest interests me us join')
    .split(' '),
);

/** Phrases and words mapped to shared concept terms, so different wordings of the same idea match. */
const CONCEPTS = [
  [/\b(machine learning|deep learning|neural network|artificial intelligence|\bml\b|llms?|data science|nlp)\b/g, ' ai '],
  [/\b(software|coding|programming|developer|developers|engineering projects|web apps?|mobile apps?|hackathons?|react|python|javascript)\b/g, ' software '],
  [/\b(startup|startups|entrepreneur\w*|founders?|venture\w*)\b/g, ' startups '],
  [/\b(invest\w*|stock\w*|equity|portfolio|valuation|financial model\w*|finance|banking|markets?)\b/g, ' finance '],
  [/\b(consult\w*|case interviews?|case competitions?|strategy|clients?)\b/g, ' consulting '],
  [/\b(sustainab\w*|climate|environment\w*|clean energy|renewable\w*|green)\b/g, ' sustainability '],
  [/\b(nonprofits?|non-profits?|social impact|volunteer\w*|community service|underserved|equity)\b/g, ' impact '],
  [/\b(music|band|orchestra|choir|a cappella|singing|perform\w*|theat\w*|dance)\b/g, ' arts '],
  [/\b(health|medic\w*|pre-med|premed|clinical|public health|hospital\w*|patients?)\b/g, ' health '],
  [/\b(robot\w*|hardware|mechanical|cad|build\w*|fabricat\w*|rockets?|vehicles?|solar car)\b/g, ' hardware '],
  [/\b(product management|product managers?|\bpm\b|product sense|user research|ux|design thinking)\b/g, ' product '],
  [/\b(marketing|brand\w*|social media|advertis\w*)\b/g, ' marketing '],
  [/\b(policy|government|politic\w*|advocacy|law|legal)\b/g, ' policy '],
  [/\b(women in|female founders?|gender)\b/g, ' women '],
];

function stem(w) {
  if (w.length <= 4) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 6) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('es') && w.length > 5) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokens(text) {
  let t = ` ${String(text || '').toLowerCase()} `;
  const extra = [];
  for (const [re, concept] of CONCEPTS) {
    const hits = t.match(re);
    if (hits) for (let i = 0; i < hits.length; i += 1) extra.push(concept.trim());
  }
  t = t.replace(/[^a-z0-9&+ ]+/g, ' ');
  const words = t
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
  // Concept terms count double: they carry the meaning the dictionary recognized.
  return words.concat(extra, extra);
}

/** A sparse unit vector (Map term -> weight) for `text`, using `idf` (Map term -> idf). */
export function vectorize(text, idf, defaultIdf) {
  const tf = new Map();
  for (const w of tokens(text)) tf.set(w, (tf.get(w) || 0) + 1);
  const vec = new Map();
  let norm = 0;
  for (const [w, n] of tf) {
    const weight = (1 + Math.log(n)) * (idf.get(w) ?? defaultIdf);
    vec.set(w, weight);
    norm += weight * weight;
  }
  norm = Math.sqrt(norm) || 1;
  for (const [w, v] of vec) vec.set(w, v / norm);
  return vec;
}

export function similarity(a, b) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let s = 0;
  for (const [w, v] of small) {
    const o = large.get(w);
    if (o) s += v * o;
  }
  return s;
}

// ---------- The club index (Club.TextEmbedding equivalent) ----------

const MIN_SENTENCE_WORDS = 5;

export function sentences(text) {
  return String(text || '')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/).length >= MIN_SENTENCE_WORDS);
}

export function clubProfileText(c) {
  const parts = [c.name || ''];
  for (const [label, tags] of [
    ['Club type', c.clubTypes],
    ['Themes', c.themes],
    ['Genres', c.genres],
    ['University of Michigan school affiliation', c.schoolAffiliations],
  ]) {
    if (tags && tags.length) parts.push(`${label}: ${tags.join(', ')}.`);
  }
  parts.push(c.synopsis || '');
  return parts.filter(Boolean).join('\n');
}

let cache = { hash: null, index: null };

/**
 * Every club's vectors: { idf, defaultIdf, clubs: Map clubId -> [{chunkIndex, content, vec}] }. Rebuilt only when a
 * club's name, description, or tags change (like Club.refreshEmbeddings).
 */
export function clubIndex(clubs) {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(clubs.map((c) => [c.id, c.name, c.synopsis, c.clubTypes, c.themes, c.genres, c.schoolAffiliations])))
    .digest('hex');
  if (cache.hash === hash) return cache.index;

  const chunks = [];
  for (const c of clubs) {
    [clubProfileText(c), ...sentences(c.synopsis)].forEach((content, chunkIndex) => chunks.push({ clubId: c.id, chunkIndex, content }));
  }
  const df = new Map();
  for (const ch of chunks) for (const w of new Set(tokens(ch.content))) df.set(w, (df.get(w) || 0) + 1);
  const n = chunks.length || 1;
  const idf = new Map([...df].map(([w, d]) => [w, Math.log((n + 1) / (d + 1)) + 1]));
  const defaultIdf = Math.log(n + 1) + 1;
  const byClub = new Map();
  for (const ch of chunks) {
    if (!byClub.has(ch.clubId)) byClub.set(ch.clubId, []);
    byClub.get(ch.clubId).push({ chunkIndex: ch.chunkIndex, content: ch.content, vec: vectorize(ch.content, idf, defaultIdf) });
  }
  cache = { hash, index: { idf, defaultIdf, clubs: byClub } };
  return cache.index;
}

export function embedWith(index, text) {
  return vectorize(text, index.idf, index.defaultIdf);
}
