// noSum — background.js  (service worker, Manifest V3)

// ─── Context Menus ────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "nosum-selection", title: "✦ Summarize selected text", contexts: ["selection"] });
  chrome.contextMenus.create({ id: "nosum-page",      title: "✦ Summarize this page",    contexts: ["page"] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "nosum-selection")
    chrome.tabs.sendMessage(tab.id, { action: "summarizeSelection", text: info.selectionText });
  else if (info.menuItemId === "nosum-page")
    chrome.tabs.sendMessage(tab.id, { action: "summarizePage" });
});

// ─── Message Handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "summarize") {
    try {
      const result = summarize(request.text, request.mode || "auto");
      sendResponse({ success: true, data: result });
    } catch (e) {
      sendResponse({ success: false, error: e.message });
    }
    return true;
  }
});

// =============================================================================
//  MAIN ENTRY POINT
//  mode: "brief" | "detailed" | "auto"
// =============================================================================

function summarize(rawText, mode = "auto") {
  const text  = cleanText(rawText);
  const wc    = text.split(/\s+/).filter(Boolean).length;
  const sents = splitSentences(text);
  const kws   = extractKeywords(text, 12);

  if (sents.length === 0) throw new Error("No readable sentences found in this text.");

  // Reading time (200 wpm average)
  const readingMins = Math.max(1, Math.round(wc / 200));

  let bullets;

  if (sents.length <= 3) {
    bullets = handleVeryShort(sents);
  } else if (sents.length <= 8) {
    bullets = handleMedium(sents, text, mode);
  } else {
    bullets = handleLong(sents, text, mode, wc);
  }

  bullets = bullets.filter(b => b && b.trim().length > 20);

  return { bullets, keywords: kws, wordCount: wc, readingMins, sentenceCount: sents.length };
}

// =============================================================================
//  PATH A — very short (1–3 sentences)
//  Split into clauses so we never just echo the input back.
// =============================================================================

function handleVeryShort(sents) {
  const out = [];
  for (const s of sents) {
    const clauses = extractClauses(s);
    out.push(...clauses.map(c => finish(c)));
  }
  // Deduplicate near-identical bullets
  return dedupe(out);
}

function extractClauses(sentence) {
  const parts = sentence
    .split(/(?:;\s*|,\s*(?:which|who|where|when)\s+|\s+—\s+|\s+–\s+|,\s*(?:but|while|whereas|although|though|because|since)\s+)/i)
    .map(p => p.replace(/^(and|or)\s+/i, "").trim())
    .filter(p => p.split(/\s+/).length >= 5);
  return parts.length > 1 ? parts : [sentence];
}

// =============================================================================
//  PATH B — medium (4–8 sentences)
//  Score by TF-IDF, keep top portion, no redundancy.
// =============================================================================

function handleMedium(sents, text, mode) {
  const ratio = mode === "brief" ? 0.45 : mode === "detailed" ? 0.75 : 0.6;
  const keep  = Math.max(2, Math.ceil(sents.length * ratio));
  const scores = scoreByTFIDF(sents, text);
  const top = scores
    .sort((a, b) => b.score - a.score)
    .slice(0, keep)
    .sort((a, b) => a.i - b.i);
  return dedupe(top.map(x => finish(x.s)));
}

// =============================================================================
//  PATH C — long (9+ sentences)
//  LexRank + MMR diversity re-ranking.
//  Scales bullet count with document length and chosen mode.
// =============================================================================

function handleLong(sents, text, mode, wc) {
  // Base target: logarithmic — long articles get more bullets but not linearly
  let base = Math.round(2.8 * Math.log10(sents.length + 1) + 1.5);
  if (mode === "brief")    base = Math.max(3, Math.floor(base * 0.65));
  if (mode === "detailed") base = Math.min(12, Math.ceil(base * 1.4));
  const target = Math.min(10, Math.max(3, base));

  // Build TF-IDF vectors
  const tf   = buildTF(text);
  const idf  = buildIDF(sents);
  const vecs = sents.map(s => buildVec(s, tf, idf));
  const n    = sents.length;

  // Similarity matrix + LexRank
  const sim      = buildSimMatrix(vecs, n);
  const lexScores = lexRank(sim, n);

  // Combine LexRank with TF-IDF score for robustness
  const tfidfScores = scoreByTFIDF(sents, text);
  const tfidfMap = {};
  tfidfScores.forEach(x => { tfidfMap[x.i] = x.score; });

  const combined = sents.map((s, i) => ({
    s, i,
    score: 0.65 * lexScores[i] + 0.35 * (tfidfMap[i] || 0)
  }));

  // Apply position + length weights
  combined.forEach(x => {
    x.score *= posWeight(x.i, n) * lenWeight(x.s);
  });

  // MMR selection — diversity re-ranking
  const lambda   = 0.7;
  const selected = [];
  const pool     = [...combined];

  while (selected.length < target && pool.length > 0) {
    let bestIdx = 0, bestMMR = -Infinity;
    for (let r = 0; r < pool.length; r++) {
      const cand = pool[r];
      const maxSim = selected.length === 0 ? 0
        : Math.max(...selected.map(sel => sim[cand.i][sel.i]));
      const mmr = lambda * cand.score - (1 - lambda) * maxSim;
      if (mmr > bestMMR) { bestMMR = mmr; bestIdx = r; }
    }
    selected.push(pool[bestIdx]);
    pool.splice(bestIdx, 1);
  }

  // Restore document order
  const bullets = selected
    .sort((a, b) => a.i - b.i)
    .map(x => finish(x.s));

  return dedupe(bullets);
}

// =============================================================================
//  LEXRANK
// =============================================================================

function buildSimMatrix(vecs, n) {
  const sim = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = cosineSim(vecs[i], vecs[j]);
      sim[i][j] = s; sim[j][i] = s;
    }
  return sim;
}

function lexRank(sim, n, d = 0.85, iters = 30) {
  let scores = new Float32Array(n).fill(1 / n);
  for (let it = 0; it < iters; it++) {
    const next = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let rank = (1 - d) / n;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        let rowSum = 0;
        for (let k = 0; k < n; k++) rowSum += sim[j][k];
        if (rowSum > 0) rank += d * (sim[j][i] / rowSum) * scores[j];
      }
      next[i] = rank;
    }
    scores = next;
  }
  return Array.from(scores);
}

// =============================================================================
//  SCORING HELPERS
// =============================================================================

function scoreByTFIDF(sents, text) {
  const tf    = buildTF(text);
  const idf   = buildIDF(sents);
  const total = Object.values(tf).reduce((a, b) => a + b, 1);
  return sents.map((s, i) => {
    const ws    = tokenize(s);
    const score = ws.reduce((a, w) => a + (tf[w] || 0) * (idf[w] || 1), 0)
                  / (ws.length || 1) / total;
    return { s, i, score };
  });
}

// Gentle position weighting — only slightly favours opening sentences
function posWeight(i, n) {
  if (i === 0) return 1.25;
  if (i === 1) return 1.1;
  if (i <= 3)  return 1.05;
  return 1.0;
}

// Ideal sentence: 10–50 words
function lenWeight(s) {
  const wc = s.split(/\s+/).length;
  if (wc < 5)  return 0.3;
  if (wc < 9)  return 0.75;
  if (wc <= 50) return 1.0;
  if (wc <= 70) return 0.85;
  return 0.65;
}

// =============================================================================
//  DEDUPLICATION
//  Remove bullets that are >70% lexically similar to an earlier one.
// =============================================================================

function dedupe(bullets) {
  const kept = [];
  for (const b of bullets) {
    const bToks = new Set(tokenize(b));
    const isDupe = kept.some(k => {
      const kToks = new Set(tokenize(k));
      const intersection = [...bToks].filter(t => kToks.has(t)).length;
      const union = new Set([...bToks, ...kToks]).size;
      return union > 0 && intersection / union > 0.7;
    });
    if (!isDupe) kept.push(b);
  }
  return kept;
}

// =============================================================================
//  TEXT CLEANING
//  Conservative — only remove things we're sure add no value.
// =============================================================================

function cleanText(raw) {
  return raw
    .replace(/https?:\/\/[^\s]+/g, " ")          // URLs
    .replace(/\[\d+\]/g, "")                      // Wiki footnote refs [1]
    .replace(/\[citation needed\]/gi, "")
    .replace(/\[edit\]/gi, "")
    .replace(/\[note \d+\]/gi, "")
    // Drop lines that are PURELY numeric/symbolic (page numbers, list bullets, horizontal rules)
    .replace(/^[\s\d.•·▪▸\-*=#|[\]_~^]+$/gm, "")
    // Collapse repeated whitespace but preserve paragraph breaks
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

// =============================================================================
//  SENTENCE SPLITTER
//  Careful abbreviation protection; accepts 5–120 word sentences.
// =============================================================================

function splitSentences(text) {
  // Protect abbreviations
  const ABBREVS = /\b(Mr|Mrs|Ms|Dr|Prof|Rev|Sr|Jr|Sgt|Cpl|Pvt|Lt|Capt|Maj|Col|Brig|Gen|Adm|Sen|Rep|Gov|Pres|vs|etc|Inc|Ltd|Corp|Co|St|Ave|Blvd|Rd|Dept|Approx|Est|Fig|Govt|Misc|Ref|Vol|Nos|pp|ibid|op|cit|al|et|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|U\.S|U\.K|E\.U|i\.e|e\.g|cf|viz|approx|dept|est|fig|govt|info|misc|ref|vol)\./gi;
  let safe = text.replace(ABBREVS, m => m.slice(0, -1) + "\x01");
  // Single uppercase initials: J. K. Rowling
  safe = safe.replace(/\b([A-Z])\./g, "$1\x01");
  // Decimal numbers: 3.14
  safe = safe.replace(/(\d)\.(\d)/g, "$1\x02$2");

  // Split on sentence boundaries
  const parts = safe.split(/(?<=[.!?]["'\u201D\u2019\)]?)\s{1,4}(?=[A-Z\u201C\u2018"'\(])/);

  return parts
    .map(s => s.replace(/\x01/g, ".").replace(/\x02/g, ".").replace(/\s+/g, " ").trim())
    .filter(s => {
      const wc = s.split(/\s+/).filter(Boolean).length;
      if (wc < 5 || wc > 120) return false;
      if (!/[a-zA-Z]{3,}/.test(s)) return false;
      // Drop navigation / metadata lines
      if (/^(see also|references|external links|further reading|contents|table of contents|edit source|jump to navigation|jump to search|retrieved|archived|wayback machine|categories:|category:|this (article|page)|click here|subscribe|sign up|log in|cookie|privacy policy|terms of)/i.test(s)) return false;
      return true;
    });
}

// =============================================================================
//  SENTENCE FINISHING
// =============================================================================

// Remove only meaningless discourse connectors at the very start
// (NOT "In contrast", "Unlike", "Despite" — those carry real meaning)
const FILLER_OPENER = /^(Moreover|Furthermore|Additionally|In addition|That said|Having said that|With that said|It should be noted that|It is worth noting that|It is important to note that|Note that|Notably|Interestingly|Importantly|To summarize|To sum up|In summary|In conclusion|All in all|Overall|Generally speaking|Broadly speaking),?\s+/i;

function finish(s) {
  if (!s) return "";
  s = s.trim();
  s = s.replace(FILLER_OPENER, "");
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (!/[.!?]$/.test(s)) s += ".";
  return s.trim();
}

// =============================================================================
//  TF-IDF + KEYWORD EXTRACTION WITH BIGRAMS
// =============================================================================

function buildTF(text) {
  const tf = {};
  const toks = tokenize(text);
  for (const w of toks) tf[w] = (tf[w] || 0) + 1;
  // Add bigrams for better keyphrase detection
  for (let i = 0; i < toks.length - 1; i++) {
    const bg = toks[i] + "_" + toks[i+1];
    tf[bg] = (tf[bg] || 0) + 1;
  }
  return tf;
}

function buildIDF(sentences) {
  const df = {}, N = sentences.length;
  for (const s of sentences) {
    const toks = tokenize(s);
    const uniq = new Set(toks);
    // Also bigrams
    for (let i = 0; i < toks.length - 1; i++) uniq.add(toks[i] + "_" + toks[i+1]);
    for (const w of uniq) df[w] = (df[w] || 0) + 1;
  }
  const idf = {};
  for (const [w, c] of Object.entries(df)) idf[w] = Math.log((N + 1) / (c + 1)) + 1;
  return idf;
}

function buildVec(sentence, tf, idf) {
  const vec = {};
  const toks = tokenize(sentence);
  for (const w of toks) vec[w] = (tf[w] || 1) * (idf[w] || 1);
  for (let i = 0; i < toks.length - 1; i++) {
    const bg = toks[i] + "_" + toks[i+1];
    vec[bg] = (tf[bg] || 1) * (idf[bg] || 1);
  }
  return vec;
}

function cosineSim(a, b) {
  let dot = 0, mA = 0, mB = 0;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const va = a[k] || 0, vb = b[k] || 0;
    dot += va * vb; mA += va * va; mB += vb * vb;
  }
  const denom = Math.sqrt(mA) * Math.sqrt(mB);
  return denom > 0 ? dot / denom : 0;
}

function extractKeywords(text, topN) {
  const sents = splitSentences(text);
  const tf    = buildTF(text);
  if (sents.length < 2) {
    return Object.entries(tf)
      .filter(([w]) => !w.includes("_") && w.length > 3)
      .sort((a, b) => b[1] - a[1]).slice(0, topN).map(([w]) => w);
  }
  const idf = buildIDF(sents);
  // Mix unigrams and bigrams, prefer bigrams (more specific)
  return Object.entries(tf)
    .filter(([w]) => w.length > 3)
    .map(([w, f]) => {
      const score = f * (idf[w] || 1) * (w.includes("_") ? 1.4 : 1.0);
      return [w, score];
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, topN)
    .map(([w]) => w.replace(/_/g, " "));  // display bigrams with space
}

// =============================================================================
//  TOKENIZER
// =============================================================================

const STOP = new Set([
  "the","a","an","and","or","but","in","on","at","to","for","of","with",
  "by","from","is","are","was","were","be","been","being","have","has",
  "had","do","does","did","will","would","could","should","may","might",
  "this","that","these","those","it","its","they","them","their","we",
  "our","you","your","he","she","his","her","i","me","my","as","so",
  "if","then","than","also","just","not","no","nor","yet","both","either",
  "each","more","most","other","some","such","any","all","about","into",
  "through","during","before","after","above","below","between","out","up",
  "when","where","which","who","whom","what","how","why","while","since",
  "although","however","therefore","thus","hence","whereas","despite",
  "said","says","according","new","year","years","one","two","three",
  "first","second","third","last","many","much","well","even","back",
  "still","used","using","use","make","made","take","taken","come","like",
  "time","people","way","day","work","long","part","place","case","week",
  "very","quite","rather","really","almost","already","always","never",
  "often","usually","sometimes","generally","typically","currently",
  "known","called","including","included","based","related","given",
  "following","found","seen","shown","considered","regarded","described"
]);

function tokenize(text) {
  return text.toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(w => w.length > 3 && !STOP.has(w) && !/^\d+$/.test(w));
}
