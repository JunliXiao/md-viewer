import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const marked = require(path.join(ROOT, "lib", "marked.min.js"));

function createSandbox(elements = {}, globals = {}) {
  const sandbox = {
    ...globals,
    console,
    URL,
    Blob,
    Promise,
    Map,
    Set,
    Date,
    Math,
    marked,
    DOMPurify: { sanitize: s => s },
    document: {
      documentElement: { dataset: {} },
      querySelector: sel => elements[sel] || null,
      querySelectorAll: () => [],
      ...globals.document
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "state.js"), "utf8"), sandbox, { filename: "js/state.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "render.js"), "utf8"), sandbox, { filename: "js/render.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "json.js"), "utf8"), sandbox, { filename: "js/json.js" });
  return sandbox.MDV;
}

const mkFile = (name, content, lastModified = 1000) => ({
  name,
  size: content.length,
  lastModified,
  text: async () => content
});

const mkHandle = token => ({
  token,
  isSameEntry: async other => Boolean(other && other.token === token)
});

test("renderMarkdown: 修正 CJK 與全形／半形標點相鄰時的粗體解析", () => {
  const { renderMarkdown } = createSandbox();

  const cases = [
    [
      "；更進一步的**幾何流形假說（Geometric Manifold Hypothesis）**則認為",
      "<strong>幾何流形假說（Geometric Manifold Hypothesis）</strong>"
    ],
    [
      "這是一個**（測試）**句子",
      "<strong>（測試）</strong>"
    ],
    [
      "請看**「重點」**說明",
      "<strong>「重點」</strong>"
    ],
    [
      "**第一段（a）**與**第二段（b）**",
      "<strong>第一段（a）</strong>與<strong>第二段（b）</strong>"
    ],
    [
      "包含**`code`（註解）**的句子",
      "<strong><code>code</code>（註解）</strong>"
    ]
  ];

  for (const [input, expected] of cases) {
    const { html } = renderMarkdown(input);
    assert.ok(html.includes(expected), `Expected ${expected} in:\n${html}`);
  }
});

test("renderMarkdown: 不誤改程式碼區塊與行內程式碼內的星號與公式符號", () => {
  const { renderMarkdown } = createSandbox();
  const md = [
    "行內程式碼 `a**（b）**c` 與 `$E=mc^2$` 不該被改動。",
    "",
    "```js",
    "const s = '的**（不該粗體）**則';",
    "const m = '$$x^2$$';",
    "```"
  ].join("\n");

  const { html, maths } = renderMarkdown(md);
  assert.equal(maths.length, 0);
  assert.ok(html.includes("<code>a**（b）**c</code>"));
  assert.ok(html.includes("<code>$E=mc^2$</code>"));
  assert.ok(!html.includes("<strong>"));
});

test("renderMarkdown: 保護行內與區塊 LaTeX 公式並避開一般金額符號", () => {
  const { renderMarkdown } = createSandbox();
  const md = [
    "價格約 $100 或 $50 左右，但行內公式 $E = mc^2$ 與 \\(a + b\\) 應被保護。",
    "",
    "$$",
    "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}",
    "$$",
    "",
    "\\[x_1 + x_2\\]"
  ].join("\n");

  const { html, maths } = renderMarkdown(md);
  assert.equal(maths.length, 4);
  assert.deepEqual(
    Array.from(maths, m => ({ display: m.display, tex: m.tex.trim() })),
    [
      { display: false, tex: "E = mc^2" },
      { display: false, tex: "a + b" },
      { display: true, tex: "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}" },
      { display: true, tex: "x_1 + x_2" }
    ]
  );
  assert.ok(html.includes("$100"));
  assert.ok(html.includes("XMDMATH0X"));
  assert.ok(html.includes("XMDMATH3X"));
});

test("FileContext.resolveRelative: 支援資料夾精確解析、單檔錨點、尾段比對、清單退回與反斜線", () => {
  const { state, ctx } = createSandbox();

  state.readingList.set("single:spec.md", { id: "single:spec.md", name: "spec.md", kind: "single" });
  state.readingList.set("single:notes.md", { id: "single:notes.md", name: "notes.md", kind: "single" });
  state.readingList.set("single:standalone.md", { id: "single:standalone.md", name: "standalone.md", kind: "single" });

  ctx.mountFolder(new Map([
    ["proj/docs/spec.md", { id: "proj/docs/spec.md", name: "spec.md", kind: "folder" }],
    ["proj/assets/fig1.png", { id: "proj/assets/fig1.png", name: "fig1.png", kind: "folder" }],
    ["proj/README.md", { id: "proj/README.md", name: "README.md", kind: "folder" }]
  ]));

  // 1. 資料夾內直接相對解析
  assert.equal(ctx.resolveRelative("proj/docs/spec.md", "../assets/fig1.png").id, "proj/assets/fig1.png");

  // 2. 單檔透過資料夾內同名檔錨點解析（含 hash 與 Windows 反斜線）
  const rHash = ctx.resolveRelative("single:spec.md", "../README.md#intro");
  assert.equal(rHash.id, "proj/README.md");
  assert.equal(rHash.hash, "#intro");
  assert.equal(ctx.resolveRelative("single:spec.md", "..\\assets\\fig1.png").id, "proj/assets/fig1.png");

  // 3. 尾段比對（單檔本身不在資料夾中）
  assert.equal(ctx.resolveRelative("single:standalone.md", "assets/fig1.png").id, "proj/assets/fig1.png");

  // 4. 退回比對閱讀清單內的 .md
  assert.equal(ctx.resolveRelative("single:spec.md", "./notes.md").id, "single:notes.md");

  // 5. 超出 Context 範圍應回傳 id: null
  assert.equal(ctx.resolveRelative("single:spec.md", "../../missing.png").id, null);
});

test("FileContext.addSingleFile: 無 handle 時同內容去重、異內容並存並擷取 H1 副標", async () => {
  const { state, ctx } = createSandbox();

  const idA = await ctx.addSingleFile(mkFile("README.md", "# Project Alpha\nhello", 1000));
  const idB = await ctx.addSingleFile(mkFile("README.md", "# Project Beta\nworld", 2000));
  const idADup = await ctx.addSingleFile(mkFile("README.md", "# Project Alpha\nhello", 3000));

  assert.notEqual(idA, idB);
  assert.equal(idADup, idA);
  assert.equal(state.readingList.size, 2);
  assert.equal(state.readingList.get(idA).subtitle, "Project Alpha");
  assert.equal(state.readingList.get(idB).subtitle, "Project Beta");
});

test("FileContext.addSingleFile: 有 handle 時透過 isSameEntry 精準更新或並存", async () => {
  const { state, ctx } = createSandbox();
  const h1 = mkHandle("disk-a");
  const h2 = mkHandle("disk-b");

  const id1 = await ctx.addSingleFile(mkFile("notes.md", "# Note A\nv1", 1000), h1);
  const id1Updated = await ctx.addSingleFile(mkFile("notes.md", "# Note A2\nv2", 2000), h1);
  const id2 = await ctx.addSingleFile(mkFile("notes.md", "# Note B\nother", 3000), h2);

  assert.equal(id1Updated, id1);
  assert.notEqual(id2, id1);
  assert.equal(state.readingList.size, 2);
  assert.equal(await state.readingList.get(id1).text(), "# Note A2\nv2");
  assert.equal(state.readingList.get(id1).subtitle, "Note A2");
  assert.equal(state.readingList.get(id2).subtitle, "Note B");
});

test("FileContext: 移除項目、清空閱讀清單與移除資料夾時正確維護 state.cur", async () => {
  const { state, ctx } = createSandbox();

  const id1 = await ctx.addSingleFile(mkFile("a.md", "# A", 1000));
  const id2 = await ctx.addSingleFile(mkFile("b.md", "# B", 2000));
  state.cur = id1;

  await ctx.removeReadingItem(id1);
  assert.equal(state.cur, null);
  assert.equal(state.readingList.has(id1), false);
  assert.equal(state.readingList.has(id2), true);

  state.cur = id2;
  await ctx.clearReadingList();
  assert.equal(state.cur, null);
  assert.equal(state.readingList.size, 0);

  ctx.mountFolder(new Map([["dir/c.md", { id: "dir/c.md", name: "c.md", kind: "folder" }]]));
  state.cur = "dir/c.md";
  ctx.clearFolders();
  assert.equal(state.cur, null);
  assert.equal(state.folderFiles.size, 0);
});

// openFile 測試用的最小假 DOM：只記錄畫面內容、提示條與捲動位置
function createViewer(globals) {
  const mkEl = () => ({
    innerHTML: "",
    textContent: "",
    className: "",
    scrollTop: 0,
    prepended: [],
    images: [],
    append() {},
    prepend(el) { this.prepended.push(el); },
    setAttribute() {},
    scrollTo() {},
    querySelector: () => null,
    querySelectorAll(sel) { return sel === "img[src]" ? this.images : []; }
  });
  const els = { "#doc": mkEl(), "#toc": mkEl(), "#scroller": mkEl(), "#path": mkEl() };
  const MDV = createSandbox(els, globals);
  const addFile = (id, text) => MDV.state.folderFiles.set(id, { id, name: id.split("/").pop(), kind: "folder", text });
  return { MDV, addFile, doc: els["#doc"], pathEl: els["#path"], scroller: els["#scroller"] };
}

const defer = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test("openFile: 較慢的舊檔讀完後不會蓋掉後開的新檔", async () => {
  const { MDV, addFile, doc, pathEl } = createViewer();
  const slow = defer();
  addFile("d/slow.md", () => slow.promise);
  addFile("d/fast.md", async () => "FAST");

  const first = MDV.openFile("d/slow.md");
  await MDV.openFile("d/fast.md");
  slow.resolve("SLOW");
  await first;

  assert.equal(MDV.state.cur, "d/fast.md");
  assert.match(doc.innerHTML, /FAST/);
  assert.equal(pathEl.textContent, "d/fast.md");
});

test("openFile: 同一檔重複開啟時以最後一次讀取的內容為準", async () => {
  const { MDV, addFile, doc } = createViewer();
  const old = defer();
  const reads = [() => old.promise, async () => "NEW"];
  addFile("d/a.md", () => reads.shift()());

  const first = MDV.openFile("d/a.md");
  await MDV.openFile("d/a.md");
  old.resolve("OLD");
  await first;

  assert.match(doc.innerHTML, /NEW/);
});

test("openFile: 讀取途中檔案被移除（state.cur 清空）時不再渲染", async () => {
  const { MDV, addFile, doc } = createViewer();
  const slow = defer();
  addFile("d/slow.md", () => slow.promise);

  const first = MDV.openFile("d/slow.md");
  MDV.ctx.clearFolders();
  slow.resolve("SLOW");
  await first;

  assert.equal(doc.innerHTML, "");
});

test("openFile: 舊檔讀取失敗或圖片載入較慢時，不影響新檔的提示條與捲動位置", async () => {
  const { MDV, addFile, doc, scroller } = createViewer();
  const failing = defer();
  const image = defer();
  addFile("d/failing.md", () => failing.promise);
  addFile("d/image.md", async () => "IMAGE");
  addFile("d/fast.md", async () => "FAST");
  MDV.state.folderFiles.set("d/a.png", { id: "d/a.png", name: "a.png", kind: "folder", getFile: () => image.promise });

  const first = MDV.openFile("d/failing.md");
  doc.images = [{ getAttribute: () => "a.png", classList: { add() {} } }];
  const second = MDV.openFile("d/image.md");
  await new Promise(r => setImmediate(r));
  assert.match(doc.innerHTML, /IMAGE/);

  doc.images = [];
  await MDV.openFile("d/fast.md");
  scroller.scrollTop = 120;
  failing.reject(new Error("gone"));
  image.resolve(null);
  // 修正前 showContextBanner 會因假 document 缺 createElement 而拋錯，同樣視為失敗
  await Promise.all([first, second]);

  assert.match(doc.innerHTML, /FAST/);
  assert.equal(doc.prepended.length, 0);
  assert.equal(scroller.scrollTop, 120);
});

test("reopenFile: 重繪後保留捲動位置；途中切到別的檔案則不還原", async () => {
  const { MDV, addFile, doc, scroller } = createViewer();
  const slow = defer();
  const reads = [async () => "A1", () => slow.promise];
  addFile("d/a.md", () => reads.shift()());
  addFile("d/b.md", async () => "FAST");

  scroller.scrollTop = 300;
  assert.equal(await MDV.reopenFile("d/a.md"), true);
  assert.equal(scroller.scrollTop, 300);

  const redraw = MDV.reopenFile("d/a.md");
  await MDV.openFile("d/b.md");
  slow.resolve("A2");
  assert.equal(await redraw, false);

  assert.match(doc.innerHTML, /FAST/);
  assert.equal(scroller.scrollTop, 0);
});

// 只實作 state.js 用到的部分；store 可跨 sandbox 共用以模擬重開頁面
function createFakeIDB(store = new Map()) {
  const writes = [];
  const later = (req, result) => { req.result = result; setImmediate(() => req.onsuccess && req.onsuccess()); return req; };
  const db = {
    transaction() {
      const tx = {};
      tx.objectStore = () => ({
        get: k => later({}, store.get(k)),
        put: (v, k) => { store.set(k, v); writes.push(k); setImmediate(() => tx.oncomplete()); }
      });
      return tx;
    }
  };
  return { store, writes, indexedDB: { open: () => later({}, db) } };
}

test("快照: 開啟單檔只更新目前檔案，不重寫整份快取，重開後回到該檔", async () => {
  const idb = createFakeIDB();
  const { MDV } = createViewer({ indexedDB: idb.indexedDB });
  await MDV.ctx.addSingleFile(mkFile("a.md", "# A"));
  const b = await MDV.ctx.addSingleFile(mkFile("b.md", "# B"));

  idb.writes.length = 0;
  await MDV.openFile(b);
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(idb.writes, ["readingListCur"]);

  const reopened = createViewer({ indexedDB: createFakeIDB(idb.store).indexedDB }).MDV;
  assert.equal(await reopened.ctx.loadSnapshot(), b);
  assert.equal(await reopened.ctx.getEntry(b).text(), "# B");
});

test("快照: 相容舊版把目前檔案存在快照內的格式", async () => {
  const items = ["a.md", "b.md"].map(name => ({ id: "single:" + name, name, text: name }));
  const idb = createFakeIDB(new Map([["readingListSnapshot", { cur: "single:b.md", items }]]));
  const { MDV } = createViewer({ indexedDB: idb.indexedDB });
  assert.equal(await MDV.ctx.loadSnapshot(), "single:b.md");
});

const mkImage = (name, bytes) => ({
  name,
  size: bytes.length,
  lastModified: 1000,
  arrayBuffer: async () => Uint8Array.from(bytes).buffer
});

test("圖片: 依副檔名判斷類型", () => {
  const { fileType, imageMime } = createSandbox();
  assert.equal(fileType("d/a.PNG"), "image");
  assert.equal(fileType("d/a.jpeg"), "image");
  assert.equal(imageMime("a.svg"), "image/svg+xml");
  assert.equal(fileType("d/a.md"), "md");
  assert.equal(fileType("d/a.json"), "json");
  assert.equal(fileType("d/png"), null);
  assert.equal(fileType("d/a.pdf"), null);
});

test("圖片: 單檔同內容去重、異內容並存，並可從快照還原二進位內容", async () => {
  const idb = createFakeIDB();
  const { ctx, state } = createSandbox({}, { indexedDB: idb.indexedDB });
  const a = await ctx.addSingleFile(mkImage("a.png", [137, 80, 255]));
  assert.equal(await ctx.addSingleFile(mkImage("a.png", [137, 80, 255])), a);
  const b = await ctx.addSingleFile(mkImage("a.png", [137, 80, 0]));
  assert.notEqual(a, b);
  assert.equal(state.readingList.size, 2);
  assert.equal(ctx.resolveRelative(a, "img/a.png").id, a);

  const reopened = createSandbox({}, { indexedDB: createFakeIDB(idb.store).indexedDB });
  await reopened.ctx.loadSnapshot();
  const { file } = reopened.ctx.getEntry(a);
  assert.equal(file.type, "image/png");
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [137, 80, 255]);
});

test("openLinked: PDF 開新分頁且不離開目前文件，純文字照常顯示", async () => {
  const opened = [];
  const { MDV, addFile, doc } = createViewer({ open: url => { opened.push(url); return {}; } });
  addFile("d/a.pdf", async () => "%PDF");
  addFile("d/t.txt", async () => "TEXT");
  MDV.ctx.getEntry("d/a.pdf").file = new Blob(["%PDF"]);
  MDV.ctx.getEntry("d/t.txt").file = new Blob(["TEXT"]);

  await MDV.openLinked("d/a.pdf", "#page=2");
  assert.equal(opened.length, 1);
  assert.match(opened[0], /^blob:.*#page=2$/);
  assert.equal(MDV.state.cur, null);

  await MDV.openLinked("d/t.txt");
  assert.match(doc.innerHTML, /TEXT/);
});

test("goBack: 逐層返回連結來源並還原捲動位置，從其他途徑開檔則清空", async () => {
  const { MDV, addFile, scroller } = createViewer();
  for (const n of ["a", "b", "c", "x"]) addFile("d/" + n + ".md", async () => n);

  await MDV.openFile("d/a.md");
  scroller.scrollTop = 500;
  await MDV.openLinked("d/b.md", "", "d/a.md");
  scroller.scrollTop = 80;
  await MDV.openLinked("d/c.md", "", "d/b.md");
  await MDV.reopenFile("d/c.md"); // 切換主題等重繪不影響返回紀錄

  await MDV.goBack();
  assert.deepEqual([MDV.state.cur, scroller.scrollTop], ["d/b.md", 80]);
  await MDV.goBack();
  assert.deepEqual([MDV.state.cur, scroller.scrollTop], ["d/a.md", 500]);
  await MDV.goBack();
  assert.equal(MDV.state.cur, "d/a.md");

  await MDV.openLinked("d/b.md", "", "d/a.md");
  await MDV.openFile("d/x.md");
  assert.equal(MDV.state.backStack.length, 0);
});

test("goBack: 連點舊文章的兩個連結只記錄一次來源，已移除的來源會略過", async () => {
  const { MDV, addFile } = createViewer();
  const slow = defer();
  addFile("d/a.md", async () => "A");
  addFile("d/slow.md", () => slow.promise);
  addFile("d/b.md", async () => "B");

  await MDV.openFile("d/a.md");
  const first = MDV.openLinked("d/slow.md", "", "d/a.md");
  await MDV.openLinked("d/b.md", "", "d/a.md");
  slow.resolve("SLOW");
  await first;
  assert.deepEqual(Array.from(MDV.state.backStack, x => x.id), ["d/a.md"]);

  MDV.state.folderFiles.delete("d/a.md");
  await MDV.goBack();
  assert.equal(MDV.state.cur, "d/b.md");
});

test("parseJson: 與 JSON.parse 結果一致，且保留長整數、重複 key 與原始順序", () => {
  const { parseJson } = createSandbox();
  const toValue = n => n.type === "object" ? Object.fromEntries(n.items.map(i => [JSON.parse(i.key), toValue(i.value)]))
    : n.type === "array" ? Array.from(n.items, i => toValue(i.value))
    : JSON.parse(n.raw);
  const samples = [
    '{"a":[1,-0.5,2e10,1E-3],"b":{"c":null,"d":true,"e":false},"f":"\\u4e2d\\n\\"","":{}}',
    ' [ ] ', '"x"', '-0', '[[[]],{"a":{}}]', '\r\n{\t"a" : "文字" }\n'
  ];
  for (const s of samples) assert.deepEqual(toValue(parseJson(s)), JSON.parse(s), s);

  const node = parseJson('{"2":12345678901234567890,"1":1.10,"2":0}');
  assert.deepEqual(Array.from(node.items, i => i.key + i.value.raw), ['"2"12345678901234567890', '"1"1.10', '"2"0']);
  assert.equal(parseJson("\ufeff[1]").items.length, 1);
});

test("parseJson: 拒絕無效 JSON 並指出行與欄", () => {
  const { parseJson, locateJson } = createSandbox();
  const errorAt = s => {
    try { parseJson(s); } catch (e) { const p = locateJson(s, e.index); return [p.line, p.column]; }
    return null;
  };
  assert.deepEqual(errorAt('{\n  "a": 1,\n  "b": }\n'), [3, 8]);
  assert.deepEqual(errorAt('{\n  "a": 1\n  "b": 2\n}'), [3, 3]);
  assert.deepEqual(errorAt('[1, 2,]'), [1, 6]);
  assert.deepEqual(errorAt('{"a": "x\n"}'), [1, 9]);
  const bad = ["", "  ", "{", "[1", '{"a"}', "{a:1}", "{'a':1}", "01", "1.", "+1", ".5", "NaN", "truex", '"\\x"', '"\\u12"', '"\t"', "[1] 2", "[,]", "// c\n1", "[".repeat(600) + "]".repeat(600)];
  for (const s of bad) {
    assert.ok(errorAt(s), s.slice(0, 20));
    if (s.length < 600) assert.throws(() => JSON.parse(s));
  }
});

test("openFile: Mermaid 與 MathJax 用到才載入，且各只載入一次", async () => {
  const loaded = [];
  const globals = {
    document: {
      createElement: () => ({}),
      createTreeWalker: () => ({ nextNode: () => null }),
      head: { append: s => { loaded.push(s.src); setImmediate(s.onload); } }
    },
    NodeFilter: {}
  };
  const { MDV, addFile, doc } = createViewer(globals);
  addFile("d/plain.md", async () => "# 純文字\n\n價格 $5，`x`\n\n```js\n1\n```");
  addFile("d/math.md", async () => "$E = mc^2$");
  addFile("d/chart.md", async () => "```mermaid\nflowchart TD\n```");

  await MDV.openFile("d/plain.md");
  assert.deepEqual(loaded, []);
  await MDV.openFile("d/math.md");
  await MDV.openFile("d/math.md");
  assert.deepEqual(loaded, ["lib/tex-svg.js"]);
  await MDV.openFile("d/chart.md");
  assert.deepEqual(loaded, ["lib/tex-svg.js", "lib/mermaid.min.js"]);
  assert.match(doc.innerHTML, /language-mermaid/);
});

test("renderMarkdown: 金額後接含 $ 的行內程式碼時不誤判為公式", () => {
  const { renderMarkdown } = createSandbox();
  const { html, maths } = renderMarkdown("價格 $5，變數 `$x`，公式 $a+b$ 與 `$y$`");
  assert.deepEqual(Array.from(maths, m => m.tex), ["a+b"]);
  assert.match(html, /價格 \$5/);
  assert.match(html, /<code>\$x<\/code>/);
  assert.match(html, /<code>\$y\$<\/code>/);
});
