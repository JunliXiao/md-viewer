(function (global) {
  "use strict";

  const MDV = global.MDV;
  const MAX_DEPTH = 500;
  const CHUNK = 500;              // 每個物件／陣列一次列出的項目數
  const RENDER_BUDGET = 5000;     // 單次操作最多畫出的節點數，避免大檔卡住
  const AUTO_OPEN_ROWS = 300;     // 初次開啟時自動展開到約這個行數為止
  const LONG_STRING = 1000;
  const MAX_RAW_CHARS = 2 * 1024 * 1024;

  const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const WORD_RE = /[\w$.+-]+/y;

  class JsonError extends Error {
    constructor(message, index) {
      super(message);
      this.index = index;
    }
  }

  // 不使用 JSON.parse：保留數字原文（超長整數不失真）與重複的 key，並能指出錯誤位置。
  // 節點格式：{ type: "object" | "array", items: [{ key?, value }] } 或 { type: "string" | "number" | "literal", raw }
  function parseJson(text) {
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

    const fail = (message, at = i) => { throw new JsonError(message, Math.min(at, text.length)); };

    function skipSpace() {
      for (;;) {
        const c = text.charCodeAt(i);
        if (c === 32 || c === 10 || c === 13 || c === 9) i++;
        else return;
      }
    }

    function describe() {
      return i >= text.length ? "檔案在此提前結束" : "遇到「" + String.fromCodePoint(text.codePointAt(i)) + "」";
    }

    function readString() {
      const start = i++;
      for (;;) {
        const c = text.charCodeAt(i);
        if (c !== c) fail("字串缺少結尾的雙引號", start);
        if (c === 34) return text.slice(start, ++i);
        if (c < 32) fail(c === 10 || c === 13 ? "字串中途換行，可能缺少結尾的雙引號" : "字串內含未跳脫的控制字元");
        if (c !== 92) { i++; continue; }
        const esc = text[i + 1];
        if (esc === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) i += 6;
        else if (esc && '"\\/bfnrt'.includes(esc)) i += 2;
        else fail("無效的跳脫字元");
      }
    }

    function readValue(depth) {
      if (depth > MAX_DEPTH) fail("巢狀超過 " + MAX_DEPTH + " 層");
      skipSpace();
      const ch = text[i];
      if (ch === "{" || ch === "[") return readContainer(ch === "{", depth);
      if (ch === '"') return { type: "string", raw: readString() };

      WORD_RE.lastIndex = i;
      const word = (WORD_RE.exec(text) || [""])[0];
      if (word === "true" || word === "false" || word === "null") {
        i += word.length;
        return { type: "literal", raw: word };
      }
      NUMBER_RE.lastIndex = i;
      const num = (NUMBER_RE.exec(text) || [""])[0];
      if (num && num === word) {
        i += num.length;
        return { type: "number", raw: num };
      }
      if (word) fail("「" + word.slice(0, 40) + "」不是有效的值");
      if (ch === "/") fail("標準 JSON 不支援註解");
      return fail("這裡應該要有一個值，但" + describe());
    }

    function readContainer(isObject, depth) {
      const close = isObject ? "}" : "]";
      const node = { type: isObject ? "object" : "array", items: [] };
      i++;
      skipSpace();
      if (text[i] === close) { i++; return node; }
      for (;;) {
        const item = {};
        if (isObject) {
          skipSpace();
          if (text[i] === "/") fail("標準 JSON 不支援註解");
          if (text[i] !== '"') fail("key 必須以雙引號開頭，但" + describe());
          item.key = readString();
          skipSpace();
          if (text[i] !== ":") fail("key 後面應該是「:」，但" + describe());
          i++;
        }
        item.value = readValue(depth + 1);
        node.items.push(item);
        skipSpace();
        if (text[i] === close) { i++; return node; }
        if (text[i] !== ",") fail("這裡應該是「,」或「" + close + "」，但" + describe());
        const comma = i++;
        skipSpace();
        if (text[i] === close) fail("最後一項後面多了逗號", comma);
      }
    }

    const root = readValue(0);
    skipSpace();
    if (i < text.length) fail("JSON 已結束，後面卻還有內容");
    return root;
  }

  function locate(text, index) {
    const before = text.slice(0, index).split(/\r\n?|\n/);
    return { line: before.length, column: before.at(-1).length + 1 };
  }

  const isContainer = node => node.type === "object" || node.type === "array";

  // 將 \u4e2d 之類的跳脫還原成可讀文字，換行等控制字元仍保持跳脫
  const readable = raw => (raw.includes("\\") ? JSON.stringify(JSON.parse(raw)) : raw);

  function autoDepth(root) {
    let level = [root], rows = 0, depth = 0;
    while (level.length) {
      const next = [];
      for (const node of level) {
        rows += Math.min(node.items.length, CHUNK);
        if (depth && rows > AUTO_OPEN_ROWS) return depth;
        for (const { value } of node.items) if (isContainer(value)) next.push(value);
      }
      depth++;
      if (rows > AUTO_OPEN_ROWS) return depth;
      level = next;
    }
    return depth;
  }

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // 每份檔案的檢視狀態（展開哪些節點、是否看原始文字），切換主題或返回時沿用
  const views = new Map();

  function buildErrorBox(text, err) {
    const { line, column } = locate(text, err.index);
    const box = el("div", "json-error");
    box.append(el("strong", "", "第 " + line + " 行，第 " + column + " 欄：" + err.message));

    const from = Math.max(0, line - 3);
    const width = String(line).length;
    const offset = Math.max(0, column - 60);
    const rows = text.split(/\r\n?|\n/).slice(from, line).map((s, k) =>
      String(from + k + 1).padStart(width) + " │ " + s.slice(offset, offset + 100));
    // 沿用原文的字元當縮排，全形字與 Tab 才對得齊
    const lead = rows.at(-1).slice(0, width + 3 + column - 1 - offset)
      .replace(/[^\t]/g, c => (c.charCodeAt(0) > 0x2e7f ? "　" : " "));
    box.append(el("pre", "", rows.join("\n") + "\n" + lead + "^"));
    return box;
  }

  function buildRaw(text) {
    const frag = document.createDocumentFragment();
    if (text.length > MAX_RAW_CHARS) frag.append(el("p", "json-note", "檔案較大，只顯示前 2 MB 的原始文字。"));
    const pre = el("pre");
    pre.append(el("code", "", text.slice(0, MAX_RAW_CHARS)));
    frag.append(pre);
    return frag;
  }

  // onToc(items) 於第一層項目變動時呼叫，items 為 [{ el, label }]
  function buildJsonView(id, text, onToc) {
    const wrap = el("div", "json-view");
    const bar = el("div", "json-bar");
    const body = el("div", "json-body");
    wrap.append(bar, body);

    let root;
    try {
      root = parseJson(text);
    } catch (err) {
      if (!(err instanceof JsonError)) throw err;
      bar.remove();
      body.append(buildErrorBox(text, err), buildRaw(text));
      onToc([]);
      return wrap;
    }

    if (!views.has(id)) views.set(id, { raw: false, depth: isContainer(root) ? autoDepth(root) : 0, open: new Map(), shown: new Map() });
    const view = views.get(id);
    let budget = 0;

    const note = el("span", "json-note");
    const button = (label, onclick) => {
      const b = el("button", "", label);
      b.onclick = onclick;
      return b;
    };
    const setDepth = depth => () => {
      view.depth = depth;
      view.open.clear();
      view.shown.clear();
      render();
    };
    const expandBtn = button("全部展開", setDepth(Infinity));
    const collapseBtn = button("全部收合", setDepth(1));
    const rawBtn = button("", () => { view.raw = !view.raw; render(); });
    bar.append(expandBtn, collapseBtn, rawBtn, note);

    function refreshToc() {
      onToc(root.type !== "object" ? [] : [...body.querySelectorAll("[data-toc]")].map(e => ({ el: e, label: e.dataset.toc })));
      // 首次建立時由 openFile 同步高亮；之後展開、收合再自行同步
      if (wrap.isConnected) MDV.syncTocHighlight(MDV.computeActiveTocIndex());
    }

    function buildScalar(node) {
      const s = node.type === "string" ? readable(node.raw) : node.raw;
      const span = el("span", "j-" + node.type, s.length > LONG_STRING ? s.slice(0, LONG_STRING) + "…" : s);
      if (s.length <= LONG_STRING) return span;
      const box = el("span");
      const more = button("顯示全部 " + s.length.toLocaleString() + " 字元", () => {
        span.textContent = s;
        more.remove();
      });
      more.className = "json-more";
      box.append(span, " ", more);
      return box;
    }

    function buildHead(label, isKey) {
      const head = document.createDocumentFragment();
      if (label !== null) head.append(el("span", isKey ? "j-key" : "j-index", label), el("span", "j-punct", ": "));
      return head;
    }

    function buildNode(node, path, depth, label, isKey) {
      budget--;
      if (!isContainer(node) || !node.items.length) {
        const row = el("div", "j-row");
        row.append(buildHead(label, isKey));
        row.append(isContainer(node) ? el("span", "j-punct", node.type === "object" ? "{}" : "[]") : buildScalar(node));
        return row;
      }

      const [openCh, closeCh] = node.type === "object" ? "{}" : "[]";
      const details = el("details", "j-node");
      const summary = el("summary");
      const count = node.items.length.toLocaleString() + (node.type === "object" ? " 個 key" : " 項");
      summary.append(buildHead(label, isKey), el("span", "j-punct", openCh), el("span", "j-count", count), el("span", "j-punct j-end", closeCh));
      const children = el("div", "j-children");
      details.append(summary, children, el("div", "j-punct j-close", closeCh));

      const fill = () => {
        children.textContent = "";
        const limit = view.shown.get(path) || CHUNK;
        node.items.slice(0, limit).forEach((item, idx) => {
          const name = item.key === undefined ? String(idx) : readable(item.key);
          const child = buildNode(item.value, path + "/" + name, depth + 1, name, item.key !== undefined);
          if (depth === 0 && item.key !== undefined) {
            child.id = "json-" + idx;
            child.dataset.toc = name.slice(1, -1) || '""';
          }
          children.append(child);
        });
        const rest = node.items.length - limit;
        if (rest > 0) {
          const more = button("再顯示 " + Math.min(rest, CHUNK).toLocaleString() + " 項（還有 " + rest.toLocaleString() + " 項）", () => {
            view.shown.set(path, limit + CHUNK);
            budget = RENDER_BUDGET;
            fill();
            if (depth === 0) refreshToc();
          });
          more.className = "json-more";
          children.append(more);
        }
      };

      const wantOpen = view.open.has(path) ? view.open.get(path) : depth < view.depth;
      if (wantOpen && (depth === 0 || budget > 0)) {
        details.open = true;
        fill();
      } else if (wantOpen) {
        note.textContent = "檔案較大，部分節點保持收合。";
      }

      summary.onclick = e => {
        e.preventDefault();
        details.open = !details.open;
        view.open.set(path, details.open);
        if (details.open) {
          budget = RENDER_BUDGET;
          fill();
        } else {
          children.textContent = "";
        }
        if (depth === 0) refreshToc();
      };
      return details;
    }

    function render() {
      rawBtn.textContent = view.raw ? "樹狀檢視" : "原始文字";
      expandBtn.disabled = collapseBtn.disabled = view.raw || !isContainer(root);
      note.textContent = "";
      body.textContent = "";
      budget = RENDER_BUDGET;
      body.append(view.raw ? buildRaw(text) : buildNode(root, "", 0, null, false));
      refreshToc();
    }

    render();
    return wrap;
  }

  MDV.parseJson = parseJson;
  MDV.locateJson = locate;
  MDV.buildJsonView = buildJsonView;
})(window);
