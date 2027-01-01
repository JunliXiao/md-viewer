(function (global) {
  "use strict";

  const STORE_KEY = "mdViewer.lastDir";
  const DB_NAME = "md-viewer-db";
  const SNAPSHOT_KEY = "readingListSnapshot";
  const HANDLES_KEY = "readingListHandles";
  const CUR_KEY = "readingListCur";
  const SETTINGS_KEY = "mdViewer.settings";
  const MAX_CACHE_BYTES = 5 * 1024 * 1024;
  const MAX_IMAGE_CACHE_BYTES = 20 * 1024 * 1024;
  const IMAGE_MIME = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    svg: "image/svg+xml",
    gif: "image/gif",
    webp: "image/webp"
  };
  const F = "`".repeat(3);

  const SAMPLE = [
    "# 範例文件",
    "",
    "支援表格、程式碼、Mermaid 與 LaTeX 公式：",
    "",
    "| 項目 | 說明 |",
    "| :--- | :--- |",
    "| Rerun | 特定日重跑 |",
    "| Reset | 全量重置 |",
    "",
    F + "mermaid",
    "flowchart TD",
    "  A([開始]) --> B{模式?}",
    "  B -- Rerun --> C[SRC_rerun]",
    "  B -- Reset --> D[SRC_reset]",
    "  C --> E([完成])",
    "  D --> E",
    F,
    "",
    "## 小節",
    "",
    "內容與 `inline code`，以及行內公式 $E = mc^2$ 與區塊公式：",
    "",
    "$$",
    "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}",
    "$$",
    ""
  ].join("\n");

  const state = {
    readingList: new Map(), // id ("single:<name>") -> entry
    folderFiles: new Map(), // relativePath -> entry
    cur: null,
    isSample: false,
    liveWatch: false,
    showTypes: { md: true, json: true, image: false }, // 資料夾樹要列出的檔案類型
    objectUrls: [],
    backStack: [], // 經由文章連結跳轉的來源 { id, top }，從其他途徑開檔即清空
    // 鍵盤導航狀態
    zone: null,        // "ctl" | "tree" | null
    ctlIndex: 0,
    treeCursorEl: null,
    tocIndex: -1,
    tocLockUntil: 0
  };

  const $ = s => document.querySelector(s);
  const root = document.documentElement;
  const isDark = () => root.dataset.theme === "dark";
  const isMd = p => /\.(md|markdown)$/i.test(p);
  const imageMime = p => IMAGE_MIME[(/\.([^./]+)$/.exec(p) || ["", ""])[1].toLowerCase()] || "";
  const isImage = p => Boolean(imageMime(p));
  const isJson = p => /\.json$/i.test(p);
  const isPdf = p => /\.pdf$/i.test(p);
  const fileType = p => (isMd(p) ? "md" : isJson(p) ? "json" : isImage(p) ? "image" : null);
  const isViewable = p => fileType(p) !== null;

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      for (const k of Object.keys(state.showTypes)) {
        if (saved && saved.showTypes && typeof saved.showTypes[k] === "boolean") state.showTypes[k] = saved.showTypes[k];
      }
    } catch {}
  }

  function setShowType(type, on) {
    state.showTypes[type] = on;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ showTypes: state.showTypes })); } catch {}
  }

  function getLastMeta() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { return null; }
  }

  function setLastMeta(patch) {
    try {
      const prev = getLastMeta() || {};
      localStorage.setItem(STORE_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch {}
  }

  let dbPromise = null;

  function openDB() {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => { dbPromise = null; };
        res(db);
      };
      req.onerror = () => {
        dbPromise = null;
        rej(req.error);
      };
    });
    return dbPromise;
  }

  async function idbGet(k) {
    const db = await openDB();
    if (!db) return undefined;
    return new Promise((res, rej) => {
      const req = db.transaction("kv", "readonly").objectStore("kv").get(k);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbSet(k, v) {
    const db = await openDB();
    if (!db) return;
    return new Promise((res, rej) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(v, k);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }

  async function readDirHandle(dirHandle, prefix = dirHandle.name, map = new Map()) {
    for await (const [name, entry] of dirHandle.entries()) {
      if (name === "node_modules" || name === ".git") continue;
      const p = prefix + "/" + name;
      if (entry.kind === "directory") {
        await readDirHandle(entry, p, map);
      } else if (entry.kind === "file") {
        map.set(p, {
          id: p,
          name,
          kind: "folder",
          cached: false,
          handle: entry,
          getFile: () => entry.getFile(),
          text: async () => (await entry.getFile()).text()
        });
      }
    }
    return map;
  }

  function readFsEntry(fsEntry, prefix = "", map = new Map()) {
    return new Promise(resolve => {
      if (!fsEntry) return resolve(map);
      if (fsEntry.isFile) {
        const p = prefix ? prefix + "/" + fsEntry.name : fsEntry.name;
        fsEntry.file(f => {
          map.set(p, {
            id: p,
            name: fsEntry.name,
            kind: "folder",
            cached: false,
            file: f,
            text: () => f.text()
          });
          resolve(map);
        }, () => resolve(map));
      } else if (fsEntry.isDirectory) {
        if (fsEntry.name === "node_modules" || fsEntry.name === ".git") return resolve(map);
        const dirPath = prefix ? prefix + "/" + fsEntry.name : fsEntry.name;
        const reader = fsEntry.createReader();
        const all = [];
        const readBatch = () => {
          reader.readEntries(async entries => {
            if (!entries.length) {
              for (const child of all) await readFsEntry(child, dirPath, map);
              resolve(map);
              return;
            }
            all.push(...entries);
            readBatch();
          }, () => resolve(map));
        };
        readBatch();
      } else {
        resolve(map);
      }
    });
  }

  function normalizeHref(raw) {
    let s = (raw || "").trim();
    let hash = "";
    const hashIdx = s.indexOf("#");
    if (hashIdx >= 0) {
      hash = s.slice(hashIdx);
      s = s.slice(0, hashIdx);
    }
    const qIdx = s.indexOf("?");
    if (qIdx >= 0) s = s.slice(0, qIdx);
    try { s = decodeURIComponent(s); } catch {}
    s = s.replace(/\\/g, "/");
    return { path: s, hash };
  }

  function resolveAgainstBase(basePath, relPath) {
    try {
      const encodedBase = basePath.split("/").map(encodeURIComponent).join("/");
      const u = new URL(relPath, "http://x/" + encodedBase);
      return decodeURIComponent(u.pathname.slice(1));
    } catch {
      return "";
    }
  }

  function extractH1(text) {
    const m = String(text || "").match(/^#\s+(.+?)(?:\s+#+)?\s*$/m);
    return m ? m[1].trim() : "";
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function sameBytes(a, b) {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a), y = new Uint8Array(b);
    return x.every((v, i) => v === y[i]);
  }

  // 圖片以記憶體中的 Blob 顯示，避免硬碟原檔變動後 File 失效；補上 MIME 以確保 SVG 可顯示
  function imageFields(name, data) {
    return {
      file: new Blob([data], { type: imageMime(name) }),
      cachedText: null,
      cachedData: data.byteLength <= MAX_IMAGE_CACHE_BYTES ? data : null,
      text: async () => ""
    };
  }

  function stripToSuffix(p) {
    let clean = p.replace(/^[a-zA-Z]:\//, "").replace(/^\/+/, "");
    while (clean.startsWith("./")) clean = clean.slice(2);
    while (clean.startsWith("../")) clean = clean.slice(3);
    return clean;
  }

  const ctx = {
    getEntry(id) {
      if (!id) return null;
      return state.readingList.get(id) || state.folderFiles.get(id) || null;
    },

    has(id) {
      return state.readingList.has(id) || state.folderFiles.has(id);
    },

    // opts.save = false：批次加入時由呼叫端最後統一存一次快照
    async addSingleFile(file, handle = null, opts = {}) {
      const data = isImage(file.name) ? await file.arrayBuffer() : null;
      const textContent = data ? "" : await file.text();
      const subtitle = extractH1(textContent);
      const size = typeof file.size === "number" ? file.size : textContent.length;
      let id = null;

      // 1. 有 FileSystemFileHandle 時，用 isSameEntry 精準判斷是否為同一份硬碟原檔
      if (handle && typeof handle.isSameEntry === "function") {
        for (const [existingId, existing] of state.readingList.entries()) {
          if (existing.handle && typeof existing.handle.isSameEntry === "function") {
            try {
              if (await existing.handle.isSameEntry(handle)) {
                id = existingId;
                break;
              }
            } catch {}
          }
        }
      }

      // 2. 無 handle（如 file:// 拖放）且同名：內容完全相同則去重更新，否則以雜湊區分並存
      if (!id && !handle) {
        for (const [existingId, existing] of state.readingList.entries()) {
          if (existing.name !== file.name || existing.handle) continue;
          if (data) {
            if (!sameBytes(data, existing.cachedData)) continue;
            id = existingId;
            break;
          }
          const prevText = typeof existing.cachedText === "string"
            ? existing.cachedText
            : await existing.text();
          if (prevText === textContent) {
            id = existingId;
            break;
          }
        }
      }

      if (!id) {
        const baseId = "single:" + file.name;
        if (!state.readingList.has(baseId)) {
          id = baseId;
        } else {
          const sig = hashString(file.name + ":" + size + ":" + (file.lastModified || 0));
          id = baseId + "#" + sig;
          let seq = 2;
          while (state.readingList.has(id)) id = baseId + "#" + sig + "-" + seq++;
        }
      }

      const entry = {
        id,
        name: file.name,
        subtitle,
        kind: "single",
        cached: false,
        cachedAt: Date.now(),
        lastModified: file.lastModified || 0,
        size,
        file,
        handle: handle || null,
        cachedText: textContent.length <= MAX_CACHE_BYTES ? textContent : null,
        text: async () => textContent,
        ...(data ? imageFields(file.name, data) : null)
      };
      state.readingList.set(id, entry);
      state.isSample = false;
      if (opts.save !== false) await ctx.saveSnapshot();
      return id;
    },

    async refreshSingleEntry(id) {
      const entry = state.readingList.get(id);
      if (!entry || !entry.handle) return false;
      try {
        let perm = await entry.handle.queryPermission({ mode: "read" });
        if (perm !== "granted") perm = await entry.handle.requestPermission({ mode: "read" });
        if (perm !== "granted") return false;
        const file = await entry.handle.getFile();
        await ctx.addSingleFile(file, entry.handle);
        return true;
      } catch (err) {
        console.debug("refreshSingleEntry failed:", err);
        return false;
      }
    },

    async removeReadingItem(id) {
      state.readingList.delete(id);
      if (state.cur === id) state.cur = null;
      await ctx.saveSnapshot();
    },

    async clearReadingList() {
      if (state.cur && state.readingList.has(state.cur)) state.cur = null;
      state.readingList.clear();
      await ctx.saveSnapshot();
    },

    mountFolder(map, opts = {}) {
      if (opts.replace) state.folderFiles.clear();
      for (const [k, v] of map.entries()) {
        state.folderFiles.set(k, v);
      }
    },

    clearFolders() {
      if (state.cur && state.folderFiles.has(state.cur) && !state.readingList.has(state.cur)) {
        state.cur = null;
      }
      state.folderFiles.clear();
    },

    resolveRelative(currentId, rawHref) {
      const { path: relPath, hash } = normalizeHref(rawHref);
      if (!relPath) return { id: null, entry: null, hash, raw: rawHref };

      const curEntry = ctx.getEntry(currentId);

      // 1. 目前文件本身就在已載入資料夾中：先做精確相對路徑解析
      if (curEntry && curEntry.kind === "folder") {
        const direct = resolveAgainstBase(currentId, relPath);
        if (direct && state.folderFiles.has(direct)) {
          return { id: direct, entry: state.folderFiles.get(direct), hash, raw: rawHref };
        }
      }

      // 2. 若目前是單檔，但已載入資料夾中有同名檔案：以該檔案路徑為錨點解析相對路徑
      if (curEntry && curEntry.kind === "single" && state.folderFiles.size) {
        const curNameLower = curEntry.name.toLowerCase();
        for (const [fPath, fEntry] of state.folderFiles.entries()) {
          if (fEntry.name.toLowerCase() === curNameLower) {
            const anchored = resolveAgainstBase(fPath, relPath);
            if (anchored && state.folderFiles.has(anchored)) {
              return { id: anchored, entry: state.folderFiles.get(anchored), hash, raw: rawHref };
            }
          }
        }
      }

      // 3. 退回：在已載入資料夾中以尾段路徑比對（支援單檔或跨層資源）
      const suffix = stripToSuffix(relPath);
      if (suffix) {
        const suffixLower = suffix.toLowerCase();
        const slashSuffix = "/" + suffixLower;
        for (const [fPath, fEntry] of state.folderFiles.entries()) {
          const pLower = fPath.toLowerCase();
          if (pLower === suffixLower || pLower.endsWith(slashSuffix)) {
            return { id: fPath, entry: fEntry, hash, raw: rawHref };
          }
        }

        // 4. 若目標是可顯示的檔案，檢查是否已在單檔閱讀清單中
        const baseName = suffix.split("/").pop().toLowerCase();
        if (isViewable(baseName)) {
          for (const [rId, rEntry] of state.readingList.entries()) {
            if (rEntry.name.toLowerCase() === baseName) {
              return { id: rId, entry: rEntry, hash, raw: rawHref };
            }
          }
        }
      }

      return { id: null, entry: null, hash, raw: rawHref };
    },

    // 只記錄目前閱讀的單檔，不重寫整份快取
    async saveCurrent() {
      const curSingle = state.cur && state.readingList.has(state.cur) ? state.cur : null;
      try {
        await idbSet(CUR_KEY, curSingle);
      } catch (err) {
        console.debug("saveCurrent failed:", err);
      }
    },

    async saveSnapshot() {
      const items = [];
      const handles = {};
      for (const [id, entry] of state.readingList.entries()) {
        if (entry.kind !== "single") continue;
        if (typeof entry.cachedText === "string" || entry.cachedData) {
          items.push({
            id,
            name: entry.name,
            subtitle: entry.subtitle || "",
            ...(entry.cachedData ? { data: entry.cachedData } : { text: entry.cachedText }),
            lastModified: entry.lastModified || 0,
            size: entry.size || 0,
            cachedAt: entry.cachedAt || Date.now()
          });
        }
        if (entry.handle) handles[id] = entry.handle;
      }
      await ctx.saveCurrent();
      try {
        await idbSet(SNAPSHOT_KEY, { items });
      } catch (err) {
        console.debug("saveSnapshot failed:", err);
      }
      try {
        await idbSet(HANDLES_KEY, handles);
      } catch (err) {
        console.debug("saveSnapshot handles failed:", err);
      }
    },

    async loadSnapshot() {
      let snap = null;
      let handles = {};
      let cur;
      try { snap = await idbGet(SNAPSHOT_KEY); } catch (err) { console.debug("loadSnapshot failed:", err); }
      try { handles = (await idbGet(HANDLES_KEY)) || {}; } catch (err) { console.debug("loadSnapshot handles failed:", err); }
      try { cur = await idbGet(CUR_KEY); } catch (err) { console.debug("loadSnapshot cur failed:", err); }
      if (!snap || !Array.isArray(snap.items) || !snap.items.length) return null;

      for (const item of snap.items) {
        const handle = handles[item.id] || null;
        state.readingList.set(item.id, {
          id: item.id,
          name: item.name,
          subtitle: item.subtitle || extractH1(item.text),
          kind: "single",
          cached: true,
          cachedAt: item.cachedAt || 0,
          lastModified: item.lastModified || 0,
          size: item.size || (item.text ? item.text.length : 0),
          file: null,
          handle,
          cachedText: item.text,
          text: async () => item.text,
          ...(item.data ? imageFields(item.name, item.data) : null)
        });
      }
      if (cur === undefined) cur = snap.cur; // 相容舊版快照
      return cur && state.readingList.has(cur)
        ? cur
        : snap.items[0].id;
    }
  };

  loadSettings();

  global.MDV = {
    SAMPLE,
    state,
    ctx,
    $,
    root,
    isDark,
    isMd,
    isImage,
    isPdf,
    isJson,
    imageMime,
    fileType,
    isViewable,
    setShowType,
    getLastMeta,
    setLastMeta,
    idbGet,
    idbSet,
    readDirHandle,
    readFsEntry
  };
})(window);
