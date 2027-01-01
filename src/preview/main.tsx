/**
 * 本地预览（只给开发期截图 / 交互核对用，不打包进软件）。
 *   设置页：?_preview.html?tab=0..5（或 only=account）
 *   编辑区：?_preview.html?view=editor  （可带 zoom=150 / font=song 等参数）
 *
 * 1) 先用假的 __TAURI_INTERNALS__ 顶掉 invoke，避免纯浏览器里报错；
 * 2) 设置页挂 SettingsDialog，按 ?tab 点对应的左侧分类；
 * 3) 编辑区挂真正的 App，用假后端喂一条排版示例笔记，
 *    方便在浏览器里验证 Ctrl + 滚轮缩放、全局字体 / 字间距 / 行间距。
 */
import { previewHandlers } from "./tauri-stub";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "../App";
import SettingsDialog from "../components/SettingsDialog";
import "../styles.css";
import "../styles/collections.css";
import "../styles/v486-avatar.css";
import "../styles/v486-manager.css";
import "../styles/v486-sidebar.css";
import "../styles/v486-toolbar.css";
import "../styles/mp-image.css";
import "../styles/settings-v2.css";
import type { AppData } from "../types";
import {
  isEditorFontKey,
  normalizeLetterSpacing,
  normalizeLineHeight,
} from "../utils/editorTypography";

/* ---------------- 假 Tauri 后端 ---------------- */

/** 编辑区预览用的示例笔记：覆盖加粗 / 颜色 / 字号 / 待办框 / 分隔线 / 代码引用块 */
const PREVIEW_HTML = [
  "<p>把复杂的事，写成一句能直接用的提示词。</p>",
  "<p>轻提词 MicroPrompt：本地保存、即开即写。<strong>加粗</strong>、<u>下划线</u>、<s>删除线</s> 都能用。</p>",
  '<p><span style="color: #E53935">红色文字</span>　<span style="color: #4A90D9">蓝色文字</span>　<span style="font-size: 18pt">18pt 大字</span></p>',
  '<p><span data-todo-box="1" class="mp-todo-box"></span>已经做完的事　<span data-todo-box="0" class="mp-todo-box"></span>还要做的事</p>',
  "<p>这是一段用来观察排版的文字：字与字之间的距离会随「字间距」变化，行与行之间的距离会随「行间距」变化，但每个字本身的字号不变。缩放时整篇内容等比放大，字号同样保持不变。</p>",
  "<p>第二段继续写一点内容，让编辑区可以滚动，方便检查 200%、500% 下的重排与滚动条。</p>",
  '<hr data-style="0">',
  '<p>下面是一段折叠的代码引用块：<span data-refblock="preview-refblock"></span></p>',
  "<p>最后一段：Ctrl + 滚轮缩放，右上角会浮出缩放百分比；点击提示条可恢复 100%。</p>",
].join("");

const PREVIEW_DATA: AppData = {
  notes: [
    {
      id: "preview-note-1",
      title: "编辑区缩放与全局字体",
      content: PREVIEW_HTML,
      background: 0,
      color: 0,
      created: "2026-12-11T09:00:00",
      modified: "2026-12-11T09:30:00",
    },
    {
      id: "preview-note-2",
      title: "第二篇测试笔记",
      content:
        "<p>第二篇笔记：用于测试切笔记时 AI 润色不会写错。</p><p>这篇内容应当保持不变。</p>",
      background: 0,
      color: 0,
      created: "2026-12-11T08:00:00",
      modified: "2026-12-11T08:30:00",
    },
  ],
  refblocks: {
    "preview-refblock":
      "function hello(name) {\n  console.log('你好，' + name);\n}",
  },
};

const fakeStorageInfo = {
  dir: "D:\\轻提词\\data",
  defaultDir: "D:\\轻提词\\data",
  appRoot: "D:\\轻提词",
  isDefault: true,
  isCustom: false,
  writable: true,
  legacyDir: "C:\\Users\\Song\\AppData\\Roaming\\MicroPrompt\\MicroPrompt",
  legacyHasData: true,
  files: [
    { name: "notes.json", size: 90309, modifiedMs: Date.now() - 3600_000 },
    { name: "refblocks.json", size: 741, modifiedMs: Date.now() - 3600_000 },
    { name: "notes.json.bak", size: 90248, modifiedMs: Date.now() - 7200_000 },
  ],
  totalBytes: 181298,
  noteCount: 19,
};

const handlers: Record<string, (args?: Record<string, unknown>) => unknown> = {
  load_data: () => PREVIEW_DATA,
  get_data_dir: () => "D:\\轻提词\\data",
  get_default_data_dir: () => "D:\\轻提词\\data",
  get_app_root: () => "D:\\轻提词",
  get_pinned: () => false,
  set_pinned: (a) => Boolean(a?.pinned),
  get_storage_info: () => fakeStorageInfo,
  list_dirs: () => [],
  list_drives: () => [{ name: "D:\\", path: "D:\\", hasChild: true }],
  get_quick_places: () => [],
  save_data: () => undefined,
};

// 把业务桩交给 tauri-stub 的 invoke 使用（它必须在 App 之前完成初始化）
Object.assign(previewHandlers, handlers);

/* ---------------- 预先塞一点界面状态 ---------------- */
try {
  localStorage.setItem("microprompt.authToken", "preview-token");
  localStorage.setItem(
    "microprompt.authUser",
    JSON.stringify({ id: "syz", username: "宋易臻" }),
  );
  // 头像留空，走默认头像；主题用天蓝更容易看出配色是否符合规范
  localStorage.setItem("microprompt.theme", "sky");
  localStorage.setItem("microprompt.showWordCount", "1");
} catch {
  /* ignore */
}

import { applyTheme, normalizeEditorZoom, useStore } from "../store";

applyTheme("sky");
useStore.setState({
  authToken: "preview-token",
  authUser: { id: "syz", username: "宋易臻" } as never,
  authReady: true,
  welcomeDone: true,
  aiQuota: {
    free: false,
    member: true,
    // memberUntil 是「秒」，不是毫秒（formatMemberUntil 里会 *1000）
    memberUntil: Math.floor(Date.now() / 1000) + 21 * 86400,
    memberCap: 50,
    memberUsedToday: 12,
    freeQuota: 3,
    remainingToday: 3,
    unlimitedUsedToday: 0,
  } as never,
  themeColor: "sky",
  loaded: true,
});

// 开发预览专用：把 store 挂到 window，方便 CDP 自动化直接断言笔记内容
(window as unknown as Record<string, unknown>).__MP_PREVIEW_STORE__ = useStore;

/* ---------------- 编辑区预览的 URL 参数（截图 / 手测用） ---------------- */
const previewParams = new URLSearchParams(location.search);
if (previewParams.get("view") === "editor") {
  if (previewParams.has("zoom")) {
    useStore.setState({
      editorZoom: normalizeEditorZoom(Number(previewParams.get("zoom"))),
    });
  }
  const font = previewParams.get("font");
  if (isEditorFontKey(font)) useStore.setState({ editorFont: font });
  if (previewParams.has("letter")) {
    useStore.setState({
      editorLetterSpacing: normalizeLetterSpacing(
        Number(previewParams.get("letter")),
      ),
    });
  }
  if (previewParams.has("line")) {
    useStore.setState({
      editorLineHeight: normalizeLineHeight(Number(previewParams.get("line"))),
    });
  }
}

function Preview() {
  const params = new URLSearchParams(location.search);
  const tab = Number(params.get("tab") ?? "0");
  const only = params.get("only") === "account";
  const still = params.get("static") === "1";

  React.useEffect(() => {
    // 截图用：关掉所有动画/过渡，拿到的就是「稳定态」，不会拍到渐变的中间帧
    if (!still) return;
    const style = document.createElement("style");
    style.textContent =
      "*,*::before,*::after{animation:none!important;transition:none!important}";
    document.head.appendChild(style);
    return () => style.remove();
  }, [still]);

  React.useEffect(() => {
    if (only) return;
    const id = window.setTimeout(() => {
      const buttons = document.querySelectorAll<HTMLElement>(".sv2-nav-item");
      buttons[tab]?.click();
    }, 80);
    return () => window.clearTimeout(id);
  }, [tab, only]);

  return (
    <div className="app-root" style={{ background: "#fff", width: "100%", height: "100%" }}>
      <SettingsDialog onClose={() => undefined} accountOnly={only} />
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {previewParams.get("view") === "editor" ? <App /> : <Preview />}
  </React.StrictMode>,
);
