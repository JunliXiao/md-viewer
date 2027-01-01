(function (global) {
  "use strict";

  const MDV = global.MDV;
  const CTL_SELECTORS = ["#pickFileBtn", "#pickBtn", "#themeBtn", "#settingsBtn", "#q"];

  function clearFocusHighlight() {
    document.querySelectorAll(".kbd-focus").forEach(el => el.classList.remove("kbd-focus"));
  }

  function focusScroller() {
    const scroller = MDV.$("#scroller");
    if (scroller) scroller.focus({ preventScroll: true });
  }

  function getCtlEls() {
    return CTL_SELECTORS.map(s => MDV.$(s)).filter(Boolean);
  }

  function setCtlFocus(idx) {
    const els = getCtlEls();
    if (!els.length) return;
    MDV.state.zone = "ctl";
    MDV.state.ctlIndex = (idx + els.length) % els.length;
    clearFocusHighlight();
    els[MDV.state.ctlIndex].classList.add("kbd-focus");
  }

  function getVisibleTreeNodes() {
    const nodes = [];
    const readingBox = MDV.$("#readingList");
    if (readingBox) {
      readingBox.querySelectorAll("button.item").forEach(btn => nodes.push(btn));
    }
    const walk = container => {
      if (!container) return;
      for (const child of container.children) {
        if (child.matches("button.item")) {
          nodes.push(child);
        } else if (child.matches("details")) {
          const sum = child.querySelector(":scope > summary");
          if (sum) nodes.push(sum);
          if (child.open) walk(child);
        }
      }
    };
    walk(MDV.$("#tree"));
    return nodes;
  }

  function setTreeCursor(el) {
    if (!el || !el.isConnected) return;
    MDV.state.zone = "tree";
    MDV.state.treeCursorEl = el;
    clearFocusHighlight();
    el.classList.add("kbd-focus");
    el.scrollIntoView({ block: "nearest" });
  }

  function moveTree(delta) {
    const nodes = getVisibleTreeNodes();
    if (!nodes.length) return;
    let idx = nodes.indexOf(MDV.state.treeCursorEl);
    if (idx === -1) {
      const active = MDV.$("#readingList .item.on, #tree .item.on");
      idx = active ? nodes.indexOf(active) : -1;
    }
    const next = idx === -1
      ? (delta > 0 ? 0 : nodes.length - 1)
      : Math.max(0, Math.min(nodes.length - 1, idx + delta));
    setTreeCursor(nodes[next]);
  }

  function treeExitDir() {
    const nodes = getVisibleTreeNodes();
    if (!nodes.length) return;
    const cur = MDV.state.treeCursorEl && MDV.state.treeCursorEl.isConnected
      ? MDV.state.treeCursorEl
      : nodes[0];
    if (cur.tagName === "SUMMARY" && cur.parentElement.open) {
      cur.parentElement.open = false;
      setTreeCursor(cur);
      return;
    }
    const parentDetails = cur.tagName === "SUMMARY"
      ? cur.parentElement.parentElement.closest("details")
      : cur.closest("details");
    if (parentDetails) {
      parentDetails.open = false;
      const sum = parentDetails.querySelector(":scope > summary");
      if (sum) setTreeCursor(sum);
    } else {
      setTreeCursor(cur);
    }
  }

  function treeEnterDir() {
    const nodes = getVisibleTreeNodes();
    if (!nodes.length) return;
    const cur = MDV.state.treeCursorEl && MDV.state.treeCursorEl.isConnected
      ? MDV.state.treeCursorEl
      : nodes[0];
    if (cur.tagName !== "SUMMARY") {
      if (cur.classList.contains("item")) {
        setTreeCursor(cur);
        MDV.openFile(cur.dataset.path);
        focusScroller();
      } else {
        setTreeCursor(cur);
      }
      return;
    }
    const details = cur.parentElement;
    if (!details.open) {
      details.open = true;
      setTreeCursor(cur);
    } else {
      const updated = getVisibleTreeNodes();
      const idx = updated.indexOf(cur);
      if (idx !== -1 && updated[idx + 1]) setTreeCursor(updated[idx + 1]);
    }
  }

  function triggerEnter() {
    if (MDV.state.zone === "ctl") {
      const els = getCtlEls();
      const target = els[MDV.state.ctlIndex];
      if (!target) return;
      if (target.tagName === "INPUT") target.focus();
      else target.click();
      return;
    }
    if (MDV.state.zone === "tree") {
      const cur = MDV.state.treeCursorEl;
      if (!cur || !cur.isConnected) return;
      if (cur.tagName === "SUMMARY") {
        cur.parentElement.open = !cur.parentElement.open;
      } else if (cur.classList.contains("item")) {
        MDV.openFile(cur.dataset.path);
        focusScroller();
      }
    }
  }

  function moveToc(delta) {
    const links = [...document.querySelectorAll("#toc a")];
    if (!links.length) return;
    const base = MDV.state.tocIndex >= 0 ? MDV.state.tocIndex : Math.max(0, MDV.computeActiveTocIndex());
    const next = Math.max(0, Math.min(links.length - 1, base + delta));
    const target = links[next];
    if (!target) return;
    const id = target.getAttribute("href").slice(1);
    const h = document.getElementById(id);
    if (MDV.lockTocSync) MDV.lockTocSync(800);
    MDV.syncTocHighlight(next);
    if (h) h.scrollIntoView({ behavior: "smooth" });
    focusScroller();
  }

  function toggleSidebar() {
    const app = MDV.$("#app");
    const side = MDV.$("#side");
    if (matchMedia("(max-width: 760px)").matches) {
      side.classList.toggle("open");
    } else {
      const collapsed = app.classList.toggle("collapsed");
      const btn = MDV.$("#sideToggle");
      if (btn) btn.textContent = collapsed ? "⇥" : "⇤";
    }
  }

  function toggleHelpModal(force) {
    const modal = MDV.$("#kbdModal");
    if (!modal) return;
    const show = typeof force === "boolean" ? force : modal.hidden;
    modal.hidden = !show;
  }

  const SHORTCUTS = [
    { group: "控制列導航", keys: "Q / E", desc: "左右選擇上方控制項（按鈕／搜尋框）", match: e => e.code === "KeyQ" || e.code === "KeyE", run: e => setCtlFocus(MDV.state.zone === "ctl" ? MDV.state.ctlIndex + (e.code === "KeyQ" ? -1 : 1) : 0) },
    { group: "控制列導航", keys: "Enter", desc: "觸發選中的控制項，或開啟選中的檔案", match: e => e.key === "Enter", run: () => triggerEnter() },
    { group: "檔案目錄導航", keys: "W / S", desc: "在檔案目錄中上下移動游標", match: e => e.code === "KeyW" || e.code === "KeyS", run: e => moveTree(e.code === "KeyW" ? -1 : 1) },
    { group: "檔案目錄導航", keys: "A / D", desc: "收合資料夾，或展開資料夾／開啟選中的檔案", match: e => e.code === "KeyA" || e.code === "KeyD", run: e => (e.code === "KeyA" ? treeExitDir() : treeEnterDir()) },
    { group: "本頁大綱與閱讀", keys: "F / V", desc: "跳至上一個／下一個大綱標題（免按 Enter）", match: e => e.code === "KeyF" || e.code === "KeyV", run: e => moveToc(e.code === "KeyF" ? -1 : 1) },
    { group: "本頁大綱與閱讀", keys: "R", desc: "返回連結來源文章，並回到原本的閱讀位置", match: e => e.code === "KeyR", run: () => { MDV.goBack(); focusScroller(); } },
    { group: "本頁大綱與閱讀", keys: "↑ ↓ ← →", desc: "瀏覽器原生捲動文章（不被快捷鍵攔截）", match: () => false, run: () => {} },
    { group: "介面與搜尋", keys: "/ 或 Ctrl/⌘+K", desc: "快速跳至檔名搜尋框", match: e => e.code === "Slash" && !e.shiftKey, run: () => MDV.$("#q").focus() },
    { group: "介面與搜尋", keys: "[", desc: "收合／展開左側邊欄", match: e => e.code === "BracketLeft", run: () => toggleSidebar() },
    { group: "介面與搜尋", keys: "? (Shift + /)", desc: "開啟／關閉快捷鍵說明視窗", match: e => e.key === "?", run: () => toggleHelpModal() },
    { group: "介面與搜尋", keys: "Esc", desc: "退出搜尋框、關閉說明視窗／設定選單或清除鍵盤高亮", match: e => e.key === "Escape", run: () => { toggleHelpModal(false); MDV.state.zone = null; clearFocusHighlight(); } }
  ];

  function renderHelpModal() {
    const body = MDV.$("#kbdBody");
    if (!body) return;
    body.innerHTML = "";
    const groups = new Map();
    for (const s of SHORTCUTS) {
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group).push(s);
    }
    for (const [name, list] of groups) {
      const g = document.createElement("div");
      g.className = "kbd-group";
      g.textContent = name;
      const box = document.createElement("div");
      box.className = "kbd-list";
      for (const item of list) {
        const row = document.createElement("div");
        row.className = "kbd-row";
        const desc = document.createElement("span");
        desc.textContent = item.desc;
        const kbd = document.createElement("kbd");
        kbd.textContent = item.keys;
        row.append(desc, kbd);
        box.append(row);
      }
      body.append(g, box);
    }
  }

  function initKeyboard() {
    renderHelpModal();

    const modal = MDV.$("#kbdModal");
    if (modal) {
      modal.onclick = e => { if (e.target === modal) toggleHelpModal(false); };
    }
    const closeBtn = MDV.$("#kbdClose");
    if (closeBtn) closeBtn.onclick = () => toggleHelpModal(false);
    const sideToggle = MDV.$("#sideToggle");
    if (sideToggle) sideToggle.onclick = () => toggleSidebar();

    document.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229) return;

      // Ctrl+K / Cmd+K 快速搜尋（跨 Win/macOS）
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        MDV.$("#q").focus();
        return;
      }

      // 設定選單開啟時由選單自行處理按鍵
      if (MDV.handleSettingsKey && MDV.handleSettingsKey(e)) return;

      // 放行所有系統／瀏覽器組合鍵（Cmd+W, Cmd+Q, Ctrl+F, Ctrl+S 等）
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const inEditable = e.target && e.target.closest("input, textarea, select, [contenteditable]");
      if (inEditable) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.target.blur();
          focusScroller();
        }
        return;
      }

      if (modal && !modal.hidden) {
        if (e.key === "Escape" || e.key === "?") {
          e.preventDefault();
          toggleHelpModal(false);
        }
        return;
      }

      for (const item of SHORTCUTS) {
        if (item.match(e)) {
          if (item.keys === "Enter" && !MDV.state.zone) return;
          e.preventDefault();
          item.run(e);
          return;
        }
      }
    });
  }

  MDV.initKeyboard = initKeyboard;
  MDV.toggleHelpModal = toggleHelpModal;
  MDV.focusScroller = focusScroller;
  MDV.setTreeCursor = setTreeCursor;
})(window);
