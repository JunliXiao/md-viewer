(function (global) {
  "use strict";

  const MDV = global.MDV;
  const { state, $, root, isDark, isMd, getLastMeta, setLastMeta, idbGet, idbSet, readDirHandle } = MDV;

  function markActive() {
    document.querySelectorAll(".item").forEach(b => b.classList.toggle("on", b.dataset.path === state.cur));
  }

  function item(path, label) {
    const b = document.createElement("button");
    b.className = "item";
    b.dataset.path = path;
    b.title = path;
    b.textContent = label;
    b.onclick = () => {
      if (MDV.setTreeCursor) MDV.setTreeCursor(b);
      MDV.openFile(path);
      $("#side").classList.remove("open");
    };
    return b;
  }

  function renderTree() {
    const q = $("#q").value.trim().toLowerCase();
    const box = $("#tree");
    box.innerHTML = "";
    const paths = [...state.files.keys()].filter(isMd).sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
    if (q) {
      paths.filter(p => p.toLowerCase().includes(q)).forEach(p => box.append(item(p, p)));
      markActive();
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
        if (typeof n[k] === "string") el.append(item(n[k], k));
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
    markActive();
  }

  function loadFiles(map, preferredFile) {
    state.files = map;
    $("#q").value = "";
    renderTree();
    const mds = [...state.files.keys()].filter(isMd).sort((a, b) => a.localeCompare(b, "zh-Hant", { numeric: true }));
    if (!mds.length) {
      $("#doc").innerHTML = '<p class="empty">此資料夾內沒有 .md 檔案。</p>';
      $("#toc").innerHTML = "";
      return;
    }
    const target = (preferredFile && state.files.has(preferredFile))
      ? preferredFile
      : (mds.find(p => /(^|\/)readme\.md$/i.test(p)) || mds[0]);
    MDV.openFile(target);
  }

  function bindControls() {
    $("#pickBtn").onclick = async () => {
      if (global.showDirectoryPicker) {
        try {
          const handle = await global.showDirectoryPicker({ mode: "read" });
          const prev = getLastMeta();
          const preferred = prev && prev.dirName === handle.name ? prev.lastFile : null;
          state.isSample = false;
          setLastMeta({ dirName: handle.name, lastFile: preferred });
          try { await idbSet("dirHandle", handle); } catch {}
          loadFiles(await readDirHandle(handle), preferred);
          return;
        } catch (e) {
          if (e && e.name === "AbortError") return;
        }
      }
      $("#pick").click();
    };

    $("#pick").onchange = e => {
      const m = new Map();
      let dirName = "";
      for (const f of e.target.files) {
        const p = f.webkitRelativePath || f.name;
        if (!dirName && f.webkitRelativePath) dirName = f.webkitRelativePath.split("/")[0];
        if (/(^|\/)(node_modules|\.git)\//.test(p)) continue;
        m.set(p, { file: f, text: () => f.text() });
      }
      state.isSample = false;
      const prev = getLastMeta();
      const preferred = dirName && prev && prev.dirName === dirName ? prev.lastFile : null;
      if (dirName) setLastMeta({ dirName, lastFile: preferred });
      loadFiles(m, preferred);
    };

    $("#sampleBtn").onclick = () => {
      state.isSample = true;
      loadFiles(new Map([["範例/sample.md", { text: () => Promise.resolve(MDV.SAMPLE) }]]));
    };

    $("#q").oninput = renderTree;
    $("#menu").onclick = () => $("#side").classList.toggle("open");
    $("#themeBtn").onclick = async () => {
      root.dataset.theme = isDark() ? "light" : "dark";
      if (state.cur) {
        const y = $("#scroller").scrollTop;
        await MDV.openFile(state.cur);
        $("#scroller").scrollTop = y;
      }
    };

    // 手動捲動文章時同步本頁大綱高亮
    let scrollRaf = 0;
    $("#scroller").addEventListener("scroll", () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        const idx = MDV.computeActiveTocIndex();
        if (idx >= 0) MDV.syncTocHighlight(idx);
      });
    }, { passive: true });
  }

  async function initLastDirPrompt() {
    const meta = getLastMeta();
    let handle = null;
    if (global.showDirectoryPicker) {
      try { handle = await idbGet("dirHandle"); } catch {}
    }
    const dirName = (handle && handle.name) || (meta && meta.dirName);
    if (!dirName) return;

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
    skip.onclick = () => { doc.innerHTML = '<p class="empty">請按「選擇資料夾」，或先載入範例。</p>'; };
    ok.onclick = async () => {
      if (handle) {
        try {
          let perm = await handle.queryPermission({ mode: "read" });
          if (perm !== "granted") perm = await handle.requestPermission({ mode: "read" });
          if (perm !== "granted") return;
          state.isSample = false;
          loadFiles(await readDirHandle(handle), meta && meta.lastFile);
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

  MDV.markActive = markActive;
  bindControls();
  if (MDV.initKeyboard) MDV.initKeyboard();
  initLastDirPrompt();
})(window);
