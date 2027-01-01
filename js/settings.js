(function (global) {
  "use strict";

  const MDV = global.MDV;
  const { state, $ } = MDV;
  const TYPES = [
    { type: "md", label: "Markdown" },
    { type: "json", label: "JSON" },
    { type: "image", label: "圖片" }
  ];

  const isOpen = () => !$("#settingsMenu").hidden;
  const menuItems = () => [...$("#settingsMenu").querySelectorAll("button")];

  // 關閉中的類型標出資料夾內的數量，避免誤以為檔案沒載入
  function refreshTypeItems() {
    const counts = {};
    for (const p of state.folderFiles.keys()) {
      const t = MDV.fileType(p);
      if (t) counts[t] = (counts[t] || 0) + 1;
    }
    for (const { type, label } of TYPES) {
      const btn = $("#settingsMenu [data-type=" + type + "]");
      const on = state.showTypes[type];
      btn.setAttribute("aria-checked", String(on));
      btn.textContent = label + (!on && counts[type] ? "（" + counts[type] + "）" : "");
    }
  }

  function toggleMenu(show) {
    $("#settingsMenu").hidden = !show;
    $("#settingsBtn").setAttribute("aria-expanded", String(show));
    if (!show) return;
    refreshTypeItems();
    menuItems()[0].focus();
  }

  // 回傳 true 表示按鍵已由選單接手
  function handleSettingsKey(e) {
    if (!isOpen() || e.ctrlKey || e.metaKey || e.altKey) return false;
    const up = e.key === "ArrowUp" || e.code === "KeyW";
    const down = e.key === "ArrowDown" || e.code === "KeyS";
    if (up || down) {
      e.preventDefault();
      const items = menuItems();
      const idx = items.indexOf(document.activeElement);
      const next = idx === -1 ? (down ? 0 : items.length - 1) : (idx + (down ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      toggleMenu(false);
      MDV.focusScroller();
    } else if (e.key === "?") {
      e.preventDefault();
      toggleMenu(false);
      MDV.toggleHelpModal(true);
    }
    return true; // Enter／Space 交給按鈕原生行為
  }

  function initSettings() {
    const menu = $("#settingsMenu");
    const btn = $("#settingsBtn");
    const box = $("#settingsTypes");
    for (const { type } of TYPES) {
      const item = document.createElement("button");
      item.dataset.type = type;
      item.setAttribute("role", "menuitemcheckbox");
      item.onclick = () => {
        MDV.setShowType(type, !state.showTypes[type]);
        refreshTypeItems();
        MDV.renderSidebar();
      };
      box.append(item);
    }

    btn.onclick = () => toggleMenu(!isOpen());
    $("#kbdHelpBtn").onclick = () => {
      toggleMenu(false);
      MDV.toggleHelpModal(true);
    };
    const closeIfOutside = e => {
      if (isOpen() && !menu.contains(e.target) && !btn.contains(e.target)) toggleMenu(false);
    };
    document.addEventListener("pointerdown", closeIfOutside);
    document.addEventListener("focusin", closeIfOutside);
  }

  MDV.initSettings = initSettings;
  MDV.handleSettingsKey = handleSettingsKey;
})(window);
