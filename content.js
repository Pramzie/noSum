// noSum — content.js

let overlayEl = null;

// =============================================================================
//  MESSAGE LISTENER
// =============================================================================

chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
  switch (req.action) {
    case "getSelectedText":
      sendResponse({ text: window.getSelection()?.toString()?.trim() || "" });
      break;
    case "getPageText":
      sendResponse({ text: extractPageText() });
      break;
    case "highlightKeywords":
      highlightKeywords(req.keywords);
      sendResponse({ ok: true });
      break;
    case "clearHighlights":
      clearHighlights();
      sendResponse({ ok: true });
      break;
    case "summarizePage":
      triggerSummarize(extractPageText(), "page");
      sendResponse({ ok: true });
      break;
    case "summarizeSelection":
      triggerSummarize(req.text || window.getSelection()?.toString()?.trim(), "selection");
      sendResponse({ ok: true });
      break;
  }
  return true;
});

// =============================================================================
//  PAGE TEXT EXTRACTION
// =============================================================================

const JUNK_SEL = [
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

function extractPageText() {
  const SELECTORS = [
    ".mw-parser-output",
    "article","main","[role='main']",
    ".post-content",".article-body",".article-content",
    ".entry-content",".story-body",".content-body",
    "#content","#main-content",".main-content","#bodyContent"
  ];

  for (const sel of SELECTORS) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const t = getCleanText(el);
    if (t.length > 400) return t;
  }

  const clone = document.body.cloneNode(true);
  clone.querySelectorAll(JUNK_SEL).forEach(n => n.remove());
  return getCleanText(clone);
}

function getCleanText(el) {
  const clone = el.cloneNode(true);
  clone.querySelectorAll(JUNK_SEL).forEach(n => n.remove());
  const nodes = clone.querySelectorAll("p, h1, h2, h3, h4, li");
  if (nodes.length > 3) {
    return Array.from(nodes)
      .map(n => (n.innerText || n.textContent || "").replace(/\[\d+\]/g,"").trim())
      .filter(t => t.length > 20)
      .join(" ")
      .replace(/\s+/g," ").trim();
  }
  return (clone.innerText || clone.textContent || "")
    .replace(/\[\d+\]/g,"").replace(/\s+/g," ").trim();
}

// =============================================================================
//  KEYWORD HIGHLIGHTING
//  Safe: uses TreeWalker, never breaks existing event listeners.
// =============================================================================

function highlightKeywords(keywords) {
  clearHighlights();
  if (!keywords?.length) return;

  // Build regex matching whole words (or whole phrases for bigrams)
  const escaped = keywords.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Sort by length descending so longer phrases match first
  escaped.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const tag = node.parentElement?.tagName?.toLowerCase();
      if (["script","style","noscript","input","textarea","select"].includes(tag))
        return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest(".nosum-overlay"))
        return NodeFilter.FILTER_REJECT;
      pattern.lastIndex = 0;
      return pattern.test(node.textContent) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
  });

  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  let firstMark = null;
  for (const node of textNodes) {
    try {
      const mark = wrapNode(node, pattern);
      if (mark && !firstMark) firstMark = mark;
    } catch (_) {}
  }

  // Scroll to first highlighted term
  if (firstMark) {
    firstMark.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function wrapNode(textNode, pattern) {
  const text = textNode.textContent;
  pattern.lastIndex = 0;
  if (!pattern.test(text)) return null;
  pattern.lastIndex = 0;

  const frag = document.createDocumentFragment();
  let last = 0, firstMark = null, match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last)
      frag.appendChild(document.createTextNode(text.slice(last, match.index)));
    const mark = document.createElement("mark");
    mark.className = "nosum-highlight";
    mark.textContent = match[0];
    mark.style.cssText =
      "background:#FFE135!important;color:#111!important;" +
      "border-radius:2px!important;padding:0 2px!important;" +
      "font-weight:600!important;text-decoration:none!important;";
    frag.appendChild(mark);
    if (!firstMark) firstMark = mark;
    last = match.index + match[0].length;
  }

  if (last < text.length)
    frag.appendChild(document.createTextNode(text.slice(last)));

  textNode.parentNode.replaceChild(frag, textNode);
  return firstMark;
}

function clearHighlights() {
  // Use normalize() to merge adjacent text nodes after unwrapping
  const marks = [...document.querySelectorAll("mark.nosum-highlight")];
  const parents = new Set();
  for (const mark of marks) {
    const p = mark.parentNode;
    if (p) { p.replaceChild(document.createTextNode(mark.textContent), mark); parents.add(p); }
  }
  // Merge split text nodes
  for (const p of parents) {
    try { p.normalize(); } catch (_) {}
  }
}

// =============================================================================
//  CONTEXT-MENU TRIGGERED SUMMARIZE (shows overlay on the page)
// =============================================================================

async function triggerSummarize(text, source) {
  if (!text || text.length < 30) return;
  showLoadingOverlay(source);
  try {
    const response = await chrome.runtime.sendMessage({
      action: "summarize", text: text.slice(0, 80000), mode: "auto"
    });
    if (response?.success) showResultOverlay(response.data);
    else showErrorOverlay(response?.error || "Summarization failed.");
  } catch (e) {
    showErrorOverlay(e.message);
  }
}

// =============================================================================
//  IN-PAGE OVERLAY (for right-click context menu)
// =============================================================================

function removeOverlay() { overlayEl?.remove(); overlayEl = null; }

function createOverlay(html, width = "400px") {
  const el = document.createElement("div");
  el.className = "nosum-overlay";
  el.style.cssText = `
    position:fixed;bottom:22px;right:22px;width:${width};max-height:580px;
    overflow-y:auto;background:#0d0d0d;border:1px solid #262626;
    border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.75);
    z-index:2147483647;color:#eee;padding:18px;box-sizing:border-box;
    font-family:-apple-system,"Segoe UI",system-ui,sans-serif;font-size:13px;
  `;
  el.innerHTML = html;
  return el;
}

function makeDraggable(el, handle) {
  let dragging = false, sx, sy, or, ob;
  (handle || el).addEventListener("mousedown", e => {
    if (e.target.closest("button,a")) return;
    dragging = true; sx = e.clientX; sy = e.clientY;
    const r = el.getBoundingClientRect();
    or = window.innerWidth - r.right; ob = window.innerHeight - r.bottom;
    e.preventDefault();
  });
  document.addEventListener("mousemove", e => {
    if (!dragging) return;
    el.style.right  = (or + sx - e.clientX) + "px";
    el.style.bottom = (ob + sy - e.clientY) + "px";
  });
  document.addEventListener("mouseup", () => { dragging = false; });
}

function showLoadingOverlay(source) {
  removeOverlay();
  const el = createOverlay(`
    <div style="text-align:center;padding:6px 0">
      <div style="font-size:22px;animation:_ns_spin 0.85s linear infinite;display:inline-block">✦</div>
      <div style="font-size:11.5px;color:#777;margin-top:8px;letter-spacing:.7px;text-transform:uppercase">
        Summarizing ${source}…
      </div>
    </div>
    <style>@keyframes _ns_spin{to{transform:rotate(360deg)}}</style>
  `, "250px");
  document.body.appendChild(el);
  overlayEl = el;
}

function showErrorOverlay(msg) {
  removeOverlay();
  const el = createOverlay(`
    <div style="color:#f87171;font-weight:700;margin-bottom:6px">⚠ Error</div>
    <div style="color:#aaa;font-size:12px;line-height:1.55">${escH(msg)}</div>
    <button onclick="this.closest('.nosum-overlay').remove()"
      style="margin-top:12px;background:none;border:1px solid #333;color:#777;
             padding:5px 12px;border-radius:6px;cursor:pointer;font-size:11px;font-family:inherit">
      Dismiss
    </button>
  `, "300px");
  document.body.appendChild(el);
  overlayEl = el;
}

function showResultOverlay(data) {
  removeOverlay();

  const bullets = data.bullets.map(b =>
    `<li style="padding:9px 13px 9px 28px;position:relative;line-height:1.65;
                font-size:13px;color:#e0e0e0;border-bottom:1px solid #1e1e1e;">
      <span style="position:absolute;left:10px;top:12px;color:#FFE135;font-size:8px">◆</span>
      ${escH(b)}
    </li>`
  ).join("");

  const chips = data.keywords.map(k =>
    `<span style="background:#FFE135;color:#111;padding:2px 8px;border-radius:20px;
                  font-size:11px;font-weight:700;letter-spacing:.2px">${escH(k)}</span>`
  ).join(" ");

  const meta = [
    data.wordCount ? data.wordCount.toLocaleString() + " words" : "",
    data.readingMins ? "~" + data.readingMins + " min read" : ""
  ].filter(Boolean).join(" · ");

  const el = createOverlay(`
    <div id="_ns_drag" style="display:flex;align-items:center;justify-content:space-between;
                               margin-bottom:13px;cursor:grab;user-select:none;">
      <div style="display:flex;align-items:center;gap:8px">
        <span style="background:#FFE135;color:#111;width:24px;height:24px;border-radius:6px;
                     display:grid;place-items:center;font-size:15px;font-weight:900;
                     font-style:italic;font-family:Georgia,serif;flex-shrink:0;">n</span>
        <span style="font-size:12px;font-weight:700;letter-spacing:.8px;
                     text-transform:uppercase;color:#FFE135;">noSum</span>
        ${meta ? `<span style="font-size:10px;color:#555;">${escH(meta)}</span>` : ""}
      </div>
      <button id="_ns_close" style="background:none;border:none;color:#555;
              cursor:pointer;font-size:17px;padding:0;line-height:1;">✕</button>
    </div>

    <ul style="list-style:none;margin:0 0 13px;padding:0;border:1px solid #1e1e1e;
               border-radius:9px;overflow:hidden;">
      ${bullets}
    </ul>

    <div style="margin-bottom:12px;">
      <div style="font-size:9.5px;letter-spacing:1.4px;text-transform:uppercase;
                  color:#555;margin-bottom:7px;">Key Terms &amp; Phrases</div>
      <div style="display:flex;flex-wrap:wrap;gap:5px;">${chips}</div>
    </div>

    <button id="_ns_hl" data-on="0"
      style="width:100%;padding:8px;background:rgba(255,225,53,.1);
             border:1px solid rgba(255,225,53,.28);border-radius:8px;
             color:#FFE135;font-family:inherit;font-size:12px;font-weight:600;cursor:pointer;">
      ✦ Highlight Keywords on Page
    </button>
  `);

  document.body.appendChild(el);
  overlayEl = el;

  el.querySelector("#_ns_close").onclick = () => { removeOverlay(); clearHighlights(); };
  el.querySelector("#_ns_hl").onclick = function() {
    const on = this.dataset.on === "1";
    if (on) {
      clearHighlights();
      this.dataset.on = "0";
      this.textContent = "✦ Highlight Keywords on Page";
      this.style.background = "rgba(255,225,53,.1)";
    } else {
      highlightKeywords(data.keywords);
      this.dataset.on = "1";
      this.textContent = "✧ Remove Highlights";
      this.style.background = "rgba(255,225,53,.22)";
    }
  };

  makeDraggable(el, el.querySelector("#_ns_drag"));
}

function escH(s) {
  return String(s || "")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
