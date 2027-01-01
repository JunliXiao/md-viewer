(function (global) {
  "use strict";

  const MDV = global.MDV;
  const slug = t => t.trim().toLowerCase().replace(/[^\w\u4e00-\u9fff]+/g, "-").replace(/^-|-$/g, "");

  const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
  const PUNCT_RE = /[\p{P}\p{S}]/u;

  function renderMarkdown(text) {
    text = text.replace(/\r\n?/g, "\n");
    const maths = [];
    const codes = [];
    const holdMath = (tex, display) => {
      const id = maths.length;
      maths.push({ tex, display });
      return "XMDMATH" + id + "X";
    };
    const holdCode = code => {
      const id = codes.length;
      codes.push(code);
      return "XMDCODE" + id + "X";
    };
    const codeOrMath = /(^|\n)([`~]{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)|(`+)[\s\S]*?\3|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(^|[^\\])\$(?!\s)((?:\\.|[^$\\\n`])+?)(?<!\s)\$(?!\d)/g;
    let masked = text.replace(codeOrMath, (m, _p1, fence, inline, b1, b2, i1, pre, i2) => {
      if (b1 !== undefined) return holdMath(b1, true);
      if (b2 !== undefined) return holdMath(b2, true);
      if (i1 !== undefined) return holdMath(i1, false);
      if (i2 !== undefined) return pre + holdMath(i2, false);
      if (fence !== undefined || inline !== undefined) return holdCode(m);
      return m;
    });
    // 修正 CommonMark 在 CJK 與全形／半形標點相鄰時（如「的**（...）**則」）無法辨識粗體的限制
    masked = masked.replace(/\*\*((?:(?!\*\*).)+?)\*\*(?!\*)/g, (m, inner, offset, full) => {
      const prev = offset > 0 ? full[offset - 1] : "";
      if (prev === "\\" || prev === "*" || /^\s|\s$/.test(inner)) return m;
      const next = full[offset + m.length] || "";
      const first = inner[0];
      const last = inner[inner.length - 1];
      if ((CJK_RE.test(prev) && PUNCT_RE.test(first)) || (PUNCT_RE.test(last) && CJK_RE.test(next))) {
        return "<strong>" + inner + "</strong>";
      }
      return m;
    });
    masked = masked.replace(/XMDCODE(\d+)X/g, (_, i) => codes[+i]);
    return { html: DOMPurify.sanitize(marked.parse(masked, { gfm: true })), maths };
  }

  const scripts = new Map();

  // 以 <script> 注入而非 import()，才能在 file:// 下運作。失敗時允許下次重試
  function loadScript(src) {
    if (!scripts.has(src)) {
      scripts.set(src, new Promise((res, rej) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = () => res();
        s.onerror = () => {
          scripts.delete(src);
          s.remove();
          rej(new Error("無法載入 " + src));
        };
        document.head.append(s);
      }));
    }
    return scripts.get(src);
  }

  async function loadMathJax() {
    // 載入後 MathJax 會以自身物件取代這份設定
    if (!global.MathJax) {
      global.MathJax = {
        options: { enableAssistiveMml: false },
        svg: { fontCache: "local" },
        startup: { typeset: false }
      };
    }
    await loadScript("lib/tex-svg.js");
    await global.MathJax.startup.promise;
  }

  // Mermaid 與 MathJax 體積大，文件用到才載入；載入失敗時退回顯示原始碼
  async function loadLibsFor(html, maths) {
    const jobs = [];
    if (maths.length) jobs.push(loadMathJax());
    if (html.includes("language-mermaid")) jobs.push(loadScript("lib/mermaid.min.js"));
    for (const r of await Promise.allSettled(jobs)) {
      if (r.status === "rejected") console.error(r.reason);
    }
  }

  function hydrateMath(rootEl, maths) {
    if (!maths.length) return;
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

  function lockTocSync(ms = 800) {
    MDV.state.tocLockUntil = performance.now() + ms;
  }

  function unlockTocSync() {
    MDV.state.tocLockUntil = 0;
  }

  function syncTocHighlight(index) {
    const tocLinks = document.querySelectorAll("#toc a");
    MDV.state.tocIndex = index;
    tocLinks.forEach((a, i) => {
      const on = i === index;
      a.classList.toggle("on", on);
      if (on) a.scrollIntoView({ block: "nearest" });
    });
  }

  // items: [{ el, label, level }]，el 需已有 id
  function buildToc(items) {
    const { $ } = MDV;
    const toc = $("#toc");
    toc.innerHTML = "";
    items.forEach(({ el, label, level = 1 }, idx) => {
      const a = document.createElement("a");
      a.textContent = label;
      a.href = "#" + el.id;
      a.style.paddingLeft = (8 + (level - 1) * 12) + "px";
      a.onclick = e => {
        e.preventDefault();
        lockTocSync(800);
        el.scrollIntoView({ behavior: "smooth" });
        syncTocHighlight(idx);
        $("#side").classList.remove("open");
      };
      toc.append(a);
    });
  }

  function computeActiveTocIndex() {
    const scroller = MDV.$("#scroller");
    const headings = [...document.querySelectorAll("#doc h1, #doc h2, #doc h3, #doc h4, #doc .json-view [data-toc]")];
    if (!headings.length) return -1;
    // JSON 檢視上方有固定工具列，判定線需往下移
    const top = scroller.getBoundingClientRect().top + (headings[0].dataset.toc ? 64 : 28);
    let active = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= top) active = i;
      else break;
    }
    return active;
  }

  function revokeObjectUrls() {
    for (const u of MDV.state.objectUrls) {
      try { URL.revokeObjectURL(u); } catch {}
    }
    MDV.state.objectUrls = [];
  }

  function updateHeaderBar(id, entry) {
    const { $, state } = MDV;
    const pathEl = $("#path");
    const badgeEl = $("#cacheBadge");
    if (pathEl) pathEl.textContent = entry.kind === "single" ? entry.name : id;
    if (!badgeEl) return;

    badgeEl.innerHTML = "";
    const hasWatchable = Boolean(entry.handle);
    if (!entry.cached && !hasWatchable) {
      badgeEl.hidden = true;
      return;
    }

    badgeEl.hidden = false;
    if (entry.cached) {
      const label = document.createElement("span");
      label.className = "badge-cache";
      label.textContent = "快取快照";
      label.title = entry.handle
        ? "從瀏覽器快取恢復，點擊右側按鈕可重新讀取硬碟原檔"
        : "從瀏覽器快取恢復；重新開啟或拖放原檔即可更新";
      badgeEl.append(label);

      if (entry.handle) {
        const refBtn = document.createElement("button");
        refBtn.className = "badge-btn";
        refBtn.textContent = "↻ 重新讀取";
        refBtn.onclick = async () => {
          const ok = await MDV.ctx.refreshSingleEntry(id);
          if (ok) {
            if (MDV.renderSidebar) MDV.renderSidebar();
            openFile(id);
          }
        };
        badgeEl.append(refBtn);
      }
    }

    if (hasWatchable) {
      const watchBtn = document.createElement("button");
      watchBtn.id = "liveWatchBtn";
      watchBtn.className = "badge-btn" + (state.liveWatch ? " on" : "");
      watchBtn.textContent = state.liveWatch ? "● 自動監聽中" : "○ 自動監聽";
      watchBtn.title = "每 800ms 檢查硬碟原檔是否更新並自動重繪（保留捲動位置）";
      watchBtn.onclick = () => {
        if (MDV.toggleLiveWatch) MDV.toggleLiveWatch();
      };
      badgeEl.append(watchBtn);
    }
  }

  function buildContextBanner(opts) {
    const banner = document.createElement("div");
    banner.className = "ctx-banner";

    const msg = document.createElement("span");
    msg.className = "ctx-banner-msg";
    msg.textContent = opts.message;

    const actions = document.createElement("div");
    actions.className = "ctx-banner-actions";

    if (!opts.infoOnly) {
      const expandBtn = document.createElement("button");
      expandBtn.className = "pri";
      expandBtn.textContent = opts.primaryLabel || "選取資料夾加入 Context";
      expandBtn.onclick = () => {
        if (opts.onPrimary) opts.onPrimary(banner);
        else if (MDV.expandContext) MDV.expandContext(opts.expandOpts || {});
      };
      actions.append(expandBtn);
    }

    if (opts.allowSinglePick) {
      const pickOne = document.createElement("button");
      pickOne.textContent = "改選單檔開啟";
      pickOne.onclick = () => {
        if (MDV.triggerPickFiles) MDV.triggerPickFiles();
      };
      actions.append(pickOne);
    }

    const closeBtn = document.createElement("button");
    closeBtn.className = "icon-btn";
    closeBtn.setAttribute("aria-label", "關閉提示");
    closeBtn.textContent = "✕";
    closeBtn.onclick = () => banner.remove();
    actions.append(closeBtn);

    banner.append(msg, actions);
    return banner;
  }

  function showContextBanner(opts) {
    const doc = MDV.$("#doc");
    if (!doc) return;
    doc.querySelectorAll(".ctx-banner").forEach(el => el.remove());
    const banner = buildContextBanner(opts);
    doc.prepend(banner);
    MDV.$("#scroller").scrollTo({ top: 0, behavior: "smooth" });
  }

  function formatBytes(n) {
    if (n < 1024) return n + " B";
    return n < 1024 * 1024 ? (n / 1024).toFixed(1) + " KB" : (n / 1024 / 1024).toFixed(1) + " MB";
  }

  // 內容前段含 NUL 位元組即視為二進位檔（zip、docx 等），不當文字顯示
  async function isBinary(blob) {
    return new Uint8Array(await blob.slice(0, 8192).arrayBuffer()).includes(0);
  }

  // 在新分頁交給瀏覽器內建閱讀器。暫時網址不隨換檔釋放，否則已開啟的 PDF 會失效
  async function openPdf(id, entry, hash) {
    // 需先等待讀檔時，趁點擊當下先開好空白分頁，避免被當成彈出視窗擋下
    let tab = entry.file ? null : global.open("", "_blank");
    let file;
    try {
      file = entry.file || await entry.getFile();
    } catch (err) {
      console.warn("無法讀取檔案：", id, err);
      if (tab) tab.close();
      showContextBanner({
        message: "無法讀取「" + entry.name + "」，請重新授權或選取資料夾以恢復 Context。",
        primaryLabel: "恢復資料夾 Context",
        onPrimary: () => MDV.recoverFolderContext()
      });
      return;
    }
    const mime = "application/pdf";
    const url = URL.createObjectURL(file.type === mime ? file : file.slice(0, file.size, mime)) + (hash || "");
    if (tab) tab.location.href = url;
    else tab = global.open(url, "_blank");
    if (!tab) {
      showContextBanner({
        message: "瀏覽器擋下了新分頁，請再按一次以開啟「" + entry.name + "」。",
        primaryLabel: "開啟 PDF",
        onPrimary: banner => { if (global.open(url, "_blank")) banner.remove(); }
      });
    }
  }

  // 開啟文件內的本地連結：PDF 開新分頁，其他二進位格式只提示，其餘在本頁顯示
  async function openLinked(id, hash, sourceId) {
    const { state } = MDV;
    const cur = state.cur;
    const top = MDV.$("#scroller").scrollTop;
    const entry = MDV.ctx.getEntry(id);
    if (!entry) return;
    if (MDV.isPdf(entry.name)) return openPdf(id, entry, hash);
    if (!MDV.isViewable(entry.name)) {
      let binary = false;
      try {
        binary = await isBinary(entry.file || await entry.getFile());
      } catch {} // 讀取失敗交由 openFile 顯示重新授權提示
      if (binary) {
        showContextBanner({ message: "不支援顯示此格式：「" + entry.name + "」。", infoOnly: true });
        return;
      }
      if (state.cur !== cur) return;
    }
    // 前一次跳轉尚未畫完又點了舊文章的連結時 sourceId 已不是目前檔案，來源早已記錄過
    if (sourceId === cur && id !== cur) state.backStack.push({ id: cur, top });
    await openFile(id, hash, { keepBack: true });
  }

  // 圖片先在畫面外載入完成再回傳，尺寸確定後才換上，捲動位置才能正確還原
  async function buildImageView(name, blob) {
    const mime = MDV.imageMime(name);
    const url = URL.createObjectURL(blob.type === mime ? blob : blob.slice(0, blob.size, mime));
    MDV.state.objectUrls.push(url);

    const img = document.createElement("img");
    img.alt = name;
    const ok = await new Promise(res => {
      img.onload = () => res(true);
      img.onerror = () => res(false);
      img.src = url;
    });

    const fig = document.createElement("figure");
    fig.className = "img-view";
    const cap = document.createElement("figcaption");
    const info = [name];
    if (ok) {
      // SVG 可無限縮放，瀏覽器回報的像素尺寸不一定有意義
      info.push(mime === "image/svg+xml" ? "向量圖" : img.naturalWidth + " × " + img.naturalHeight);
      const frame = document.createElement("div");
      frame.className = "img-frame";
      img.title = "點擊切換原始大小";
      img.onclick = () => fig.classList.toggle("zoomed");
      frame.append(img);
      fig.append(frame);
    } else {
      info.push("無法顯示，檔案可能已損毀或格式不符");
    }
    info.push(formatBytes(blob.size));
    cap.textContent = info.join(" · ");
    fig.append(cap);
    return fig;
  }

  function updateBackButton() {
    const { state, ctx, $ } = MDV;
    const stack = state.backStack;
    while (stack.length && !ctx.has(stack.at(-1).id)) stack.pop();
    const btn = $("#backBtn");
    if (!btn) return;
    btn.hidden = !stack.length;
    if (!stack.length) return;
    const { name } = ctx.getEntry(stack.at(-1).id);
    btn.textContent = "← " + name;
    btn.title = "返回「" + name + "」(R)";
  }

  async function goBack() {
    updateBackButton();
    const prev = MDV.state.backStack.pop();
    if (!prev) return;
    if (await openFile(prev.id, "", { keepBack: true })) await restoreScroll(prev.top);
  }

  // 本地圖片載入後會撐開版面，因此載入完成後再校正一次
  async function restoreScroll(top) {
    const scroller = MDV.$("#scroller");
    const seq = openSeq;
    scroller.scrollTop = top;
    const pending = [...MDV.$("#doc").querySelectorAll('img[src^="blob:"]')].filter(img => !img.complete);
    if (!pending.length) return;
    await Promise.all(pending.map(img => new Promise(res => { img.onload = img.onerror = res; })));
    if (seq === openSeq) scroller.scrollTop = top;
  }

  let openSeq = 0;

  // 回傳 true 表示完整渲染；false 表示讀取失敗或已被後續操作取代
  async function openFile(id, hash, opts = {}) {
    const { state, ctx, $, isDark, isImage, isJson, isViewable, setLastMeta } = MDV;
    const entry = ctx.getEntry(id);
    if (!entry) return false;

    if (!opts.keepBack && id !== state.cur) state.backStack = [];
    state.cur = id;
    updateBackButton();
    // 每個 await 之後都要檢查：期間若已開啟其他檔案或清空畫面，就放棄這次渲染
    const seq = ++openSeq;
    const isStale = () => seq !== openSeq || state.cur !== id;
    if (!state.isSample) {
      if (entry.kind === "folder") setLastMeta({ lastFile: id });
      else if (entry.kind === "single") ctx.saveCurrent();
    }

    revokeObjectUrls();
    const asImage = isImage(entry.name);
    let text = "";
    let blob = null;
    let loaded = false;
    try {
      if (asImage) blob = entry.file || await entry.getFile();
      else text = await entry.text();
      loaded = true;
    } catch (err) {
      if (entry.handle && typeof entry.handle.requestPermission === "function") {
        try {
          const perm = await entry.handle.requestPermission({ mode: "read" });
          if (perm === "granted") {
            const f = await entry.handle.getFile();
            entry.file = f;
            entry.lastModified = f.lastModified;
            entry.size = f.size;
            entry.text = () => f.text();
            if (asImage) blob = f;
            else text = await f.text();
            loaded = true;
          }
        } catch {}
      }
      if (isStale()) return false;
      if (!loaded) {
        console.warn("無法讀取檔案：", id, err);
        showContextBanner({
          message: "無法讀取「" + (entry.name || id) + "」（瀏覽器重開後檔案存取權限已失效）。請重新授權或選取資料夾以恢復 Context。",
          primaryLabel: "恢復資料夾 Context",
          onPrimary: () => {
            if (MDV.recoverFolderContext) MDV.recoverFolderContext(id);
            else if (MDV.expandContext) MDV.expandContext({ sourceId: id });
          }
        });
        return false;
      }
    }
    if (isStale()) return false;
    const doc = $("#doc");
    const showView = view => {
      doc.innerHTML = "";
      doc.append(view);
      updateHeaderBar(id, entry);
      if (MDV.markActive) MDV.markActive();
      $("#scroller").scrollTop = 0;
      syncTocHighlight(computeActiveTocIndex());
      return true;
    };
    if (asImage) {
      const view = await buildImageView(entry.name, blob);
      if (isStale()) return false;
      buildToc([]);
      return showView(view);
    }
    if (isJson(entry.name)) return showView(MDV.buildJsonView(id, text, buildToc));

    const { html, maths } = renderMarkdown(text);
    // 換上新內容前先備妥函式庫，避免畫面停在舊的捲動位置或閃過原始碼
    await loadLibsFor(html, maths);
    if (isStale()) return false;
    doc.innerHTML = html;
    hydrateMath(doc, maths);
    updateHeaderBar(id, entry);
    if (MDV.markActive) MDV.markActive();

    // tables scroll inside their own container
    doc.querySelectorAll("table").forEach(t => {
      const w = document.createElement("div");
      w.className = "tw";
      t.replaceWith(w);
      w.append(t);
    });

    // headings + outline
    const used = new Set();
    const headings = [...doc.querySelectorAll("h1,h2,h3,h4")];
    headings.forEach(h => {
      let hid = slug(h.textContent) || "h", n = hid, i = 1;
      while (used.has(n)) n = hid + "-" + i++;
      used.add(n);
      h.id = n;
    });
    buildToc(headings.map(h => ({ el: h, label: h.textContent, level: +h.tagName[1] })));

    // links via FileContext
    doc.querySelectorAll("a[href]").forEach(a => {
      const h = a.getAttribute("href");
      if (!h) return;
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
        const r = ctx.resolveRelative(id, h);
        if (r.id && r.entry) {
          a.onclick = e => {
            e.preventDefault();
            openLinked(r.id, r.hash, id);
          };
        } else {
          a.classList.add("ctx-missing-link");
          a.title = "找不到此檔案（超出目前授權範圍），點擊以擴大 Context";
          a.onclick = e => {
            e.preventDefault();
            showContextBanner({
              message: "找不到連結「" + h + "」（超出目前授權範圍）。可選取包含它的資料夾加入 Context。",
              allowSinglePick: isViewable(h.split(/[?#]/)[0]),
              expandOpts: { pendingHref: h, sourceId: id }
            });
          };
        }
      }
    });

    // images via FileContext
    const missingImages = [];
    for (const img of doc.querySelectorAll("img[src]")) {
      const s = img.getAttribute("src");
      if (!s || /^(https?:|data:|blob:)/i.test(s)) continue;
      const r = ctx.resolveRelative(id, s);
      if (r.entry) {
        const f = r.entry.file || (r.entry.getFile && await r.entry.getFile());
        if (isStale()) return false;
        if (f) {
          const url = URL.createObjectURL(f);
          state.objectUrls.push(url);
          img.src = url;
          continue;
        }
      }
      missingImages.push(s);
      img.classList.add("ctx-missing-img");
      img.title = "找不到本地圖片（超出目前 Context）：" + s;
    }

    if (missingImages.length) {
      const sample = missingImages[0];
      const msg = missingImages.length === 1
        ? "本地圖片「" + sample + "」超出目前授權範圍，選取所屬資料夾加入 Context 即可顯示。"
        : "此文件有 " + missingImages.length + " 張本地圖片超出目前授權範圍（如「" + sample + "」），選取所屬資料夾加入 Context 即可顯示。";
      doc.prepend(buildContextBanner({
        message: msg,
        allowSinglePick: false,
        expandOpts: { sourceId: id }
      }));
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
      if (isStale()) return false;
    }

    if (hash) {
      const t = doc.querySelector("[id='" + decodeURIComponent(hash.slice(1)) + "']");
      t && t.scrollIntoView();
    } else {
      $("#scroller").scrollTop = 0;
    }
    syncTocHighlight(headings.length ? computeActiveTocIndex() : -1);
    return true;
  }

  // 重繪同一份文件並保留捲動位置；若途中已切到別的檔案則不還原
  async function reopenFile(id) {
    const y = MDV.$("#scroller").scrollTop;
    const done = await openFile(id);
    if (done) await restoreScroll(y);
    return done;
  }

  MDV.openFile = openFile;
  MDV.reopenFile = reopenFile;
  MDV.openLinked = openLinked;
  MDV.goBack = goBack;
  MDV.updateBackButton = updateBackButton;
  MDV.renderMarkdown = renderMarkdown;
  MDV.revokeObjectUrls = revokeObjectUrls;
  MDV.updateHeaderBar = updateHeaderBar;
  MDV.showContextBanner = showContextBanner;
  MDV.syncTocHighlight = syncTocHighlight;
  MDV.computeActiveTocIndex = computeActiveTocIndex;
  MDV.lockTocSync = lockTocSync;
  MDV.unlockTocSync = unlockTocSync;
})(window);
