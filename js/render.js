(function (global) {
  "use strict";

  const MDV = global.MDV;
  const slug = t => t.trim().toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, "-").replace(/^-|-$/g, "");

  function renderMarkdown(text) {
    text = text.replace(/\r\n?/g, "\n");
    const maths = [];
    const hold = (tex, display) => {
      const id = maths.length;
      maths.push({ tex, display });
      return "XMDMATH" + id + "X";
    };
    const codeOrMath = /(^|\n)([`~]{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)|(`+)[\s\S]*?\3|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(^|[^\\])\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
    const masked = text.replace(codeOrMath, (m, _p1, _fence, _inline, b1, b2, i1, pre, i2) => {
      if (b1 !== undefined) return hold(b1, true);
      if (b2 !== undefined) return hold(b2, true);
      if (i1 !== undefined) return hold(i1, false);
      if (i2 !== undefined) return pre + hold(i2, false);
      return m;
    });
    return { html: DOMPurify.sanitize(marked.parse(masked, { gfm: true })), maths };
  }

  function hydrateMath(rootEl, maths) {
    if (!maths.length || !global.MathJax || !MathJax.tex2svg) return;
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue.includes("XMDMATH")) nodes.push(n);
    }
    const re = /XMDMATH(\d+)X/g;
    for (const node of nodes) {
      const val = node.nodeValue;
      let last = 0, m;
      re.lastIndex = 0;
      const frag = document.createDocumentFragment();
      while ((m = re.exec(val))) {
        if (m.index > last) frag.append(val.slice(last, m.index));
        const item = maths[+m[1]];
        try {
          const el = MathJax.tex2svg(item.tex.trim(), { display: item.display });
          el.querySelectorAll("mjx-assistive-mml").forEach(a => a.remove());
          frag.append(el);
        } catch (e) {
          const span = document.createElement("code");
          span.textContent = item.tex;
          frag.append(span);
        }
        last = m.index + m[0].length;
      }
      if (last < val.length) frag.append(val.slice(last));
      node.replaceWith(frag);
    }
  }

  function syncTocHighlight(index) {
    const tocLinks = document.querySelectorAll("#toc a");
    MDV.state.tocIndex = index;
    tocLinks.forEach((a, i) => a.classList.toggle("on", i === index));
  }

  function computeActiveTocIndex() {
    const scroller = MDV.$("#scroller");
    const headings = [...document.querySelectorAll("#doc h1, #doc h2, #doc h3, #doc h4")];
    if (!headings.length) return -1;
    const top = scroller.getBoundingClientRect().top + 28;
    let active = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= top) active = i;
      else break;
    }
    return active;
  }

  async function openFile(path, hash) {
    const { state, $, isDark, setLastMeta } = MDV;
    const entry = state.files.get(path);
    if (!entry) return;
    state.cur = path;
    if (!state.isSample) setLastMeta({ lastFile: path });

    const text = await entry.text();
    const doc = $("#doc");
    const { html, maths } = renderMarkdown(text);
    doc.innerHTML = html;
    hydrateMath(doc, maths);
    $("#path").textContent = path;
    if (MDV.markActive) MDV.markActive();

    // tables scroll inside their own container
    doc.querySelectorAll("table").forEach(t => {
      const w = document.createElement("div");
      w.className = "tw";
      t.replaceWith(w);
      w.append(t);
    });

    // headings + outline
    const toc = $("#toc");
    toc.innerHTML = "";
    const used = new Set();
    const headings = [...doc.querySelectorAll("h1,h2,h3,h4")];
    headings.forEach((h, idx) => {
      let id = slug(h.textContent) || "h", n = id, i = 1;
      while (used.has(n)) n = id + "-" + i++;
      used.add(n);
      h.id = n;
      const a = document.createElement("a");
      a.textContent = h.textContent;
      a.href = "#" + n;
      a.style.paddingLeft = (8 + (+h.tagName[1] - 1) * 12) + "px";
      a.onclick = e => {
        e.preventDefault();
        h.scrollIntoView({ behavior: "smooth" });
        syncTocHighlight(idx);
        $("#side").classList.remove("open");
      };
      toc.append(a);
    });

    // links & images
    const resolve = h => {
      const u = new URL(h, "http://x/" + path.split("/").map(encodeURIComponent).join("/"));
      return { p: decodeURIComponent(u.pathname.slice(1)), hash: u.hash };
    };
    doc.querySelectorAll("a[href]").forEach(a => {
      const h = a.getAttribute("href");
      if (/^(https?:|mailto:)/i.test(h)) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      } else if (h.startsWith("#")) {
        a.onclick = e => {
          e.preventDefault();
          const t = doc.querySelector("[id='" + decodeURIComponent(h.slice(1)) + "']");
          t && t.scrollIntoView({ behavior: "smooth" });
        };
      } else {
        const r = resolve(h);
        if (state.files.has(r.p)) {
          a.onclick = e => { e.preventDefault(); openFile(r.p, r.hash); };
        }
      }
    });
    for (const img of doc.querySelectorAll("img[src]")) {
      const s = img.getAttribute("src");
      if (/^(https?:|data:)/i.test(s)) continue;
      const e = state.files.get(resolve(s).p);
      if (!e) continue;
      const f = e.file || (e.getFile && await e.getFile());
      if (f) img.src = URL.createObjectURL(f);
    }

    // mermaid
    const nodes = [];
    doc.querySelectorAll("pre > code.language-mermaid").forEach(c => {
      const d = document.createElement("div");
      d.className = "mermaid";
      d.textContent = c.textContent;
      c.parentElement.replaceWith(d);
      nodes.push(d);
    });
    if (nodes.length) {
      try {
        mermaid.initialize({ startOnLoad: false, theme: isDark() ? "dark" : "default", securityLevel: "strict" });
        await mermaid.run({ nodes, suppressErrors: true });
      } catch (e) {
        console.error(e);
      }
    }

    if (hash) {
      const t = doc.querySelector("[id='" + decodeURIComponent(hash.slice(1)) + "']");
      t && t.scrollIntoView();
    } else {
      $("#scroller").scrollTop = 0;
    }
    syncTocHighlight(headings.length ? computeActiveTocIndex() : -1);
  }

  MDV.openFile = openFile;
  MDV.syncTocHighlight = syncTocHighlight;
  MDV.computeActiveTocIndex = computeActiveTocIndex;
})(window);
