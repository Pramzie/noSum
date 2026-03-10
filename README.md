# noSum – Smart Summarizer Chrome Extension

**100% Free. No API keys. No data leaves your browser.**

## Features

- 📄 **Summarize any webpage** — extracts and bullet-points main content
- ✂️ **Selected text** — highlight text on any page and summarize instantly
- 📑 **PDF files** — upload a PDF and get a bullet-point summary
- ✍️ **Paste text** — paste any text directly into the extension
- 🌟 **Keyword highlighting** — key terms are highlighted in yellow on the live page
- 🔒 **Fully private** — all processing happens locally, nothing is sent anywhere

---

## Installation

1. Open **Google Chrome** and go to: `chrome://extensions/`
2. Enable **Developer Mode** (toggle in the top-right corner)
3. Click **"Load unpacked"**
4. Select the `noSum` folder (this folder)
5. The **noSum** icon will appear in your toolbar

---

## How to Use

### Summarize a Page
1. Click the noSum icon in the toolbar
2. Choose **"Full Page"** and click **Summarize**

### Summarize Selected Text
1. Highlight text on any webpage
2. Click the noSum icon → **"Selected Text"** → Summarize
   - OR right-click → **"✦ Summarize with noSum"**

### Summarize a PDF
1. Click the noSum icon → switch to **"PDF"** tab
2. Upload your PDF file
3. Click Summarize

### Highlight Keywords
- After summarizing a page, click **"✦ Highlight"** to mark key terms in yellow directly on the page

---

## Technical Details

- **Algorithm**: Extractive summarization using TF (term frequency) scoring with positional weighting
- **No external APIs** — all NLP runs in the browser extension
- **Manifest V3** compliant
- Works on: articles, Wikipedia, news, documentation, PDFs

---

## Privacy

noSum never:
- Sends your text to any server
- Requires sign-in or account
- Collects analytics or usage data
- Costs anything

All summarization is done locally using JavaScript in your browser.
