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

function createSandbox() {
  const sandbox = {
    console,
    URL,
    Promise,
    Map,
    Set,
    Date,
    Math,
    marked,
    DOMPurify: { sanitize: s => s },
    document: {
      documentElement: { dataset: {} },
      querySelector: () => null,
      querySelectorAll: () => []
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "state.js"), "utf8"), sandbox, { filename: "js/state.js" });
  vm.runInContext(fs.readFileSync(path.join(ROOT, "js", "render.js"), "utf8"), sandbox, { filename: "js/render.js" });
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
