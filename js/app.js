(function (global) {
  "use strict";

  const MDV = global.MDV;
  const { state, ctx, $, root, isDark, isMd, isPdf, isViewable, fileType, getLastMeta, setLastMeta, idbGet, idbSet, readDirHandle, readFsEntry } = MDV;

  let pendingContextExpand = null;
  let liveTimer = 0;

  function formatShortTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, "0");
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function markActive() {
    document.querySelectorAll(".item").forEach(b => b.classList.toggle("on", b.dataset.path === state.cur));
  }

  function updateThemeIcon() {
    const btn = $("#themeBtn");
    if (btn) btn.textContent = isDark() ? "☀️" : "🌙";
  }

  const byPath = (a, b) => a.localeCompare(b, "zh-Hant", { numeric: true });
  const isShown = p => Boolean(state.showTypes[fileType(p)]);

  // 資料夾的預設檔案：README 優先，其次第一份 .md，再其次側邊欄有列出的其他類型
  function firstFolderFile() {
    const paths = [...state.folderFiles.keys()].sort(byPath);
    const mds = paths.filter(isMd);
    return mds.find(p => /(^|\/)readme\.md$/i.test(p)) || mds[0] || paths.find(isShown);
  }

  function renderEmptyWelcome() {
    if (MDV.revokeObjectUrls) MDV.revokeObjectUrls();
    state.cur = null;
    state.backStack = [];
    MDV.updateBackButton();
    $("#path").textContent = "尚未開啟檔案";
    const badge = $("#cacheBadge");
    if (badge) { badge.innerHTML = ""; badge.hidden = true; }
    $("#toc").innerHTML = "";

    const doc = $("#doc");
    const box = document.createElement("div");
    box.className = "empty-box";
    const p = document.createElement("p");
    p.textContent = "請按「開啟檔案」或直接將 .md、.json、圖片檔案或資料夾拖放至此視窗。";
    const row = document.createElement("div");
    row.className = "row";

    const openBtn = document.createElement("button");
    openBtn.className = "pri";
    openBtn.textContent = "開啟檔案";
    openBtn.onclick = () => triggerPickFiles();

    const sampleBtn = document.createElement("button");
    sampleBtn.textContent = "載入範例文件";
    sampleBtn.onclick = () => loadSample();

    row.append(openBtn, sampleBtn);
    box.append(p, row);
    doc.innerHTML = "";
    doc.append(box);
  }

  function loadSample() {
    state.isSample = true;
    const id = "sample:範例文件.md";
    state.readingList.set(id, {
      id,
      name: "範例文件.md",
      kind: "sample",
      cached: false,
      text: () => Promise.resolve(MDV.SAMPLE)
    });
    renderSidebar();
    MDV.openFile(id);
  }

  function makeItemButton(id, label, opts = {}) {
    const b = document.createElement("button");
    b.className = "item";
    b.dataset.path = id;
    b.title = opts.title || id;

    const span = document.createElement("span");
    span.className = "item-label";
    span.textContent = label;
    b.append(span);

    if (opts.sub) {
      const sub = document.createElement("span");
      sub.className = "item-sub";
      sub.textContent = opts.sub;
      b.append(sub);
    }

    if (opts.cached) {
      const tag = document.createElement("span");
      tag.className = "item-tag";
      tag.textContent = "快取";
      b.append(tag);
    }

    b.onclick = () => {
      if (MDV.setTreeCursor) MDV.setTreeCursor(b);
      MDV.openFile(id);
      $("#side").classList.remove("open");
    };
    return b;
  }

  function renderReadingList(q) {
    const box = $("#readingList");
    const sec = $("#readingSec");
    box.innerHTML = "";

    const entries = [...state.readingList.values()];
    if (sec) sec.hidden = entries.length === 0;
    if (!entries.length) return;

    const nameCounts = new Map();
    for (const e of entries) nameCounts.set(e.name, (nameCounts.get(e.name) || 0) + 1);

    const filtered = q ? entries.filter(e => e.name.toLowerCase().includes(q) || (e.subtitle && e.subtitle.toLowerCase().includes(q))) : entries;
    for (const entry of filtered) {
      const row = document.createElement("div");
      row.className = "item-row";

      const isDup = nameCounts.get(entry.name) > 1;
      const sub = isDup ? (entry.subtitle || formatShortTime(entry.cachedAt) || "另一份") : "";
      const titleParts = [entry.name];
      if (sub) titleParts.push(sub);
      if (entry.cached) titleParts.push("快取快照");

      const btn = makeItemButton(entry.id, entry.name, {
        title: titleParts.join(" — "),
        sub,
        cached: entry.cached
      });

      const del = document.createElement("button");
      del.className = "item-del";
      del.title = "從閱讀清單移除";
      del.setAttribute("aria-label", "移除 " + entry.name);
      del.textContent = "✕";
      del.onclick = async e => {
        e.stopPropagation();
        const wasCur = state.cur === entry.id;
        await ctx.removeReadingItem(entry.id);
        renderSidebar();
        if (wasCur) {
          const next = [...state.readingList.keys()][0] || firstFolderFile();
          if (next) MDV.openFile(next);
          else renderEmptyWelcome();
        }
      };

      row.append(btn, del);
      box.append(row);
    }
  }

  function renderFolderTree(q) {
    const box = $("#tree");
    const sec = $("#folderSec");
    box.innerHTML = "";

    const paths = [...state.folderFiles.keys()].filter(isShown).sort(byPath);
    if (sec) sec.hidden = state.folderFiles.size === 0;
    if (!paths.length) {
      if (state.folderFiles.size) {
        const hint = document.createElement("div");
        hint.className = "tree-hint";
        hint.textContent = "沒有可列出的檔案，可在 ⚙ 設定調整檔案類型。";
        box.append(hint);
      }
      return;
    }

    if (q) {
      paths.filter(p => p.toLowerCase().includes(q)).forEach(p => box.append(makeItemButton(p, p)));
      return;
    }

    const tree = {};
    for (const p of paths) {
      const parts = p.split("/");
      let n = tree;
      parts.slice(0, -1).forEach(d => n = n[d] = n[d] || {});
      n[parts.at(-1)] = p;
    }
    (function walk(n, el, depth) {
      const keys = Object.keys(n).sort((a, b) => {
        const da = typeof n[a] === "object", db = typeof n[b] === "object";
        return da !== db ? (da ? -1 : 1) : a.localeCompare(b, "zh-Hant", { numeric: true });
      });
      for (const k of keys) {
        if (typeof n[k] === "string") el.append(makeItemButton(n[k], k));
        else {
          const d = document.createElement("details");
          d.open = depth < 2;
          const s = document.createElement("summary");
          s.textContent = "📁 " + k;
          d.append(s);
          walk(n[k], d, depth + 1);
          el.append(d);
        }
      }
    })(tree, box, 0);
  }

  function renderSidebar() {
    const q = $("#q").value.trim().toLowerCase();
    renderReadingList(q);
    renderFolderTree(q);
    markActive();
  }

  async function addSingleFiles(fileItems) {
    let firstId = null;
    for (const item of fileItems) {
      const file = item.file || item;
      const handle = item.handle || null;
      if (!isViewable(file.name)) continue;
      const id = await ctx.addSingleFile(file, handle, { save: false });
      if (!firstId) firstId = id;
    }
    if (!firstId) return;
    await ctx.saveSnapshot();
    $("#q").value = "";
    renderSidebar();
    await MDV.openFile(firstId);
  }

  async function applyMountedFolder(map, opts = {}) {
    ctx.mountFolder(map, { replace: !opts.expand });
    $("#q").value = "";
    renderSidebar();

    if (opts.expand) {
      const srcId = opts.sourceId || state.cur;
      if (opts.pendingHref && srcId) {
        const r = ctx.resolveRelative(srcId, opts.pendingHref);
        if (r.id && r.entry) {
          // 目標可能是 PDF 等不在本頁顯示的格式，先重繪來源文件讓連結與圖片生效
          if (!isViewable(r.entry.name) && ctx.has(srcId)) await MDV.reopenFile(srcId);
          await MDV.openLinked(r.id, r.hash, srcId);
          return;
        }
        MDV.showContextBanner({
          message: "在剛加入的資料夾中仍找不到「" + opts.pendingHref + "」，可再選取更上層資料夾加入 Context。",
          allowSinglePick: isViewable(opts.pendingHref.split(/[?#]/)[0]),
          expandOpts: opts
        });
        return;
      }
      if (srcId && ctx.has(srcId)) {
        await MDV.reopenFile(srcId);
      }
      return;
    }

    const target = (opts.preferredFile && state.folderFiles.has(opts.preferredFile) && !isPdf(opts.preferredFile))
      ? opts.preferredFile
      : firstFolderFile();
    if (!target) {
      if (!state.cur) {
        $("#doc").innerHTML = '<div class="empty-box"><p>此資料夾內沒有可列出的檔案。可在左上角 ⚙ 設定調整要列出的檔案類型。</p></div>';
        $("#toc").innerHTML = "";
      }
      return;
    }
    await MDV.openFile(target);
  }

  async function triggerPickFiles() {
    if (global.showOpenFilePicker) {
      try {
        const handles = await global.showOpenFilePicker({
          multiple: true,
          types: [{
            description: "Markdown、JSON 與圖片",
            accept: {
              "text/markdown": [".md", ".markdown"],
              "application/json": [".json"],
              "image/*": [".png", ".jpg", ".jpeg", ".svg", ".gif", ".webp"]
            }
          }]
        });
        const items = [];
        for (const h of handles) {
          items.push({ file: await h.getFile(), handle: h });
        }
        await addSingleFiles(items);
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }
    $("#pickFile").click();
  }

  async function triggerPickFolder(opts = {}) {
    pendingContextExpand = opts.expand ? opts : null;
    if (global.showDirectoryPicker) {
      try {
        const handle = await global.showDirectoryPicker({ mode: "read" });
        const prev = getLastMeta();
        const preferred = !opts.expand && prev && prev.dirName === handle.name ? prev.lastFile : null;
        state.isSample = false;
        setLastMeta(opts.expand ? { dirName: handle.name } : { dirName: handle.name, lastFile: preferred });
        try { await idbSet("dirHandle", handle); } catch {}
        const map = await readDirHandle(handle);
        pendingContextExpand = null;
        await applyMountedFolder(map, { ...opts, preferredFile: preferred });
        return;
      } catch (e) {
        pendingContextExpand = null;
        if (e && e.name === "AbortError") return;
      }
    }
    $("#pick").click();
  }

  function expandContext(opts = {}) {
    triggerPickFolder({ ...opts, expand: true });
  }

  async function recoverFolderContext(targetId) {
    let handle = null;
    if (global.showDirectoryPicker) {
      try { handle = await idbGet("dirHandle"); } catch {}
    }
    if (handle) {
      try {
        let perm = await handle.queryPermission({ mode: "read" });
        if (perm !== "granted") perm = await handle.requestPermission({ mode: "read" });
        if (perm === "granted") {
          state.isSample = false;
          const map = await readDirHandle(handle);
          await applyMountedFolder(map, {
            expand: Boolean(state.cur && state.readingList.has(state.cur)),
            sourceId: state.cur,
            preferredFile: targetId
          });
          if (targetId && ctx.has(targetId)) await MDV.openFile(targetId);
          return true;
        }
      } catch (err) {
        console.error(err);
      }
    }
    triggerPickFolder({ expand: Boolean(state.cur && state.readingList.has(state.cur)), sourceId: state.cur, preferredFile: targetId });
    return false;
  }

  function bindDragAndDrop() {
    const overlay = $("#dropOverlay");
    let dragDepth = 0;

    window.addEventListener("dragenter", e => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      dragDepth++;
      if (overlay) overlay.hidden = false;
    });

    window.addEventListener("dragover", e => {
      if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });

    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && overlay) overlay.hidden = true;
    });

    window.addEventListener("drop", async e => {
      e.preventDefault();
      dragDepth = 0;
      if (overlay) overlay.hidden = true;

      const dt = e.dataTransfer;
      if (!dt) return;

      // 必須在任何 await 之前同步取出 files / items，否則非同步後瀏覽器會清空 dataTransfer
      const rawFiles = dt.files ? [...dt.files] : [];
      const fileItems = dt.items ? [...dt.items].filter(i => i.kind === "file") : [];
      const handlePromises = fileItems
        .filter(i => typeof i.getAsFileSystemHandle === "function")
        .map(i => i.getAsFileSystemHandle().catch(() => null));
      const fsEntries = fileItems
        .map(i => (typeof i.webkitGetAsEntry === "function" ? i.webkitGetAsEntry() : null))
        .filter(Boolean);

      const folderMap = new Map();
      const singleFiles = [];

      // 1. 優先嘗試 File System Access Handle（localhost/https 下拖放單檔也能支援自動監聽與 isSameEntry）
      if (handlePromises.length) {
        const handles = (await Promise.all(handlePromises)).filter(Boolean);
        for (const h of handles) {
          if (h.kind === "directory") {
            await readDirHandle(h, h.name, folderMap);
          } else if (h.kind === "file") {
            try {
              const file = await h.getFile();
              if (file && isViewable(file.name)) singleFiles.push({ file, handle: h });
            } catch {}
          }
        }
      }

      // 2. 退回 webkitGetAsEntry（支援 file:// 或其他瀏覽器拖放資料夾／單檔）
      if (!folderMap.size && !singleFiles.length && fsEntries.length) {
        for (const ent of fsEntries) {
          if (ent.isDirectory) {
            await readFsEntry(ent, "", folderMap);
          } else if (ent.isFile) {
            const file = await new Promise(res => ent.file(res, () => res(null)));
            if (file && isViewable(file.name)) singleFiles.push({ file, handle: null });
          }
        }
      }

      // 3. 最後退回同步快照的 dt.files（避免 file:// 下 webkitGetAsEntry 回傳 null 或失敗時毫無反應）
      if (!folderMap.size && !singleFiles.length && rawFiles.length) {
        for (const f of rawFiles) {
          if (isViewable(f.name)) singleFiles.push({ file: f, handle: null });
        }
      }

      if (folderMap.size) {
        // 若目前正在閱讀單檔，拖進資料夾視為擴大 Context（不覆蓋當前單檔，並重整圖片/連結）
        const isReadingSingle = state.cur && state.readingList.has(state.cur);
        await applyMountedFolder(folderMap, { expand: isReadingSingle, sourceId: state.cur });
      }
      if (singleFiles.length) {
        await addSingleFiles(singleFiles);
      }
    });
  }

  function bindControls() {
    $("#pickFileBtn").onclick = () => triggerPickFiles();
    $("#pickBtn").onclick = () => triggerPickFolder({ expand: false });

    $("#pickFile").onchange = async e => {
      const files = [...e.target.files];
      e.target.value = "";
      await addSingleFiles(files);
    };

    $("#pick").onchange = async e => {
      const m = new Map();
      let dirName = "";
      for (const f of e.target.files) {
        const p = f.webkitRelativePath || f.name;
        if (!dirName && f.webkitRelativePath) dirName = f.webkitRelativePath.split("/")[0];
        if (/(^|\/)(node_modules|\.git)\//.test(p)) continue;
        m.set(p, { id: p, name: f.name, kind: "folder", cached: false, file: f, text: () => f.text() });
      }
      e.target.value = "";
      const expandOpts = pendingContextExpand;
      pendingContextExpand = null;
      state.isSample = false;

      if (expandOpts) {
        await applyMountedFolder(m, expandOpts);
        return;
      }

      const prev = getLastMeta();
      const preferred = dirName && prev && prev.dirName === dirName ? prev.lastFile : null;
      if (dirName) setLastMeta({ dirName, lastFile: preferred });
      await applyMountedFolder(m, { expand: false, preferredFile: preferred });
    };

    $("#backBtn").onclick = () => MDV.goBack();

    $("#clearListBtn").onclick = async () => {
      await ctx.clearReadingList();
      renderSidebar();
      if (!state.cur) {
        const next = firstFolderFile();
        if (next) MDV.openFile(next);
        else renderEmptyWelcome();
      }
    };

    $("#clearFolderBtn").onclick = () => {
      ctx.clearFolders();
      renderSidebar();
      if (!state.cur) {
        const next = [...state.readingList.keys()][0];
        if (next) MDV.openFile(next);
        else renderEmptyWelcome();
      } else {
        MDV.openFile(state.cur);
      }
    };

    $("#q").oninput = renderSidebar;
    $("#menu").onclick = () => $("#side").classList.toggle("open");
    $("#themeBtn").onclick = async () => {
      root.dataset.theme = isDark() ? "light" : "dark";
      updateThemeIcon();
      if (state.cur) {
        await MDV.reopenFile(state.cur);
      }
    };

    // 手動捲動文章時同步本頁大綱高亮（F/V 程式平滑捲動期間鎖定，避免高亮顫動）
    const scroller = $("#scroller");
    const unlockManual = () => { if (MDV.unlockTocSync) MDV.unlockTocSync(); };
    scroller.addEventListener("wheel", unlockManual, { passive: true });
    scroller.addEventListener("touchstart", unlockManual, { passive: true });
    scroller.addEventListener("pointerdown", unlockManual, { passive: true });
    scroller.addEventListener("keydown", e => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) unlockManual();
    });

    let scrollRaf = 0;
    scroller.addEventListener("scroll", () => {
      if (performance.now() < (state.tocLockUntil || 0)) return;
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (performance.now() < (state.tocLockUntil || 0)) return;
        const idx = MDV.computeActiveTocIndex();
        if (idx >= 0) MDV.syncTocHighlight(idx);
      });
    }, { passive: true });

    bindDragAndDrop();
  }

  async function initLastDirPrompt() {
    const meta = getLastMeta();
    let handle = null;
    if (global.showDirectoryPicker) {
      try { handle = await idbGet("dirHandle"); } catch {}
    }
    const dirName = (handle && handle.name) || (meta && meta.dirName);
    if (!dirName) {
      renderEmptyWelcome();
      return;
    }

    const doc = $("#doc");
    const box = document.createElement("div");
    box.className = "prompt-box";
    const h2 = document.createElement("h2");
    h2.textContent = "載入上次開啟的資料夾？";
    const p = document.createElement("p");
    p.textContent = "目錄：「" + dirName + "」" + (meta && meta.lastFile ? "（上次閱讀：" + meta.lastFile + "）" : "");
    if (!handle) p.textContent += "。受限於瀏覽器安全限制，請重新選擇該資料夾。";
    const row = document.createElement("div");
    row.className = "row";
    const ok = document.createElement("button");
    ok.className = "pri";
    ok.textContent = handle ? "載入上次目錄" : "重新選擇資料夾";
    const skip = document.createElement("button");
    skip.textContent = "略過";
    skip.onclick = () => renderEmptyWelcome();
    ok.onclick = async () => {
      if (handle) {
        try {
          let perm = await handle.queryPermission({ mode: "read" });
          if (perm !== "granted") perm = await handle.requestPermission({ mode: "read" });
          if (perm !== "granted") return;
          state.isSample = false;
          await applyMountedFolder(await readDirHandle(handle), { expand: false, preferredFile: meta && meta.lastFile });
        } catch (err) {
          console.error(err);
          $("#pick").click();
        }
      } else {
        $("#pick").click();
      }
    };
    row.append(skip, ok);
    box.append(h2, p, row);
    doc.innerHTML = "";
    doc.append(box);
  }

  async function initStartup() {
    updateThemeIcon();
    const restoredId = await ctx.loadSnapshot();
    if (restoredId) {
      renderSidebar();
      await MDV.openFile(restoredId);

      // 若之前有掛載過資料夾 Context，嘗試靜默恢復或提示一鍵重新授權
      const meta = getLastMeta();
      let dirHandle = null;
      if (global.showDirectoryPicker) {
        try { dirHandle = await idbGet("dirHandle"); } catch {}
      }
      const dirName = (dirHandle && dirHandle.name) || (meta && meta.dirName);
      if (dirHandle) {
        try {
          const perm = await dirHandle.queryPermission({ mode: "read" });
          if (perm === "granted") {
            await applyMountedFolder(await readDirHandle(dirHandle), { expand: true, sourceId: restoredId });
            return;
          }
        } catch {}
      }
      if (dirName) {
        MDV.showContextBanner({
          message: "偵測到上次掛載的資料夾 Context「" + dirName + "」，瀏覽器重開後需重新授權即可恢復存取。",
          primaryLabel: dirHandle ? "恢復資料夾 Context" : "重新選取資料夾",
          onPrimary: () => recoverFolderContext()
        });
      }
      return;
    }
    await initLastDirPrompt();
  }

  function stopLiveWatch() {
    if (liveTimer) {
      clearTimeout(liveTimer);
      liveTimer = 0;
    }
  }

  async function checkLiveWatchOnce() {
    if (!state.liveWatch || !state.cur) return;
    const id = state.cur;
    const entry = ctx.getEntry(id);
    if (!entry || !entry.handle) return;

    try {
      const perm = await entry.handle.queryPermission({ mode: "read" });
      if (perm !== "granted") return;
      const file = await entry.handle.getFile();
      if (typeof entry.lastModified !== "number" || typeof entry.size !== "number") {
        entry.lastModified = file.lastModified;
        entry.size = file.size;
        return;
      }
      if (file.lastModified === entry.lastModified && file.size === entry.size) return;

      if (entry.kind === "single") {
        await ctx.addSingleFile(file, entry.handle);
        renderSidebar();
      } else {
        entry.lastModified = file.lastModified;
        entry.size = file.size;
        entry.file = file;
        entry.text = () => file.text();
      }
      if (state.cur === id) {
        await MDV.reopenFile(id);
      }
    } catch (err) {
      console.debug("checkLiveWatchOnce failed:", err);
    }
  }

  function scheduleLiveWatch() {
    stopLiveWatch();
    if (!state.liveWatch || document.hidden) return;
    liveTimer = setTimeout(async () => {
      liveTimer = 0;
      await checkLiveWatchOnce();
      scheduleLiveWatch();
    }, 800);
  }

  async function toggleLiveWatch() {
    const next = !state.liveWatch;
    if (next && state.cur) {
      const entry = ctx.getEntry(state.cur);
      if (entry && entry.handle) {
        try {
          let perm = await entry.handle.queryPermission({ mode: "read" });
          if (perm !== "granted") perm = await entry.handle.requestPermission({ mode: "read" });
          if (perm !== "granted") return;
          if (entry.cached && entry.kind === "single") {
            const ok = await ctx.refreshSingleEntry(state.cur);
            if (ok) {
              renderSidebar();
              await MDV.reopenFile(state.cur);
            }
          }
        } catch (err) {
          console.debug("toggleLiveWatch permission failed:", err);
          return;
        }
      }
    }
    state.liveWatch = next;
    if (state.cur && MDV.updateHeaderBar) {
      const entry = ctx.getEntry(state.cur);
      if (entry) MDV.updateHeaderBar(state.cur, entry);
    }
    if (state.liveWatch) scheduleLiveWatch();
    else stopLiveWatch();
  }

  document.addEventListener("visibilitychange", async () => {
    if (!state.liveWatch) return;
    if (document.hidden) {
      stopLiveWatch();
    } else {
      await checkLiveWatchOnce();
      scheduleLiveWatch();
    }
  });

  MDV.markActive = markActive;
  MDV.renderSidebar = renderSidebar;
  MDV.triggerPickFiles = triggerPickFiles;
  MDV.expandContext = expandContext;
  MDV.recoverFolderContext = recoverFolderContext;
  MDV.toggleLiveWatch = toggleLiveWatch;

  bindControls();
  if (MDV.initSettings) MDV.initSettings();
  if (MDV.initKeyboard) MDV.initKeyboard();
  initStartup();
})(window);
