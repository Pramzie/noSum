// noSum — popup.js

// =============================================================================
//  TAB SWITCHING
// =============================================================================

document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("panel-" + tab.dataset.panel).classList.add("active");
  });
});

// =============================================================================
//  MODE BUTTONS (Brief / Auto / Detailed)
//  Each panel has its own independent mode-btn group.
// =============================================================================

function setupModeBtns(panelId) {
  const panel = document.getElementById(panelId);
  let current = "auto";
  panel.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      panel.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      current = btn.dataset.mode;
    });
  });
  return () => current;
}

const getPageMode = setupModeBtns("panel-page");
const getTextMode = setupModeBtns("panel-text");
const getPdfMode  = setupModeBtns("panel-pdf");

// =============================================================================
//  SOURCE TOGGLE (page panel)
// =============================================================================

let pageSource = "selection";
document.getElementById("src-selection").addEventListener("click", () => {
  pageSource = "selection";
  document.getElementById("src-selection").classList.add("active");
  document.getElementById("src-page").classList.remove("active");
});
document.getElementById("src-page").addEventListener("click", () => {
  pageSource = "page";
  document.getElementById("src-page").classList.add("active");
  document.getElementById("src-selection").classList.remove("active");
});

// =============================================================================
//  CHAR COUNTER
// =============================================================================

const textInput = document.getElementById("text-input");
const charCnt   = document.getElementById("char-cnt");
textInput.addEventListener("input", () => {
  const n = textInput.value.length;
  charCnt.textContent = n.toLocaleString() + " chars";
  charCnt.style.color = n > 30000 ? "#f87171" : n > 15000 ? "#facc15" : "";
});

// =============================================================================
//  CHROME HELPERS
// =============================================================================

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isRestricted(url) {
  return !url || /^(chrome|edge|about|devtools|chrome-extension):/.test(url);
}

// =============================================================================
//  TEXT EXTRACTION via chrome.scripting (no content-script dependency)
// =============================================================================

async function getSelectedText(tab) {
  try {
    const r = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.getSelection()?.toString()?.trim() || ""
    });
    if (r?.[0]?.result) return r[0].result;
  } catch (_) {}
  // Fallback: content script
  try {
    const r2 = await chrome.tabs.sendMessage(tab.id, { action: "getSelectedText" }).catch(() => null);
    return r2?.text || "";
  } catch (_) { return ""; }
}

async function getPageText(tab) {
  const res = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const JUNK = [
        "script","style","noscript","iframe","nav","header","footer","aside",
        ".mw-editsection",".navbox",".navbox-inner",".navbox-subgroup",
        ".reflist",".references",".mw-references-wrap",
        ".toc","#toc",".tocnumber",
        "table.infobox",".infobox",
        ".noprint",".mw-empty-elt",
        "sup.reference","sup.cite_ref",
        ".sistersitebox",".vertical-navbox",
        ".sidebar",".ad",".ads",".advertisement",".banner",
        ".social-share",".share-buttons",".comments",".comment-section",
        ".newsletter",".popup",".cookie-notice",".related-articles",
        '[aria-hidden="true"]'
      ].join(",");

      function extract(el) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll(JUNK).forEach(n => n.remove());
        const nodes = clone.querySelectorAll("p, h1, h2, h3, h4, li");
        if (nodes.length > 3) {
          return Array.from(nodes)
            .map(n => (n.innerText || n.textContent || "").replace(/\[\d+\]/g,"").trim())
            .filter(t => t.length > 20)
            .join(" ");
        }
        return (clone.innerText || clone.textContent || "")
          .replace(/\[\d+\]/g,"").replace(/\s+/g," ").trim();
      }

      const SELECTORS = [
        ".mw-parser-output","article","main","[role='main']",
        ".post-content",".article-body",".article-content",
        ".entry-content",".story-body",".content-body",
        "#content","#main-content",".main-content","#bodyContent"
      ];
      for (const sel of SELECTORS) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const t = extract(el);
        if (t.length > 400) return t;
      }
      // Full body fallback
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll(JUNK).forEach(n => n.remove());
      const nodes = clone.querySelectorAll("p, h2, h3, li");
      if (nodes.length > 3) {
        return Array.from(nodes)
          .map(n => (n.innerText || n.textContent || "").trim())
          .filter(t => t.length > 20)
          .join(" ");
      }
      return (clone.innerText || clone.textContent || "").replace(/\s+/g," ").trim();
    }
  });
  return res?.[0]?.result || "";
}

// =============================================================================
//  SUMMARIZE (sends to background.js, text capped at 80k chars)
// =============================================================================

function callSummarize(text, mode) {
  return new Promise((resolve, reject) => {
    // Send up to 80,000 chars — enough for a 40-page research paper
    chrome.runtime.sendMessage(
      { action: "summarize", text: text.slice(0, 80000), mode },
      resp => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (resp?.success) resolve(resp.data);
        else reject(new Error(resp?.error || "Summarization failed."));
      }
    );
  });
}

// =============================================================================
//  PAGE / SELECTION TAB
// =============================================================================

let lastPageKW = [];
let pageHLActive = false;
let currentPageUrl = "";

document.getElementById("btn-page").addEventListener("click", async () => {
  const tab = await getActiveTab();
  if (isRestricted(tab?.url))
    return showErr("err-page", "noSum can't access browser system pages. Navigate to a website first.");

  setLoading("page", true);
  pageHLActive = false;
  updateHLBtn("hl-page-btn", false);

  try {
    let text = "";
    if (pageSource === "selection") {
      text = await getSelectedText(tab);
      if (!text || text.length < 20)
        throw new Error("No selected text found.\n\nSelect text on the page before opening noSum, then click Summarize.");
    } else {
      text = await getPageText(tab);
      if (!text || text.length < 100)
        throw new Error("Could not extract enough text from this page. Try the 'Selected Text' mode instead.");
    }

    const result = await callSummarize(text, getPageMode());
    lastPageKW  = result.keywords;
    currentPageUrl = tab.url || "";
    renderResults("page", result);
    // Show source link for full-page summaries
    if (pageSource === "page" && currentPageUrl) {
      const a = document.getElementById("src-link-page-a");
      a.href = currentPageUrl;
      a.textContent = currentPageUrl;
      document.getElementById("src-link-page").classList.add("visible");
    } else {
      document.getElementById("src-link-page").classList.remove("visible");
    }
    setLoading("page", false);
    showResults("page");
  } catch (e) {
    setLoading("page", false);
    showErr("err-page", e.message);
  }
});

// Highlight
document.getElementById("hl-page-btn").addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    pageHLActive = !pageHLActive;
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
    chrome.tabs.sendMessage(tab.id, {
      action: pageHLActive ? "highlightKeywords" : "clearHighlights",
      keywords: lastPageKW
    });
    updateHLBtn("hl-page-btn", pageHLActive);
  } catch (_) { pageHLActive = false; }
});

document.getElementById("copy-page-btn").addEventListener("click",   () => copyResults("page", "plain"));
document.getElementById("copy-md-page").addEventListener("click",    () => copyResults("page", "markdown"));
document.getElementById("reset-page-btn").addEventListener("click",  () => resetPanel("page"));

// =============================================================================
//  PASTE TEXT TAB
// =============================================================================

let lastTextKW = [];
let textHLActive = false;

document.getElementById("btn-text").addEventListener("click", async () => {
  const text = textInput.value.trim();
  if (!text) return showErr("err-text", "Please paste some text first.");

  setLoading("text", true);
  textHLActive = false;
  updateHLBtn("hl-text-btn", false);

  try {
    const result = await callSummarize(text, getTextMode());
    lastTextKW = result.keywords;
    renderResults("text", result);
    setLoading("text", false);
    showResults("text");
  } catch (e) {
    setLoading("text", false);
    showErr("err-text", e.message);
  }
});

document.getElementById("hl-text-btn").addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    textHLActive = !textHLActive;
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
    chrome.tabs.sendMessage(tab.id, {
      action: textHLActive ? "highlightKeywords" : "clearHighlights",
      keywords: lastTextKW
    });
    updateHLBtn("hl-text-btn", textHLActive);
  } catch (_) { textHLActive = false; }
});

document.getElementById("copy-text-btn").addEventListener("click",  () => copyResults("text", "plain"));
document.getElementById("copy-md-text").addEventListener("click",   () => copyResults("text", "markdown"));
document.getElementById("reset-text-btn").addEventListener("click", () => resetPanel("text"));

// =============================================================================
//  PDF TAB
// =============================================================================

let pdfFile    = null;
let pdfPageCnt = 0;

const pdfInput  = document.getElementById("pdf-input");
const pdfDrop   = document.getElementById("pdf-drop");
const pdfMeta   = document.getElementById("pdf-meta");
const pdfMetaN  = document.getElementById("pdf-meta-name");
const pdfMetaSz = document.getElementById("pdf-meta-size");
const btnPdf    = document.getElementById("btn-pdf");

function setPdf(file) {
  if (!file) return;
  if (file.type !== "application/pdf" && !file.name.endsWith(".pdf"))
    return showErr("err-pdf", "Please select a PDF file.");
  pdfFile = file;
  pdfMetaN.textContent = file.name;
  pdfMetaSz.textContent = (file.size / 1024 < 1024)
    ? (file.size / 1024).toFixed(0) + " KB"
    : (file.size / 1048576).toFixed(1) + " MB";
  pdfMeta.classList.add("visible");
  btnPdf.disabled = false;
  document.getElementById("err-pdf").classList.remove("visible");
}

pdfInput.addEventListener("change", () => { if (pdfInput.files[0]) setPdf(pdfInput.files[0]); });
pdfDrop.addEventListener("dragover", e => { e.preventDefault(); pdfDrop.classList.add("drag-over"); });
pdfDrop.addEventListener("dragleave", () => pdfDrop.classList.remove("drag-over"));
pdfDrop.addEventListener("drop", e => {
  e.preventDefault(); pdfDrop.classList.remove("drag-over");
  setPdf(e.dataTransfer.files[0]);
});

btnPdf.addEventListener("click", async () => {
  if (!pdfFile) return;
  setLoading("pdf", true);
  document.getElementById("loading-pdf-text").textContent = "Extracting text from PDF…";

  try {
    const { text, pages } = await extractPdfText(pdfFile);
    pdfPageCnt = pages;

    if (!text || text.trim().length < 40)
      throw new Error(
        "No readable text found.\n\nThis PDF may be image-only (scanned document). " +
        "Try copying text from it manually and using the 'Paste Text' tab."
      );

    document.getElementById("loading-pdf-text").textContent = "Building summary…";

    const result = await callSummarize(text, getPdfMode());

    // Show page count pill
    const pagesPill = document.getElementById("pages-pdf");
    pagesPill.textContent = pages + (pages === 1 ? " page" : " pages");
    pagesPill.style.display = "";

    renderResults("pdf", result);
    setLoading("pdf", false);
    showResults("pdf");
  } catch (e) {
    setLoading("pdf", false);
    showErr("err-pdf", e.message);
  }
});

document.getElementById("copy-pdf-btn").addEventListener("click",  () => copyResults("pdf", "plain"));
document.getElementById("copy-md-pdf").addEventListener("click",   () => copyResults("pdf", "markdown"));
document.getElementById("reset-pdf-btn").addEventListener("click", () => resetPanel("pdf"));

// =============================================================================
//  PDF TEXT EXTRACTION  (pure JS, no external libs)
// =============================================================================

async function extractPdfText(file) {
  const buf   = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);

  let parts = [];

  // Pass 1: FlateDecode decompressed streams
  const decompressed = await decompressStreams(bytes, raw);
  parts.push(...decompressed);

  // Pass 2: raw BT…ET blocks
  for (const m of raw.matchAll(/BT([\s\S]{1,5000}?)ET/g))
    parts.push(...parseBTBlock(m[1]));

  // Pass 3: if still nothing, grab printable word runs
  const joined = parts.join(" ").replace(/\s/g, "");
  if (joined.length < 150) {
    const wordRuns = raw.match(/[A-Za-z][A-Za-z \t,.'"\-:;!?()\d]{25,}/g) || [];
    parts.push(...wordRuns.filter(r => (r.match(/[a-zA-Z]{3,}/g)||[]).length >= 5));
  }

  const text = parts.join(" ").replace(/\s+/g, " ").trim();

  // Count pages (heuristic)
  const pageMatches = (raw.match(/\/Type\s*\/Page[^s]/g) || []).length;
  const pages = Math.max(1, pageMatches);

  return { text, pages };
}

async function decompressStreams(bytes, raw) {
  const results = [];
  if (typeof DecompressionStream === "undefined") return results;
  let pos = 0;
  while (pos < raw.length) {
    const start = raw.indexOf("stream", pos);
    if (start === -1) break;
    const dictSlice = raw.slice(Math.max(0, start - 500), start);
    if (!/FlateDecode|\/Fl\b/.test(dictSlice)) { pos = start + 6; continue; }

    const nl = raw[start+6] === "\r" ? (raw[start+7] === "\n" ? 2 : 1) : 1;
    const dataStart = start + 6 + nl;
    const endIdx    = raw.indexOf("endstream", dataStart);
    if (endIdx === -1) { pos = start + 6; continue; }

    try {
      const compressed = bytes.slice(dataStart, endIdx);
      const ds     = new DecompressionStream("deflate-raw");
      const writer = ds.writable.getWriter();
      const reader = ds.readable.getReader();
      writer.write(compressed); writer.close();
      const chunks = [];
      while (true) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
      const out = new Uint8Array(chunks.reduce((a,b) => a + b.length, 0));
      let off = 0; for (const c of chunks) { out.set(c, off); off += c.length; }
      let str = ""; for (let i = 0; i < out.length; i++) str += String.fromCharCode(out[i]);
      for (const m of str.matchAll(/BT([\s\S]{1,5000}?)ET/g))
        results.push(...parseBTBlock(m[1]));
    } catch (_) {}
    pos = endIdx + 9;
  }
  return results;
}

function parseBTBlock(block) {
  const parts = [];
  // Literal (string) Tj
  for (const m of block.matchAll(/\(([^)\\]*(?:\\[\s\S][^)\\]*)*)\)\s*Tj/g))
    parts.push(decodeLiteral(m[1]) + " ");
  // [(array)] TJ with kerning
  for (const m of block.matchAll(/\[([\s\S]{0,3000}?)\]\s*TJ/g)) {
    let word = "";
    for (const p of m[1].matchAll(/\(([^)\\]*(?:\\[\s\S][^)\\]*)*)\)|([-\d.]+)/g)) {
      if (p[1] !== undefined) word += decodeLiteral(p[1]);
      else if (parseFloat(p[2]) < -80) word += " ";
    }
    if (word.trim()) parts.push(word + " ");
  }
  // <hex> Tj / [<hex>] TJ
  for (const m of block.matchAll(/<([0-9a-fA-F\s]+)>\s*Tj/g))
    parts.push(decodeHex(m[1]) + " ");
  for (const m of block.matchAll(/\[([\s\S]{0,3000}?)\]\s*TJ/g)) {
    let hex = "";
    for (const h of m[1].matchAll(/<([0-9a-fA-F\s]+)>/g)) hex += decodeHex(h[1]);
    if (hex.trim()) parts.push(hex + " ");
  }
  // ' " operators
  for (const m of block.matchAll(/\(([^)\\]*(?:\\[\s\S][^)\\]*)*)\)\s*['"]$/gm))
    parts.push(decodeLiteral(m[1]) + "\n");
  return parts;
}

function decodeLiteral(s) {
  return s
    .replace(/\\(\d{3})/g, (_, o) => { const c = parseInt(o,8); return c >= 32 && c < 127 ? String.fromCharCode(c) : " "; })
    .replace(/\\n/g," ").replace(/\\r/g," ").replace(/\\t/g,"\t")
    .replace(/\\\\/g,"\\").replace(/\\\(/g,"(").replace(/\\\)/g,")")
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, c => c.charCodeAt(0) >= 0xC0 ? c : " ");
}

function decodeHex(hex) {
  const h = hex.replace(/\s/g,"");
  let out = "";
  for (let i = 0; i < h.length; i += 2) {
    const b = parseInt(h.slice(i,i+2), 16);
    out += (b >= 32 && b < 127) ? String.fromCharCode(b) : (b === 10 || b === 13 ? " " : "");
  }
  return out;
}

// =============================================================================
//  UI HELPERS
// =============================================================================

function setLoading(id, on) {
  document.getElementById("loading-" + id).classList.toggle("visible", on);
  if (on) {
    document.getElementById("results-" + id).classList.remove("visible");
    document.getElementById("err-" + id).classList.remove("visible");
  }
}

function showResults(id) {
  document.getElementById("results-" + id).classList.add("visible");
}

function showErr(id, msg) {
  const el = document.getElementById(id);
  el.innerHTML = escH(msg).replace(/\n/g, "<br>");
  el.classList.add("visible");
}

function renderResults(id, data) {
  // Bullets
  document.getElementById("bullets-" + id).innerHTML =
    data.bullets.map(b => `<li>${escH(b)}</li>`).join("");

  // Keywords / phrases
  document.getElementById("chips-" + id).innerHTML =
    data.keywords.map(k => `<span class="chip">${escH(k)}</span>`).join("");

  // Word count
  const wc = document.getElementById("wc-" + id);
  if (wc) wc.textContent = (data.wordCount || 0).toLocaleString() + " words";

  // Reading time
  const rt = document.getElementById("rt-" + id);
  if (rt && data.readingMins) {
    rt.textContent = "~" + data.readingMins + " min read";
  }
}

function resetPanel(id) {
  document.getElementById("results-" + id).classList.remove("visible");
  document.getElementById("err-"     + id).classList.remove("visible");
  document.getElementById("loading-" + id).classList.remove("visible");
  if (id === "page") {
    document.getElementById("src-link-page").classList.remove("visible");
    pageHLActive = false; updateHLBtn("hl-page-btn", false);
  }
  if (id === "text") {
    textHLActive = false; updateHLBtn("hl-text-btn", false);
  }
}

function updateHLBtn(id, active) {
  const btn = document.getElementById(id);
  if (!btn) return;
  btn.textContent = active ? "✧ Remove Highlights" : "✦ Highlight";
  btn.classList.toggle("btn-outline", !active);
  if (active) {
    btn.style.background = "rgba(255,225,53,.22)";
    btn.style.borderColor = "rgba(255,225,53,.5)";
  } else {
    btn.style.background = "";
    btn.style.borderColor = "";
  }
}

// =============================================================================
//  COPY  — plain text and Markdown
// =============================================================================

function copyResults(id, format) {
  const bullets = [...document.querySelectorAll(`#bullets-${id} li`)].map(li => li.textContent.trim());
  const chips   = [...document.querySelectorAll(`#chips-${id} .chip`)].map(c => c.textContent.trim());
  const wcEl    = document.getElementById("wc-" + id);
  const rtEl    = document.getElementById("rt-" + id);
  const meta    = [wcEl?.textContent, rtEl?.textContent].filter(Boolean).join(" · ");

  let out;
  if (format === "markdown") {
    out = `## Summary\n${meta ? `*${meta}*\n` : ""}\n`;
    bullets.forEach(b => { out += `- ${b}\n`; });
    out += `\n### Key Terms\n${chips.map(k => `\`${k}\``).join("  ")}\n`;
    if (id === "page" && currentPageUrl) out += `\n*Source: ${currentPageUrl}*\n`;
  } else {
    out = `SUMMARY\n${"─".repeat(44)}\n`;
    if (meta) out += `${meta}\n\n`;
    bullets.forEach((b, i) => { out += `${i+1}. ${b}\n`; });
    out += `\nKEY TERMS\n${"─".repeat(44)}\n${chips.join(", ")}\n`;
    if (id === "page" && currentPageUrl) out += `\nSource: ${currentPageUrl}\n`;
  }

  navigator.clipboard.writeText(out).then(() => {
    const btnId  = format === "markdown" ? `copy-md-${id}` : `copy-${id}-btn`;
    const btn    = document.getElementById(btnId);
    const orig   = btn.textContent;
    btn.textContent = "✓ Copied!";
    btn.style.color = "#4ade80";
    setTimeout(() => { btn.textContent = orig; btn.style.color = ""; }, 2000);
  }).catch(() => {
    showErr("err-" + id, "Clipboard access denied. Try again.");
  });
}

function escH(s) {
  return String(s)
    .replace(/&/g,"&amp;")
    .replace(/</g,"&lt;")
    .replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;");
}
