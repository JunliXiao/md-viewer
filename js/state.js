(function (global) {
  "use strict";

  const STORE_KEY = "mdViewer.lastDir";
  const DB_NAME = "md-viewer-db";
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
    files: new Map(),
    cur: null,
    isSample: false,
    // 鍵盤導航狀態
    zone: null,        // "ctl" | "tree" | null
    ctlIndex: 0,
    treeCursorEl: null,
    tocIndex: -1
  };

  const $ = s => document.querySelector(s);
  const root = document.documentElement;
  const isDark = () => root.dataset.theme === "dark";
  const isMd = p => /\.(md|markdown)$/i.test(p);

  function getLastMeta() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { return null; }
  }

  function setLastMeta(patch) {
    try {
      const prev = getLastMeta() || {};
      localStorage.setItem(STORE_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch {}
  }

  function openDB() {
    return new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbGet(k) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const req = db.transaction("kv", "readonly").objectStore("kv").get(k);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }

  async function idbSet(k, v) {
    const db = await openDB();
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
          getFile: () => entry.getFile(),
          text: async () => (await entry.getFile()).text()
        });
      }
    }
    return map;
  }

  global.MDV = {
    SAMPLE,
    state,
    $,
    root,
    isDark,
    isMd,
    getLastMeta,
    setLastMeta,
    idbGet,
    idbSet,
    readDirHandle
  };
})(window);
