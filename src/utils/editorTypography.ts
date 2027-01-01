/**
 * 编辑区全局字体（4.9.x）
 * ------------------------------------------------------------
 * 只作用于「编辑区正文」（.editor-scroll .ProseMirror），
 * **不改软件 UI 字体**：顶栏、按钮、设置页等继续用 --font-ui。
 *
 * 持久化的是字体 key（不是整段 CSS 栈）：
 *   - 以后增删字体只需改这里的表，旧值找不到会自动回落「系统默认」；
 *   - CSS 栈统一在这里维护，编辑区与设置页预览共用同一份，不会对不上。
 */
export type EditorFontKey =
  | "system"
  | "yahei"
  | "simsun"
  | "simhei"
  | "kaiti"
  | "fangsong"
  | "dengxian";

export interface EditorFontOption {
  key: EditorFontKey;
  /** 设置页里显示的名字 */
  name: string;
  /** 完整 CSS font-family 栈；system 跟随软件默认字体 */
  stack: string;
}

/** 字体清单：全部是 Windows 中文系统自带字体，不依赖联网下载 */
export const EDITOR_FONTS: readonly EditorFontOption[] = [
  {
    key: "system",
    name: "系统默认",
    stack: "var(--font-ui)",
  },
  {
    key: "yahei",
    name: "微软雅黑",
    stack: '"Microsoft YaHei", "微软雅黑", "PingFang SC", sans-serif',
  },
  {
    key: "simsun",
    name: "宋体",
    stack: '"SimSun", "宋体", "Songti SC", serif',
  },
  {
    key: "simhei",
    name: "黑体",
    stack: '"SimHei", "黑体", "Heiti SC", sans-serif',
  },
  {
    key: "kaiti",
    name: "楷体",
    stack: '"KaiTi", "楷体", "Kaiti SC", serif',
  },
  {
    key: "fangsong",
    name: "仿宋",
    stack: '"FangSong", "仿宋", "STFangsong", serif',
  },
  {
    key: "dengxian",
    name: "等线",
    stack: '"DengXian", "等线", "Microsoft YaHei", sans-serif',
  },
];

export const DEFAULT_EDITOR_FONT: EditorFontKey = "system";

/** 是否是清单里的字体 key（localStorage 里的脏值一律回落默认） */
export function isEditorFontKey(v: unknown): v is EditorFontKey {
  return (
    typeof v === "string" && EDITOR_FONTS.some((f) => f.key === v)
  );
}

/** 字体 key → CSS font-family；未知 key 回落「系统默认」 */
export function editorFontStack(key: string): string {
  return (
    EDITOR_FONTS.find((f) => f.key === key)?.stack ??
    EDITOR_FONTS[0].stack
  );
}

/* ---------------- 字间距（px） ---------------- */
export const LETTER_SPACING_MIN = 0;
export const LETTER_SPACING_MAX = 5;
export const LETTER_SPACING_STEP = 0.5;
export const LETTER_SPACING_DEFAULT = 0;

/* ---------------- 行间距（倍数） ---------------- */
export const LINE_HEIGHT_MIN = 1.2;
export const LINE_HEIGHT_MAX = 2.4;
export const LINE_HEIGHT_STEP = 0.1;
export const LINE_HEIGHT_DEFAULT = 1.6;

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

/** 字间距合法化：0–5px，保留 1 位小数 */
export function normalizeLetterSpacing(v: number): number {
  if (!Number.isFinite(v)) return LETTER_SPACING_DEFAULT;
  return Math.round(clamp(v, LETTER_SPACING_MIN, LETTER_SPACING_MAX) * 10) / 10;
}

/** 行间距合法化：1.2–2.4 倍，保留 1 位小数 */
export function normalizeLineHeight(v: number): number {
  if (!Number.isFinite(v)) return LINE_HEIGHT_DEFAULT;
  return Math.round(clamp(v, LINE_HEIGHT_MIN, LINE_HEIGHT_MAX) * 10) / 10;
}
