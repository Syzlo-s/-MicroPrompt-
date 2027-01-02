import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useEditor, EditorContent } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import TextStyle from "@tiptap/extension-text-style";
import { Color } from "@tiptap/extension-color";
import {
  FontSize,
  FONT_SIZES,
  DividerNode,
  RefblockNode,
  IndentParagraph,
  AiBlockNode,
  TodoBoxNode,
  MpImageNode,
} from "../tiptap/extensions";
import { useStore, EDITOR_ZOOM_DEFAULT, normalizeEditorZoom } from "../store";
import { editorFontStack } from "../utils/editorTypography";
import { clamp, uid } from "../utils";
import { analyzeCodeBlock } from "../utils/codeBlockAnalyzer";
import { handleCodeRefblockCopy } from "../utils/clipboardCodeBlock";
import {
  copyImageDataUrlToClipboard,
  IMAGE_PLACEHOLDER,
  selectionHasImage,
  selectionHtmlWithImages,
  singleSelectedImage,
} from "../utils/clipboardImages";
import { pinScroll, pinScrollAnchor } from "../utils/scrollPin";
import {
  imageFilesFromTransfer,
  isSupportedImageFile,
  loadImageDataUrl,
  persistImageFile,
  peekImageDataUrl,
} from "../utils/noteImages";
import { polishText, AiError, AI_MAX_CHARS } from "../services/ai";
import { showToast } from "../utils/toast";
import Icon from "./Icon";
import { ContextMenu } from "./context-menu";
import { ConfirmDialog, InputDialog } from "./dialogs";
import brushSvg from "../assets/icons/format-brush.svg";
import fontSvg from "../assets/icons/font-size.svg";
import boldSvg from "../assets/icons/bold.svg";
import underlineSvg from "../assets/icons/underline.svg";
import strikeSvg from "../assets/icons/strikethrough.svg";
import dividerSvg from "../assets/icons/divider.svg";
import todoBoxSvg from "../assets/icons/todo-box.svg";
import paletteSvg from "../assets/icons/palette.svg";
import aiSvg from "../assets/icons/ai.svg";
import arrowDownSvg from "../assets/icons/arrow-down.svg";
import designSvg from "../assets/icons/design.svg";
import codeSvg from "../assets/icons/code.svg";
import imageSvg from "../assets/icons/image.svg";
import shanchuSvg from "../assets/icons/shanchu.svg";
import cutSvg from "../assets/icons/cut.svg";
import copySvg from "../assets/icons/copy.svg";

/**
 * 编辑器扩展必须在组件外（模块级）定义，保证引用稳定。
 * 若内联在 useEditor 里，每次渲染都会生成新的扩展实例，TipTap 的
 * compareOptions 会判定扩展已变化并调用 setOptions 重建编辑器，
 * 导致内容被清空——表现为“点一下文字就消失、光标也不出现”。
 */
const EDITOR_EXTENSIONS = [
  StarterKit.configure({ horizontalRule: false, paragraph: false }),
  IndentParagraph,
  Underline,
  TextStyle,
  Color,
  FontSize,
  DividerNode,
  RefblockNode,
  TodoBoxNode,
  AiBlockNode,
  MpImageNode,
];

/**
 * 粘贴规范化：去除外部 HTML 带来的字体 / 字号 / 颜色 / 背景 / 行距等内联样式，
 * 以及 class / id / 对齐等属性，只保留语义标签（strong / u / s 等），
 * 让粘贴进来的文字回落为软件统一格式，避免"从别处复制导致格式乱七八糟"。
 */
function sanitizePastedHtml(html: string): string {
  if (!html) return html;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.body.querySelectorAll<HTMLElement>("*").forEach((el) => {
      el.removeAttribute("style");
      el.removeAttribute("class");
      el.removeAttribute("id");
      el.removeAttribute("color");
      el.removeAttribute("face");
      el.removeAttribute("size");
      el.removeAttribute("width");
      el.removeAttribute("height");
      el.removeAttribute("align");
      el.removeAttribute("bgcolor");
    });
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

/**
 * 去掉笔记 HTML 里「正在润色」的 AI 占位框。
 * 占位框用 data-ai-job 标记（4.9.2），正常润色完成时会清掉该标记；
 * 已经完成的方框没有标记，不会被误删。兼容旧版可能残留的 data-ai-generating。
 */
function stripPendingAiBlocks(html: string): string {
  if (
    !html.includes("data-ai-job") &&
    !html.includes("data-ai-generating")
  ) {
    return html;
  }
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.body
      .querySelectorAll<HTMLElement>(
        '[data-ai-job], [data-ai-generating="1"]',
      )
      .forEach((el) => el.remove());
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

/**
 * 把纯文本代码转成"安全 HTML"再插入编辑器：
 *   - 转义 < > &，避免代码被当作 HTML 解析/插入（也就不会被"执行"）
 *   - 换行转 <br>，保留原始换行结构
 *   - 统一 \r\n / \r 为 \n，避免出现多余空行
 */
/**
 * 把纯文本代码转成 ProseMirror 可插入的「文本节点 + 硬换行」数组。
 * 完全不走 HTML 解析，因此不会出现 &lt; &amp; 之类的实体乱码，也不会执行代码。
 */
function codeToContent(code: string): Array<Record<string, any>> {
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  const nodes: Array<Record<string, any>> = [];
  lines.forEach((line, i) => {
    if (i > 0) nodes.push({ type: "hardBreak" });
    if (line.length > 0) nodes.push({ type: "text", text: line });
  });
  return nodes;
}

function insertPlainCode(
  ed: Editor,
  code: string,
  mode: "replace" | "insert",
  pos?: number,
) {
  const nodes = codeToContent(code);
  const chain = ed.chain().focus();
  if (mode === "replace" && pos !== undefined) {
    chain.deleteRange({ from: pos, to: pos + 1 });
  }
  if (nodes.length > 0) chain.insertContent(nodes);
  chain.run();
}

/**
 * 统计字数：正文文本 + 代码引用块里的原始代码（均不计空白字符）。
 * 代码引用块是原子节点，光用 doc.textContent 只会算到一个占位空白，
 * 所以这里遍历文档，遇到 refblock 时改取其原始代码的字数。
 */
function computeWordCount(ed: Editor, refblocks: Record<string, string>): number {
  let count = 0;
  ed.state.doc.descendants((node) => {
    if (node.isText) {
      count += (node.text ?? "").replace(/\s+/g, "").length;
    } else if (node.type.name === "refblock") {
      const id = (node.attrs as { refId?: string }).refId ?? "";
      count += (refblocks[id] ?? "").replace(/\s+/g, "").length;
    }
  });
  return count;
}

/**
 * 解析 Markdown 围栏代码段（```lang ... ```）。
 * 用于把"本软件复制出去的、已展开的代码块"在粘贴回来时原样还原为引用块，
 * 避免又被当成新代码二次识别、或把结构拆散。
 */
function parseFenced(
  text: string,
): Array<{ type: "text" | "code"; value: string }> {
  const re = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
  const segs: Array<{ type: "text" | "code"; value: string }> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) {
      const t = text.slice(last, m.index);
      if (t) segs.push({ type: "text", value: t });
    }
    let code = m[2];
    if (code.endsWith("\n")) code = code.slice(0, -1);
    segs.push({ type: "code", value: code });
    last = re.lastIndex;
  }
  if (last < text.length) {
    const t = text.slice(last);
    if (t) segs.push({ type: "text", value: t });
  }
  return segs;
}

/** 文字颜色（与 C++ 版一致，5 色） */
const TEXT_COLORS: { name: string; value: string }[] = [
  { name: "红色", value: "#E53935" },
  { name: "蓝色", value: "#4A90D9" },
  { name: "绿色", value: "#43A047" },
  { name: "白色", value: "#FFFFFF" },
  { name: "黑色", value: "#212121" },
];

interface PopoverState {
  kind: "size" | "color" | "divider" | "code";
  x: number;
  y: number;
  w: number;
  h: number;
  /** 分隔线节点位置（ProseMirror pos） */
  pos?: number;
  /** 代码引用块 uuid（kind === "code" 时使用） */
  uuid?: string;
}

/** 通用弹层：锚定在按钮下方，点击外部关闭，viewport 内自动翻转 */
function Popover({
  anchor,
  onClose,
  children,
}: {
  anchor: PopoverState;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: anchor.x, y: anchor.y + anchor.h + 6 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 等渲染完成后测量并夹取到视口内
    const layout = () => {
      const r = el.getBoundingClientRect();
      let x = clamp(anchor.x, 4, window.innerWidth - r.width - 8);
      let y = anchor.y + anchor.h + 6;
      if (y + r.height > window.innerHeight - 8) {
        y = Math.max(4, anchor.y - r.height - 6);
      }
      setPos({ x, y });
    };
    layout();
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") onClose();
        return;
      }
      const t = e.target as HTMLElement;
      // 点击工具栏按钮时交给按钮自身做开/关切换，避免"关了又被重新打开"
      if (t.closest?.(".tool-btn")) return;
      if (!ref.current?.contains(t)) onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={ref}
      className="popover"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}

/** 编辑器内容区：开启/关闭编辑时向外发出 HTML */
export default function EditorArea() {
  const loaded = useStore((s) => s.loaded);
  const notes = useStore((s) => s.notes);
  const currentId = useStore((s) => s.currentId);
  const updateContent = useStore((s) => s.updateContent);
  const refblocks = useStore((s) => s.refblocks);
  const refblockMeta = useStore((s) => s.refblockMeta);
  const setRefblock = useStore((s) => s.setRefblock);
  const removeRefblock = useStore((s) => s.removeRefblock);
  const setRefblockTitle = useStore((s) => s.setRefblockTitle);
  const eyeCare = useStore((s) => s.eyeCareMode);
  const editorFontSize = useStore((s) => s.editorFontSize);
  const editorFont = useStore((s) => s.editorFont);
  const editorLetterSpacing = useStore((s) => s.editorLetterSpacing);
  const editorLineHeight = useStore((s) => s.editorLineHeight);
  const editorZoom = useStore((s) => s.editorZoom);
  const setEditorZoom = useStore((s) => s.setEditorZoom);
  const showWordCount = useStore((s) => s.showWordCount);
  const aiFontSize = useStore((s) => s.aiFontSize);
  const aiQuota = useStore((s) => s.aiQuota);
  const openSettings = useStore((s) => s.openSettings);
  const notesSidebarOpen = useStore((s) => s.notesSidebarOpen);
  const toggleNotesSidebar = useStore((s) => s.toggleNotesSidebar);

  /** 「AI 润色」按钮的悬浮说明：让用户点之前就知道额度情况 */
  const aiQuotaTip = aiQuota
    ? aiQuota.free
      ? `AI 润色（免费不限量，今日已用 ${aiQuota.unlimitedUsedToday ?? 0} 次）`
      : aiQuota.member
        ? `AI 润色（会员，今日已用 ${aiQuota.memberUsedToday}/${aiQuota.memberCap} 次）`
        : `AI 润色（今日剩余 ${aiQuota.remainingToday}/${aiQuota.freeQuota} 次）`
    : "AI 润色";

  const note = notes.find((n) => n.id === currentId);
  /** 编辑器里**当前真正显示**的笔记 id：切换笔记有 180ms 淡出，淡出期间编辑器还停在旧笔记，
   *  onUpdate 必须写到旧 id，不能写到刚点的新 id（否则旧内容会被存进新笔记）。 */
  const displayedNoteIdRef = useRef<string | null>(currentId);
  /** 正在切换笔记（淡出 → 换内容 → 淡入）：期间不接受编辑器回写 */
  const switchingNoteRef = useRef(false);
  /** 笔记切换前记下的 id，用于作废旧润色任务、清理旧笔记里的占位框 */
  const previousNoteIdRef = useRef<string | null>(currentId);
  /** AI 润色任务令牌：切笔记 / 新任务时 +1，旧任务回来发现令牌不同就不再动编辑器 */
  const polishJobRef = useRef(0);
  /** 当前润色任务的滚动钉住释放函数（切笔记时立即松开） */
  const polishUnpinRef = useRef<(() => void) | null>(null);
  /** AI 润色浮钮 DOM：靠近窗口右/下边缘时用它实测宽度再夹取位置 */
  const aiFabRef = useRef<HTMLButtonElement>(null);

  const [fade, setFade] = useState<"idle" | "out" | "in">("idle");
  const firstRun = useRef(true);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [renamingRef, setRenamingRef] = useState<{ id: string; title: string } | null>(null);
  const [brushActive, setBrushActive] = useState(false);
  const brushRef = useRef<{
    bold: boolean;
    underline: boolean;
    strike: boolean;
    color: string | null;
    fontSize: number | null;
  } | null>(null);
  const [refMenu, setRefMenu] = useState<{ x: number; y: number } | null>(null);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const scrollEndTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前笔记字数（不含空白字符） */
  const [wordCount, setWordCount] = useState(0);

  /** 编辑区缩放提示：Ctrl + 滚轮时短暂浮出百分比，1.5s 后淡出 */
  const [zoomHud, setZoomHud] = useState(false);
  const zoomHudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 滚轮累计量：普通滚轮一格 deltaY≈100，累计 20px 走一步，缩放更跟手 */
  const zoomWheelAcc = useRef(0);

  const flashZoomHud = useCallback(() => {
    setZoomHud(true);
    if (zoomHudTimer.current) clearTimeout(zoomHudTimer.current);
    zoomHudTimer.current = setTimeout(() => {
      zoomHudTimer.current = null;
      setZoomHud(false);
    }, 1500);
  }, []);

  useEffect(
    () => () => {
      if (zoomHudTimer.current) clearTimeout(zoomHudTimer.current);
    },
    [],
  );

  /** 插入图片：隐藏文件选择器 + 进行中状态 */
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [imageBusy, setImageBusy] = useState(false);
  /** useEditor 的 editorProps 在编辑器创建时就要绑定，而真正的图片插入逻辑
   *  依赖 editor 实例（在 useEditor 之后才拿到），因此通过 ref 中转。 */
  const insertImagesRef = useRef<(files: File[], pos?: number) => void>(
    () => {},
  );

  /** AI 润色：按钮显示状态 / 位置 / 处理中 / 提示文字 */
  const [aiBtn, setAiBtn] = useState<{ from: number; to: number } | null>(null);
  const [aiBtnPos, setAiBtnPos] = useState({ x: 0, y: 0 });
  const [aiBusy, setAiBusy] = useState(false);
  const aiHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 上下模糊效果的显隐：
  //   - 滚动文字 / 点击回到顶部·回到底部 → 淡入显示
  //   - 编辑打字（页面未大幅移动）→ 淡出隐藏
  const [blurActive, setBlurActive] = useState(false);
  const blurHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const revealBlur = useCallback(() => {
    if (blurHideTimer.current) {
      clearTimeout(blurHideTimer.current);
      blurHideTimer.current = null;
    }
    setBlurActive(true);
  }, []);

  const hideBlur = useCallback(() => {
    if (blurHideTimer.current) {
      clearTimeout(blurHideTimer.current);
      blurHideTimer.current = null;
    }
    setBlurActive(false);
  }, []);

  const scheduleHideBlur = useCallback((delay: number) => {
    if (blurHideTimer.current) clearTimeout(blurHideTimer.current);
    blurHideTimer.current = setTimeout(() => {
      blurHideTimer.current = null;
      setBlurActive(false);
    }, delay);
  }, []);

  const editor = useEditor({
    extensions: EDITOR_EXTENSIONS,
    content: "",
    autofocus: false,
    editorProps: {
      transformPastedHTML: (html) => sanitizePastedHtml(html),
      // 粘贴图片：拦下浏览器把图片直接当 base64 HTML 塞进正文的行为，
      // 统一走「保存到 images/ + 插入 mpImage 节点」，避免 notes.json 被图片撑大。
      handlePaste: (_view, event) => {
        const files = imageFilesFromTransfer(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        insertImagesRef.current(files);
        return true;
      },
      // 从资源管理器拖入图片文件：插到鼠标落点位置（而不是光标处）
      handleDrop: (view, event) => {
        const dropEvent = event as DragEvent;
        const files = imageFilesFromTransfer(dropEvent.dataTransfer);
        if (files.length === 0) return false;
        dropEvent.preventDefault();
        const coords = view.posAtCoords({
          left: dropEvent.clientX,
          top: dropEvent.clientY,
        });
        insertImagesRef.current(files, coords?.pos);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      // 切笔记的淡出阶段：画面还是旧笔记，currentId 已经是新笔记。
      // 此时绝不能把旧 DOM 回写到新笔记；等内容真正换好后再恢复保存。
      if (!switchingNoteRef.current) {
        const id = displayedNoteIdRef.current;
        if (id) updateContent(id, ed.getHTML());
        setWordCount(computeWordCount(ed, useStore.getState().refblocks));
      }
      // 编辑打字：页面没有大幅移动时隐藏模糊效果
      hideBlur();
    },
  });

  /** 保存并插入图片：先把图片落盘拿到 image id，再插入 mpImage 节点。
   *  · 多张图片按选择顺序插入；
   *  · 单张失败（格式不支持 / 超过大小上限 / 写盘失败）只跳过这一张并提示；
   *  · 图片是块级节点，末尾补一个空段落，插完可以直接接着写。 */
  const insertImages = useCallback(
    async (files: File[], pos?: number) => {
      const ed = editor;
      if (!ed) return;
      const images = files.filter(isSupportedImageFile);
      if (images.length === 0) {
        showToast({
          text: "只能插入 PNG/JPG/GIF/WebP/BMP 图片",
          tone: "warn",
          key: "mp-image-type",
        });
        return;
      }
      setImageBusy(true);
      try {
        const ids: string[] = [];
        for (const file of images) {
          try {
            ids.push(await persistImageFile(file));
          } catch (e) {
            showToast({
              text: e instanceof Error ? e.message : "图片保存失败",
              tone: "error",
              key: "mp-image-save",
            });
          }
        }
        if (ids.length === 0) return;
        // tmpTag：给这一批图片打唯一标记，插入后据此在文档里找到「刚插进去的节点」。
        // 不能用 startPos + n 硬算位置：光标在空段落 / 段落首尾时 PM 会拆或丢空段落，
        // 块级节点可能落到光标之前，导致「连插两张，第二张排到第一张上面」。
        const tmpTag = `mpimg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const nodes: Array<Record<string, any>> = ids.map((id) => ({
          type: "mpImage",
          attrs: { imageId: id, mode: "normal", tmpTag },
        }));
        const docMax = ed.state.doc.content.size;
        const startPos =
          typeof pos === "number"
            ? Math.max(0, Math.min(pos, docMax))
            : ed.state.selection.from;
        const chain = ed.chain().focus();
        chain.insertContentAt(startPos, nodes);
        if (!chain.run()) return;

        // 找到刚插入的图片节点（可能被 PM 挪到 startPos 前后）
        const inserted: number[] = [];
        ed.state.doc.descendants((node, offset) => {
          if (
            node.type.name === "mpImage" &&
            (node.attrs as { tmpTag?: string | null }).tmpTag === tmpTag
          ) {
            inserted.push(offset);
            return false;
          }
          return true;
        });
        if (inserted.length === 0) return;
        let imagesEnd = 0;
        for (const offset of inserted) {
          const node = ed.state.doc.nodeAt(offset);
          imagesEnd = Math.max(imagesEnd, offset + (node?.nodeSize ?? 1));
        }
        const next = ed.state.doc.nodeAt(imagesEnd);
        if (!next || next.type.name !== "paragraph") {
          // 图片后面没有段落（例如插在文末）→ 补一个空段落，插完能直接接着写
          ed.chain().insertContentAt(imagesEnd, { type: "paragraph" }).run();
        }
        // 清掉临时标记：不落盘、不影响节点比较，避免脏属性留在撤消栈里
        let clearTr = ed.state.tr;
        for (const offset of inserted) {
          const node = ed.state.doc.nodeAt(offset);
          if (node && node.type.name === "mpImage") {
            clearTr = clearTr.setNodeMarkup(offset, undefined, {
              ...node.attrs,
              tmpTag: null,
            });
          }
        }
        if (clearTr.docChanged) ed.view.dispatch(clearTr);
        // 光标明确放到图片之后（段落内），连续插入图片时按顺序往后排
        ed.commands.focus(Math.min(imagesEnd + 1, ed.state.doc.content.size));
      } finally {
        setImageBusy(false);
      }
    },
    [editor],
  );

  // 4.9.5：侧栏开合会改变编辑区宽度，正文重新换行会让当前阅读位置
  // 漂移（甚至被自动滚动补偿带上去）。开合动画期间锚定顶部可见块，
  // 让用户正在看的那一行留在原位；用户主动滚动/按键立即释放。
  const prevSidebarOpenRef = useRef(notesSidebarOpen);
  useLayoutEffect(() => {
    if (prevSidebarOpenRef.current === notesSidebarOpen) return;
    prevSidebarOpenRef.current = notesSidebarOpen;
    return pinScrollAnchor(scrollRef.current, 600);
  }, [notesSidebarOpen]);

  // editorProps 里的粘贴/拖拽处理通过 ref 调到最新实现
  useEffect(() => {
    insertImagesRef.current = (files, pos) => {
      void insertImages(files, pos);
    };
  }, [insertImages]);

  /** 工具栏「插入图片」：打开系统文件选择器（支持多选） */
  const openImagePicker = useCallback(() => {
    if (imageBusy) return;
    imageInputRef.current?.click();
  }, [imageBusy]);

  const onImageInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      // 清空 input，否则连续选同一张图不会再触发 change
      e.target.value = "";
      if (files.length > 0) void insertImages(files);
    },
    [insertImages],
  );

  // AI 润色：输入停滞后显示「AI 润色」按钮（渐入渐出）
  // 计算按钮位置（视口坐标：与最后一段文字左对齐、贴在末行下方）
  const updateAiBtnPos = useCallback(
    (from: number, to: number) => {
      const ed = editor;
      if (!ed) return;
      try {
        const cEnd = ed.view.coordsAtPos(to - 1 >= from ? to - 1 : from);
        // 贴在末行文字末尾，垂直中心与文字行中心精确对齐
        const lineH = cEnd.bottom - cEnd.top;
        const rightX = cEnd.right ?? cEnd.left;
        // 用按钮真实尺寸夹取到视口内：正文顶到窗口右边框时，
        // 按钮不会被挤成竖排，也不会有一半跑出屏幕。
        const fabW = aiFabRef.current?.offsetWidth || 82;
        const fabH = aiFabRef.current?.offsetHeight || 21;
        const maxX = Math.max(8, window.innerWidth - fabW - 8);
        const maxY = Math.max(8, window.innerHeight - fabH - 8);
        setAiBtnPos({
          x: Math.min(Math.max(8, Math.round(rightX + 5)), maxX),
          y: Math.min(
            Math.max(8, Math.round(cEnd.top + lineH / 2 - fabH / 2)),
            maxY,
          ),
        });
      } catch {
        /* ignore */
      }
    },
    [editor],
  );

  // 按钮宽度受字体 / 缩放影响时，渲染后再兜底夹一次，避免越界
  useLayoutEffect(() => {
    const el = aiFabRef.current;
    if (!el) return;
    setAiBtnPos((p) => {
      const maxX = Math.max(8, window.innerWidth - el.offsetWidth - 8);
      const maxY = Math.max(8, window.innerHeight - el.offsetHeight - 8);
      const x = Math.min(Math.max(8, p.x), maxX);
      const y = Math.min(Math.max(8, p.y), maxY);
      return x === p.x && y === p.y ? p : { x, y };
    });
  }, [aiBtnPos.x, aiBtnPos.y, aiBtn]);

  // 取「最后一个分割点之后」的提示词范围：
  // 分割点包括可见分隔线（divider）与 AI 润色框（aiBlock），
  // 它们会切断上下文——AI 只润色其下方新编辑的内容；
  // 因此：润色框存在且下方无新内容时，按钮不会出现（需求 1、3）。
  const getDocRange = useCallback((ed: Editor) => {
    const doc = ed.state.doc;
    const nodes: { type: string; offset: number; size: number }[] = [];
    doc.forEach((node, offset) => {
      nodes.push({ type: node.type.name, offset, size: node.nodeSize });
    });
    let startIdx = 0;
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].type === "divider" || nodes[i].type === "aiBlock") {
        startIdx = i + 1;
        break;
      }
    }
    let from = -1;
    let to = -1;
    for (let i = startIdx; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.type !== "paragraph") continue;
      const node = doc.nodeAt(n.offset);
      if (!node || !node.textContent.trim()) continue;
      if (from < 0) from = n.offset;
      to = n.offset + n.size;
    }
    return from >= 0 && to >= 0 ? { from, to } : null;
  }, []);

  const showAiHint = useCallback(() => {
    const ed = editor;
    if (!ed) return;
    if (!useStore.getState().autoPolish) return;
    const r = getDocRange(ed);
    if (!r) {
      setAiBtn(null);
      return;
    }
    setAiBtn(r);
    updateAiBtnPos(r.from, r.to);
  }, [editor, getDocRange, updateAiBtnPos]);

  const scheduleAiHint = useCallback(() => {
    if (aiHintTimer.current) clearTimeout(aiHintTimer.current);
    setAiBtn(null);
    aiHintTimer.current = setTimeout(() => {
      aiHintTimer.current = null;
      showAiHint();
    }, 1200);
  }, [showAiHint]);

  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => scheduleAiHint();
    const onBlur = () => {
      if (aiHintTimer.current) clearTimeout(aiHintTimer.current);
      setAiBtn(null);
    };
    editor.on("update", onUpdate);
    editor.on("blur", onBlur);
    return () => {
      editor.off("update", onUpdate);
      editor.off("blur", onBlur);
    };
  }, [editor, scheduleAiHint]);

  // 滚动时让按钮跟随文字移动
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const onScroll = () => {
      if (aiBtn) updateAiBtnPos(aiBtn.from, aiBtn.to);
    };
    sc.addEventListener("scroll", onScroll);
    return () => sc.removeEventListener("scroll", onScroll);
  }, [aiBtn, updateAiBtnPos]);

  // AI 润色：立即插入只读方框（显示"正在润色"），AI 返回后逐段填充
  const polishRange = useCallback(
    async (from: number, to: number) => {
      const ed = editor;
      if (!ed) return;
      // 记下开始润色时「编辑器里真正显示」的笔记；异步结果只允许写回这一篇
      const noteId = displayedNoteIdRef.current;
      if (!noteId) return;
      const text = ed.state.doc.textBetween(from, to, "\n").trim();
      if (!text) return;
      // 先做长度预检：自动润色按钮默认润色「整篇提示词」，长笔记很容易超过
      // 服务端单次上限（2 万字符）。本地先拦下并说清怎么办，避免白跑一趟请求。
      if (text.length > AI_MAX_CHARS) {
        if (aiHintTimer.current) clearTimeout(aiHintTimer.current);
        setAiBtn(null);
        showToast({
          text: `选中内容 ${text.length} 字，超过单次上限 ${AI_MAX_CHARS} 字：请分段选中后再润色`,
          tone: "warn",
          duration: 4200,
        });
        return;
      }
      if (aiHintTimer.current) clearTimeout(aiHintTimer.current);
      setAiBtn(null);
      setAiBusy(true);

      // 本次任务令牌：切笔记 / 新任务都会 +1，旧任务回来一律停手
      const job = ++polishJobRef.current;
      // 写进占位框的临时标记：切笔记时据此从旧笔记 HTML 里精确删除占位框
      const jobId = `ai-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      const isCurrent = () =>
        polishJobRef.current === job && displayedNoteIdRef.current === noteId;

      // 方框插入 + 逐段生成期间把编辑区滚动位置钉住：
      // 方框就在用户点「AI 润色」的位置就地展开，画面不自动滚。
      // （下面的 finally 里会 release(600) 再钉 600ms，吸收最后的光标重定位）
      const releaseScrollPin = pinScroll(scrollRef.current, 30000);
      polishUnpinRef.current = releaseScrollPin;

      // 插入点：选区末尾所在段落之后（避免插入到文字中间导致错位）
      const $to = ed.state.doc.resolve(to);
      let endPos = to;
      for (let d = $to.depth; d > 0; d--) {
        if ($to.node(d).type.name === "paragraph") {
          endPos = $to.after(d);
          break;
        }
      }
      ed.chain()
        .focus()
        .insertContentAt(endPos, {
          type: "aiBlock",
          attrs: { text: "AI 正在润色…", generating: true, jobId },
        })
        .run();
      const pos = endPos;
      const setBox = (t: string, generating: boolean, clearJob = false) => {
        // 已经切走笔记 / 被新任务顶掉：不要再按旧位置改任何节点
        if (!isCurrent()) return;
        const cur = ed.state.doc.nodeAt(pos);
        // 方框可能已被用户删除（或位置被其它编辑改动）——此时不能再改属性，
        // 否则会把普通段落当成 AI 方框来写，造成内容错乱。
        if (!cur || cur.type.name !== "aiBlock") return;
        ed.view.dispatch(
          ed.state.tr.setNodeMarkup(pos, undefined, {
            ...cur.attrs,
            text: t,
            generating,
            ...(clearJob ? { jobId: null } : {}),
          }),
        );
      };
      // 立即写入"正在润色"，保证方框一定显示内容
      setBox("AI 正在润色…", true);

      try {
        const store = useStore.getState();
        const { result, quota } = await polishText(text, store.authToken);
        store.setAiQuota(quota);
        // 请求期间用户切走了笔记：结果是旧笔记的，丢弃，绝不能写进当前新笔记
        if (!isCurrent()) return;
        const lines = result.split("\n");
        let acc = "";
        for (let i = 0; i < lines.length; i++) {
          await new Promise((r) => setTimeout(r, i === 0 ? 60 : 90));
          if (!isCurrent()) return;
          acc = i === 0 ? lines[i] : acc + "\n" + lines[i];
          setBox(acc, true);
        }
        // 稍作停留，让最后一行也呈现模糊后再统一变清晰
        await new Promise((r) => setTimeout(r, 450));
        if (!isCurrent()) return;
        // 最后一帧：清掉 jobId，之后这篇笔记再切换也不会被当成“未完成占位框”清掉
        setBox(result, false, true);
        // 方框下方确保有一个空段落，供用户继续编辑
        const boxSize = ed.state.doc.nodeAt(pos)?.nodeSize ?? 0;
        const after = pos + boxSize;
        const next = ed.state.doc.nodeAt(after);
        if (
          !next ||
          !(next.type.name === "paragraph" && next.textContent.trim() === "")
        ) {
          ed.chain().insertContentAt(after, { type: "paragraph" }).run();
        }
        // 光标落到方框下方（方便接着写），但画面不跟着滚：
        // 否则整页会瞬间跳到方框底部，用户会以为界面自己动了。
        pinScroll(scrollRef.current, 500);
        ed.commands.focus(after + 1);
      } catch (e) {
        // 切笔记 / 任务被顶掉后回来的错误与当前笔记无关，不要弹提示、不要动新笔记
        if (!isCurrent()) return;
        const code = e instanceof AiError ? e.code : "error";
        const msg = e instanceof Error ? e.message : "AI 润色失败";
        // 失败时把占位方框删掉：方框是"结果容器"，失败原因用顶部提示 + 开通弹窗表达。
        // 否则「AI 润色失败：今日免费额度已用完…」会被永久写进用户笔记（还会存进 notes.json）。
        const boxNode = ed.state.doc.nodeAt(pos);
        if (boxNode && boxNode.type.name === "aiBlock") {
          ed.view.dispatch(ed.state.tr.delete(pos, pos + boxNode.nodeSize));
        }
        showToast({
          text: msg,
          tone: code === "rate_limited" ? "warn" : "error",
          duration: 4200,
        });        // 免费额度用完 → 直接弹出开通会员窗口；
        // 会员达到防滥用上限则不再弹（他已经是会员），只提示联系客服
        if (code === "free_exhausted") {
          const store = useStore.getState();
          store.openMember();
          void store.refreshAiQuota();
        } else {
          void useStore.getState().refreshAiQuota();
        }
      } finally {
        // 再多钉 600ms：让「光标重定位」这类异步自动滚动也落空
        releaseScrollPin(600);
        if (polishUnpinRef.current === releaseScrollPin) {
          polishUnpinRef.current = null;
        }
        // 被切笔记作废的旧任务不要碰新一轮任务的忙碌状态
        if (polishJobRef.current === job) setAiBusy(false);
      }
    },
    [editor],
  );

  // 把当前选区折叠为引用块（对齐 C++ 版 foldToRefBlock）：选区纯文本存 refblocks，占位替换选区。
  const foldSelectionToRefBlock = (ed = editor) => {
    if (!ed) return false;
    const { from, to } = ed.state.selection;
    if (from === to) return false;
    const code = ed.state.doc.textBetween(from, to, "\n");
    if (!code.trim()) return false;
    const uuid = uid();
    setRefblock(uuid, code);
    ed.chain().focus().insertContent({ type: "refblock", attrs: { refId: uuid } }).run();
    return true;
  };

  // 把折叠的引用块还原为普通文本（撤销折叠）：删除占位，代码原文插回光标处，并清掉数据。
  const restoreRefblock = () => {
    if (!editor) return;
    if (popover?.kind !== "code" || !popover.uuid) return;
    const pos = popover.pos;
    if (pos === undefined) return;
    const code = refblocks[popover.uuid] ?? "";
    insertPlainCode(editor, code, "replace", pos);
    removeRefblock(popover.uuid);
    setPopover(null);
  };

  // 彻底删除引用块：移除占位与代码原文。
  const deleteRefblock = () => {
    if (!editor) return;
    if (popover?.kind !== "code" || !popover.uuid) return;
    const pos = popover.pos;
    if (pos !== undefined) {
      editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run();
    }
    removeRefblock(popover.uuid);
    setPopover(null);
  };

  // 复制选中内容（优先原生富文本复制，失败则回退纯文本）
  const copySelection = () => {
    if (!editor) return;
    const sel = editor.state.selection;
    if (sel.empty) return;
    const ok = document.execCommand("copy");
    if (!ok) {
      const text = editor.state.doc.textBetween(sel.from, sel.to, "\n");
      navigator.clipboard?.writeText(text).catch(() => {});
    }
  };

  // 剪切选中内容（原生 cut 失败则复制纯文本后删除选区）
  const cutSelection = () => {
    if (!editor) return;
    const sel = editor.state.selection;
    if (sel.empty) return;
    const ok = document.execCommand("cut");
    if (!ok) {
      const text = editor.state.doc.textBetween(sel.from, sel.to, "\n");
      navigator.clipboard?.writeText(text).catch(() => {});
      editor.chain().focus().deleteSelection().run();
    }
  };

  // 回到笔记底部：滚动编辑区滚动容器（.editor-scroll），而非 ProseMirror 内容元素
  const scrollToBottom = () => {
    const sc = scrollRef.current;
    if (sc) {
      revealBlur();
      sc.scrollTo({ top: sc.scrollHeight, behavior: "smooth" });
    }
  };

  // 回到笔记顶部
  const scrollToTop = () => {
    const sc = scrollRef.current;
    if (sc) {
      revealBlur();
      sc.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  // 删除本页笔记中的空白行（空段落 + 段落内多余换行）
  const removeEmptyLines = () => {
    if (!editor) return;
    const { state, view } = editor;
    const { doc, schema } = state;
    // 空白判定：普通空白 + 不换行空格(\u00A0) + 全角空格(\u3000)
    // + 零宽字符，避免 Tab 缩进残留的 \u00A0 让空行"删不掉"
    const isBlank = (t: string) =>
      t.replace(/[\s\u00A0\u3000\u200B\uFEFF]+/g, "") === "";

    // 1) 空段落：整段删除
    // 注意：只含原子节点（待办框 / 代码引用块）的段落 textContent 也是空，
    // 但它们有可见内容，不能当成空白行删掉。
    const empties: { pos: number; size: number }[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "paragraph" || !isBlank(node.textContent)) return;
      let hasAtom = false;
      node.forEach((child) => {
        if (child.type.name === "todoBox" || child.type.name === "refblock") {
          hasAtom = true;
        }
      });
      if (hasAtom) return;
      empties.push({ pos, size: node.nodeSize });
    });
    const emptyStarts = new Set(empties.map((e) => e.pos));

    // 2) 非空段落里多余的换行：段首/段尾换行全删，连续换行只留一个
    const breaks: number[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "paragraph" || emptyStarts.has(pos)) return;
      const items: { type: string; offset: number }[] = [];
      node.forEach((child, offset) => {
        items.push({ type: child.type.name, offset });
      });
      let i = 0;
      while (i < items.length) {
        if (items[i].type !== "hardBreak") {
          i++;
          continue;
        }
        let j = i;
        while (j < items.length && items[j].type === "hardBreak") j++;
        const head = i === 0;
        const tail = j === items.length;
        const start = head || tail ? i : i + 1;
        for (let k = start; k < j; k++) {
          breaks.push(pos + 1 + items[k].offset);
        }
        i = j;
      }
    });

    if (empties.length === 0 && breaks.length === 0) return;

    const ranges = [
      ...empties.map((e) => ({ from: e.pos, to: e.pos + e.size })),
      ...breaks.map((p) => ({ from: p, to: p + 1 })),
    ].sort((a, b) => b.from - a.from);

    const tr = state.tr;
    for (const r of ranges) tr.delete(r.from, r.to);
    // 若整篇被删空，补回一个空段落，保证文档始终可用
    if (tr.doc.childCount === 0) {
      tr.insert(0, schema.nodes.paragraph.create());
    }
    view.dispatch(tr);
    view.focus();
  };

  // 设置本页笔记所有段落首行缩进 2 字符
  const setFirstLineIndent = () => {
    if (!editor) return;
    const { state, view } = editor;
    const { doc } = state;
    const tr = state.tr;
    doc.descendants((node, pos) => {
      if (node.type.name === "paragraph") {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, textIndent: "2em" });
      }
    });
    view.dispatch(tr);
  };

  /**
   * 打开 / 切换笔记后把光标和视口都放回文首。
   * ProseMirror 整篇替换内容后会把选区留在文末，而「光标贴近底部工具栏自动上滚」
   * 会因此把页面直接滚到底；编辑区放大（Ctrl + 滚轮）后尤其明显。
   * 这里显式把选区放到第一个段落开头，再兜底把滚动条归零。
   */
  const resetEditorToTop = (ed: Editor | null = editor) => {
    if (!ed) return;
    try {
      ed.commands.setTextSelection(1);
    } catch {
      // 极少数内容整篇都是原子节点（没有可落光标的文本块）时忽略，只把视口归零
    }
    const sc = scrollRef.current;
    if (sc) sc.scrollTop = 0;
  };

  /**
   * 作废当前 AI 润色任务。
   * 生成是异步的：用户点完润色马上切笔记时，旧请求回来若还按位置改节点，
   * 会把润色内容写进新笔记。这里作废令牌 + 清掉旧笔记里未完成的占位框。
   */
  const cancelActivePolish = useCallback((noteId: string | null) => {
    polishJobRef.current += 1;
    if (polishUnpinRef.current) {
      polishUnpinRef.current();
      polishUnpinRef.current = null;
    }
    setAiBusy(false);
    setAiBtn(null);
    if (aiHintTimer.current) {
      clearTimeout(aiHintTimer.current);
      aiHintTimer.current = null;
    }
    if (!noteId) return;
    // 旧笔记里可能已经落盘了「AI 正在润色…」占位框；切走后它永远不会再被填充，必须清掉
    const st = useStore.getState();
    const old = st.notes.find((n) => n.id === noteId);
    if (
      !old ||
      (!old.content.includes("data-ai-job") &&
        !old.content.includes("data-ai-generating"))
    ) {
      return;
    }
    const cleaned = stripPendingAiBlocks(old.content);
    if (cleaned !== old.content) st.updateContent(noteId, cleaned);
  }, []);

  // 切换笔记：立即标记过渡态 + 作废旧润色任务；过渡期间 onUpdate 不回写任何笔记
  useEffect(() => {
    const prev = previousNoteIdRef.current;
    if (prev === currentId) return;
    previousNoteIdRef.current = currentId;
    switchingNoteRef.current = true;
    if (prev) cancelActivePolish(prev);
  }, [currentId, cancelActivePolish]);

  useEffect(
    () => () => {
      polishJobRef.current += 1;
      polishUnpinRef.current?.();
    },
    [],
  );

  // 切换笔记：淡出 180ms OutCubic → 换内容 → 淡入 300ms OutCubic（首帧不播）
  useEffect(() => {
    if (!editor) return;
    if (!note) {
      editor.commands.setContent("", false);
      displayedNoteIdRef.current = null;
      switchingNoteRef.current = false;
      setWordCount(0);
      resetEditorToTop(editor);
      return;
    }
    if (firstRun.current) {
      firstRun.current = false;
      editor.commands.setContent(note.content || "", false);
      displayedNoteIdRef.current = note.id;
      switchingNoteRef.current = false;
      setWordCount(computeWordCount(editor, useStore.getState().refblocks));
      resetEditorToTop(editor);
      if (!note.content) editor.commands.focus();
      return;
    }
    setFade("out");
  }, [note?.id, editor]);

  const onFadeEnd = (e: React.AnimationEvent) => {
    if (e.animationName === "mp-fade-out") {
      editor?.commands.setContent(note?.content ?? "", false);
      displayedNoteIdRef.current = note?.id ?? null;
      switchingNoteRef.current = false;
      setWordCount(
        editor ? computeWordCount(editor, useStore.getState().refblocks) : 0,
      );
      resetEditorToTop(editor);
      if (note && !note.content) editor?.commands.focus();
      setFade("in");
    } else if (e.animationName === "mp-fade-in") {
      setFade("idle");
    }
  };

  // 格式刷：鼠标拖选完成 / Esc 取消
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onUp = () => {
      if (!brushRef.current) return;
      const sel = editor.state.selection;
      if (sel.empty) return;
      applyBrush(editor);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && brushRef.current) cancelBrush();
    };
    dom.addEventListener("mouseup", onUp);
    dom.addEventListener("keydown", onKey);
    return () => {
      dom.removeEventListener("mouseup", onUp);
      dom.removeEventListener("keydown", onKey);
    };
  }, [editor]);

  // 引用块占位被点击（NodeView 发来自定义事件）→ 打开代码展开弹层
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { uuid: string; pos?: number; x: number; y: number };
      setPopover({ kind: "code", x: d.x, y: d.y, w: 0, h: 0, pos: d.pos, uuid: d.uuid });
    };
    window.addEventListener("mp-refblock-click", h);
    return () => window.removeEventListener("mp-refblock-click", h);
  }, []);

  // 编辑器内右键：弹出操作菜单（有选区含剪切/复制等，无选区也可做整页操作）
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onCtx = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setRefMenu({ x: e.clientX, y: e.clientY });
    };
    dom.addEventListener("contextmenu", onCtx);
    return () => dom.removeEventListener("contextmenu", onCtx);
  }, [editor]);

  // 粘贴/输入智能识别长代码（对齐 C++ 版 detectLongCode）：≥3 行且含代码结构符号
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onPaste = (e: ClipboardEvent) => {
      // 关闭“代码块自动识别”时，粘贴不做任何检测，只能由用户手动添加代码块
      if (!useStore.getState().autoDetectCodeBlock) return;
      const text = (e.clipboardData?.getData("text/plain") ?? "").replace(
        /\r\n?/g,
        "\n",
      );
      if (!text.trim()) return;

      // 1) 含 Markdown 围栏（本软件复制出去的代码块）：原样还原，不再二次识别
      const segs = parseFenced(text);
      if (segs.some((s) => s.type === "code")) {
        e.preventDefault();
        e.stopPropagation();
        for (const seg of segs) {
          if (seg.type === "text") {
            if (seg.value) insertPlainCode(editor, seg.value, "insert");
          } else {
            const uuid = uid();
            setRefblock(uuid, seg.value);
            editor
              .chain()
              .focus()
              .insertContent({ type: "refblock", attrs: { refId: uuid } })
              .run();
          }
        }
        return;
      }

      // 2) 普通长代码：弹框询问是否折叠
      const lineCount = text.split("\n").length;
      const hasCode = /[<{\[]|function|SELECT|const|var |<\?xml|json|<html/i.test(text);
      if (lineCount >= 3 && hasCode) {
        e.preventDefault();
        e.stopPropagation();
        setPendingCode(text);
      }
    };
    // 捕获阶段监听：抢在 ProseMirror 处理粘贴之前拦截，
    // 否则 ProseMirror 会先插入一份原文，弹框确认后又插入折叠块，导致重复
    dom.addEventListener("paste", onPaste, true);
    return () => dom.removeEventListener("paste", onPaste, true);
  }, [editor]);

  // Tab 键：在光标处插入 2 个空白字符（缩进）
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") {
        e.preventDefault();
        editor.chain().focus().insertContent("\u00A0\u00A0").run();
      }
    };
    dom.addEventListener("keydown", onKey);
    return () => dom.removeEventListener("keydown", onKey);
  }, [editor]);

  // 编辑区缩放（4.9.x）：电脑上按住 Ctrl（macOS 为 Cmd）滚动鼠标滚轮，
  // 等比放大 / 缩小编辑区里的全部内容（文字、图片、代码块），但**不改字号**：
  // 用的是 CSS zoom，只是视觉缩放 + 重排，字体本身大小与格式都不变。
  // 必须用原生 wheel 监听并 passive:false，才能拦住 WebView2 的整页缩放与滚动。
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const onZoomWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) {
        zoomWheelAcc.current = 0;
        return;
      }
      e.preventDefault();
      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? sc.clientHeight : 1;
      const dy = e.deltaY * unit;
      if (!dy) return;
      zoomWheelAcc.current -= dy; // 向上滚 = 正数 = 放大
      const STEP = 20;
      const steps = Math.trunc(zoomWheelAcc.current / STEP);
      if (steps === 0) return;
      zoomWheelAcc.current -= steps * STEP;
      const current = useStore.getState().editorZoom;
      let next = normalizeEditorZoom(current * Math.pow(1.02, steps));
      // 10% 这类低档位四舍五入后可能原地不动，至少走 1%
      if (next === current) next = normalizeEditorZoom(current + Math.sign(steps));
      setEditorZoom(next);
      flashZoomHud();
    };
    sc.addEventListener("wheel", onZoomWheel, { passive: false });
    return () => sc.removeEventListener("wheel", onZoomWheel);
  }, [setEditorZoom, flashZoomHud]);

  // 监听编辑区滚动：到底部切换按钮 / 偏离顶部顶部渐隐 / 滚动中导航栏缩成细线
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return;
    const sync = () => {
      setAtBottom(sc.scrollHeight - sc.scrollTop - sc.clientHeight < 4);
      setScrolled(sc.scrollTop > 2);
    };
    // 鼠标滚轮滚动文字：淡入显示上下模糊，停止后由 scrollend / 兜底定时器淡出
    const onWheel = (e: WheelEvent) => {
      // Ctrl + 滚轮是编辑区缩放，不触发上下渐隐
      if (e.ctrlKey || e.metaKey) return;
      revealBlur();
      scheduleHideBlur(900);
    };
    // 滚动结束（含点击回到顶部/回到底部按钮的平滑滚动）：延迟淡出
    const onScrollEnd = () => scheduleHideBlur(300);
    const onScroll = () => {
      sync();
      setScrolling(true);
      if (scrollEndTimer.current) clearTimeout(scrollEndTimer.current);
      scrollEndTimer.current = setTimeout(() => setScrolling(false), 600);
    };
    sc.addEventListener("wheel", onWheel, { passive: true });
    sc.addEventListener("scroll", onScroll);
    sc.addEventListener("scrollend", onScrollEnd as EventListener);
    sync();
    return () => {
      sc.removeEventListener("wheel", onWheel);
      sc.removeEventListener("scroll", onScroll);
      sc.removeEventListener("scrollend", onScrollEnd as EventListener);
      if (scrollEndTimer.current) clearTimeout(scrollEndTimer.current);
      if (blurHideTimer.current) clearTimeout(blurHideTimer.current);
    };
  }, [editor, note?.id, revealBlur, scheduleHideBlur]);

  // 光标接近底部工具栏时自动轻微上滚，避免正在编辑的文字被工具栏遮挡
  useEffect(() => {
    const ed = editor;
    if (!ed) return;
    let raf = 0;
    const ensure = () => {
      const sc = scrollRef.current;
      const toolbar = document.querySelector(
        ".editor-toolbar",
      ) as HTMLElement | null;
      if (!sc || !toolbar) return;
      const sel = ed.state.selection;
      if (!sel || !sel.empty) return;
      let coords;
      try {
        coords = ed.view.coordsAtPos(sel.from);
      } catch {
        return;
      }
      const tTop = toolbar.getBoundingClientRect().top;
      const gap = 14;
      const overflow = coords.bottom + gap - tTop;
      if (overflow > 0.5) {
        const max = sc.scrollHeight - sc.clientHeight;
        sc.scrollTop = Math.min(sc.scrollTop + overflow, max);
      }
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(ensure);
    };
    const onSel = () => schedule();
    ed.on("selectionUpdate", onSel);
    return () => {
      cancelAnimationFrame(raf);
      ed.off("selectionUpdate", onSel);
    };
  }, [editor]);

  // 复制：代码引用块写入完整原文；普通文字显式写一份干净的 text/plain
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onCopy = (e: ClipboardEvent) => {
      try {
        const state = useStore.getState();
        const handled = handleCodeRefblockCopy(e, editor, {
          getCode: (id) => state.refblocks[id],
        });
        if (handled) return;

        // 4.9.2：部分目标软件（微信 / QQ / 某些输入框）读 text/plain 时会按
        // WebView2 的“可视换行”处理，导致每段中间凭空多出换行。这里在
        // ProseMirror 默认复制之后覆盖一份**按块分隔**的纯文本：
        //   · 块与块之间固定 "\n\n"；
        //   · 段内只有显式硬换行（Shift+Enter）才是 "\n"；
        //   · 代码引用块、AI 方框、待办框按原文 / 符号转成文本。
        // text/html 仍保留 ProseMirror 的富文本序列化，粘到 Word/浏览器
        // 仍带加粗、颜色、字号。
        const { from, to } = editor.state.selection;
        if (from === to) return;
        const refblocks = state.refblocks;
        const plain = editor.state.doc.textBetween(
          from,
          to,
          "\n\n",
          (node) => {
            if (node.type.name === "hardBreak") return "\n";
            if (node.type.name === "aiBlock") {
              return String((node.attrs as { text?: string }).text ?? "");
            }
            if (node.type.name === "todoBox") {
              return (node.attrs as { checked?: boolean }).checked ? "☑ " : "☐ ";
            }
            if (node.type.name === "refblock") {
              const id = (node.attrs as { refId?: string }).refId ?? "";
              const code = refblocks[id] ?? "";
              return code ? "\n" + code + "\n" : "";
            }
            // 4.9.4：图片在纯文本里不再被整张丢掉
            if (node.type.name === "mpImage") return IMAGE_PLACEHOLDER;
            return "";
          },
        );
        // 4.9.4：选区含图片时，ProseMirror 默认序列化只有 data-mp-image 没有
        // src，复制到外部软件会丢图。这里用带 data URL 的序列化器重写
        // text/html（notes.json 仍然只存 image id，不会写入 base64）。
        let html = "";
        if (selectionHasImage(editor)) {
          try {
            html = selectionHtmlWithImages(editor, from, to);
          } catch {
            html = "";
          }
        }
        if (html) e.clipboardData?.setData("text/html", html);
        if (plain) e.clipboardData?.setData("text/plain", plain);
        if (html || plain) e.preventDefault();

        // 只选中一张图片：除 HTML 外再写入 image/png 位图，粘贴到
        // 微信 / QQ / Word / 画图等只认图片格式的软件也能直接出图。
        const single = singleSelectedImage(editor);
        if (single) {
          const imageId = String(
            (single.attrs as { imageId?: string }).imageId ?? "",
          );
          if (imageId) {
            void (async () => {
              try {
                const dataUrl =
                  peekImageDataUrl(imageId) ?? (await loadImageDataUrl(imageId));
                await copyImageDataUrlToClipboard(dataUrl, {
                  html: html || undefined,
                  plain: plain || IMAGE_PLACEHOLDER,
                });
              } catch {
                /* 保持事件中已写入的 HTML / 纯文本兜底 */
              }
            })();
          }
        }
      } catch {
        /* 失败则走浏览器默认复制 */
      }
    };
    dom.addEventListener("copy", onCopy);
    return () => dom.removeEventListener("copy", onCopy);
  }, [editor]);

  if (!editor) return null;

  // 仅当整段选区「全部」应用了某 mark 时才算激活（混合状态不算），
  // 避免 TipTap 默认 rangeHasMark 在部分应用时误判为激活。
  const isMarkFullyActive = (type: string) => {
    const { from, to, empty } = editor.state.selection;
    const markType = editor.state.schema.marks[type];
    if (!markType) return false;
    if (empty) {
      return !!markType.isInSet(
        editor.state.storedMarks || editor.state.selection.$from.marks(),
      );
    }
    let has = false;
    let all = true;
    editor.state.doc.nodesBetween(from, to, (node) => {
      if (node.isText) {
        has = true;
        if (!markType.isInSet(node.marks)) all = false;
      }
    });
    return has && all;
  };

  const openPopover = (
    kind: PopoverState["kind"],
    rect: DOMRect | null,
    pos?: number,
  ) => {
    if (!rect) return;
    setPopover({ kind, x: rect.left, y: rect.top, w: rect.width, h: rect.height, pos });
  };

  const cancelBrush = () => {
    brushRef.current = null;
    setBrushActive(false);
  };

  // 格式刷：把源格式完整套用到目标选区（有则加、无则去），
  // 用 ProseMirror 事务一次性处理，跨段、多 mark 都可靠
  const applyBrush = (ed = editor) => {
    const b = brushRef.current;
    if (!b || !ed) return;
    const { state } = ed;
    const { from, to } = state.selection;
    if (from === to) {
      cancelBrush();
      return;
    }
    const { tr, schema } = state;
    const apply = (name: string, on: boolean, attrs?: Record<string, unknown>) => {
      const mt = schema.marks[name];
      if (!mt) return;
      if (on) tr.addMark(from, to, mt.create(attrs));
      else tr.removeMark(from, to, mt);
    };
    apply("bold", b.bold);
    apply("underline", b.underline);
    apply("strike", b.strike);
    apply("textStyle", !!(b.color || b.fontSize), {
      color: b.color ?? null,
      fontSize: b.fontSize ?? null,
    });
    ed.view.dispatch(tr);
    ed.view.focus();
    cancelBrush();
  };

  const onBrushClick = () => {
    if (brushActive) {
      cancelBrush();
      return;
    }
    const ts = editor.getAttributes("textStyle") as {
      color?: string;
      fontSize?: number;
    };
    brushRef.current = {
      bold: editor.isActive("bold"),
      underline: editor.isActive("underline"),
      strike: editor.isActive("strike"),
      color: ts.color ?? null,
      fontSize: ts.fontSize ?? null,
    };
    setBrushActive(true);
  };

  /** 插入待办框：
   *  · 有选中文字 → 在**选中文字前面**插入一个空方框（选中的文字原样保留在后面）；
   *  · 没有选中 → 就在光标处插入一个空方框。
   *  行内原子节点；点击勾选交互在 TodoBoxNode 的 NodeView 里。 */
  const insertTodoBox = () => {
    const { from } = editor.state.selection;
    editor
      .chain()
      .focus()
      .insertContentAt(from, { type: "todoBox", attrs: { checked: false } })
      .run();
  };

  const textStyle = editor.getAttributes("textStyle") as {
    color?: string;
    fontSize?: number;
  };
  const tsColor = TEXT_COLORS.find((c) => c.value === textStyle.color);
  const tsSize = textStyle.fontSize ?? null;

  const bg = eyeCare ? "#FFF8E7" : "#FFFFFF";

  return (
    <>
    <div
      className={
        "editor-panel" +
        (scrolled ? " scrolled" : "") +
        (blurActive ? " blur-active" : "")
      }
      style={
        {
          background: bg,
          "--editor-bg": bg,
          "--editor-font-size": `${editorFontSize}px`,
          "--ai-font-size": `${aiFontSize}pt`,
          // 编辑区全局字体：只作用于 .ProseMirror，软件 UI 字体不受影响
          "--editor-font-family": editorFontStack(editorFont),
          "--editor-letter-spacing": `${editorLetterSpacing}px`,
          "--editor-line-height": String(editorLineHeight),
          // 供 CSS 把顶部 74px（透明标题栏 / 淡出层）换算回「不随缩放变化」
          "--editor-zoom": String(editorZoom / 100),
        } as React.CSSProperties
      }
    >
      {/* 编辑区缩放提示：Ctrl + 滚轮时短暂浮出，点击可恢复 100% */}
      <button
        type="button"
        className={"editor-zoom-hud" + (zoomHud ? " show" : "")}
        data-editor-zoom={editorZoom}
        tabIndex={zoomHud ? 0 : -1}
        aria-hidden={!zoomHud}
        title={`编辑区缩放 ${editorZoom}%（Ctrl + 滚轮调整，点击恢复 100%）`}
        aria-label={`编辑区缩放 ${editorZoom}%，点击恢复 100%`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setEditorZoom(EDITOR_ZOOM_DEFAULT);
          flashZoomHud();
        }}
      >
        <span className="editor-zoom-num" aria-live="polite">
          {editorZoom}%
        </span>
        <span className="editor-zoom-tip">Ctrl + 滚轮缩放</span>
      </button>

      {/* ===== 编辑区 ===== */}
      <div
        ref={scrollRef}
        className={
          "editor-scroll" +
          (fade === "out" ? " mp-fade-out" : fade === "in" ? " mp-fade-in" : "")
        }
        onAnimationEnd={onFadeEnd}
        onMouseDown={(e) => {
          // 仅左键；点击编辑区任意位置（含文字之外的空白）都能聚焦并出现光标
          if (e.button !== 0) return;
          const t = e.target as HTMLElement;
          if (t.closest(".ProseMirror")) return; // 内容区交给 ProseMirror 自行处理
          const res = editor.view.posAtCoords({
            left: e.clientX,
            top: e.clientY,
          });
          if (res && typeof res.pos === "number") {
            editor.chain().focus(res.pos).run();
          } else {
            editor.commands.focus("end");
          }
        }}
      >
        <EditorContent
          editor={editor}
          className="editor-content"
          data-editor-zoom={editorZoom}
          style={{ zoom: editorZoom / 100 }}
        />
        <div className="editor-boundary" aria-hidden="true" />
        {note && showWordCount && wordCount > 0 && (
          <div className="editor-wordcount">{wordCount} 字</div>
        )}
        {!note && loaded && (
          <div className="editor-empty">
            <div className="editor-empty-guide">
              <div className="editor-empty-title">还没有笔记</div>
              <div className="editor-empty-sub">
                {notesSidebarOpen
                  ? "点右下角笔记栏底部的「＋」，写下第一条"
                  : "先点右下角的「展开笔记栏」，再点底部的「＋」新建"}
              </div>
              <button
                className="editor-empty-btn"
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (!notesSidebarOpen) toggleNotesSidebar();
                }}
                style={{ display: notesSidebarOpen ? "none" : undefined }}
              >
                展开笔记栏
              </button>
            </div>
            {/* 指向右下角新建按钮的引导箭头（侧栏开合位置一致，都指向右下角） */}
            <div className="editor-empty-arrow" aria-hidden="true">
              <svg viewBox="0 0 84 84" fill="none" aria-hidden="true">
                <path
                  d="M8 10c26 2 40 13 45 32 2.4 9 .8 17-3 25"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray="1 7"
                />
                <path
                  d="M42 58l8 11 11-7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
        )}
      </div>

      {/* 插入图片用的隐藏文件选择器：工具栏按钮只负责触发 click，
          这样不依赖 Tauri 的文件对话框插件，也方便自动化测试直接设文件 */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/bmp"
        multiple
        data-mp-image-input="1"
        style={{ display: "none" }}
        onChange={onImageInputChange}
      />

      {/* ===== 弹层 ===== */}
      {popover?.kind === "size" && (
        <Popover anchor={popover} onClose={() => setPopover(null)}>
          <div className="pop-menu pop-size">
            {FONT_SIZES.map((pt) => (
              <div
                key={pt}
                className={
                  "pop-row" + (tsSize === pt ? " pop-row-on" : "")
                }
                onClick={() => {
                  editor.chain().focus().setFontSize(pt).run();
                  setPopover(null);
                }}
              >
                <span>{pt}</span>
                <span className="pop-row-unit">pt</span>
                {tsSize === pt && <span className="pop-row-check">✓</span>}
              </div>
            ))}
          </div>
        </Popover>
      )}
      {popover?.kind === "color" && (
        <Popover anchor={popover} onClose={() => setPopover(null)}>
          <div className="pop-menu pop-color">
            {TEXT_COLORS.map((c) => (
              <div
                key={c.value}
                className={"pop-row" + (tsColor?.value === c.value ? " pop-row-on" : "")}
                onClick={() => {
                  editor.chain().focus().setColor(c.value).run();
                  setPopover(null);
                }}
              >
                <span className="pop-dot" style={{ background: c.value }} />
                <span>{c.name}</span>
                {tsColor?.value === c.value && <span className="pop-row-check">✓</span>}
              </div>
            ))}
          </div>
        </Popover>
      )}
      {popover?.kind === "code" && popover.uuid && (
        <Popover anchor={popover} onClose={() => setPopover(null)}>
          <div className="pop-menu pop-code">
            <div className="pop-code-head">
              <span>代码引用块</span>
              <span className="pop-code-meta">
                {refblocks[popover.uuid]
                  ? `${refblocks[popover.uuid].split("\n").length} 行`
                  : "（无内容）"}
              </span>
            </div>
            <pre>{(refblocks[popover.uuid] ?? "").replace(/\r\n?/g, "\n") || "（无内容）"}</pre>
            <div className="pop-code-actions">
              <button
                className="btn"
                onClick={() => {
                  const id = popover.uuid!;
                  const code = refblocks[id] ?? "";
                  const manual = refblockMeta[id];
                  const meta = analyzeCodeBlock(
                    code,
                    undefined,
                    manual?.manualTitle ? manual.title : undefined,
                  );
                  setRenamingRef({ id, title: meta.title });
                }}
              >
                重命名
              </button>
              <button className="btn" onClick={restoreRefblock}>
                还原为文本
              </button>
              <button className="btn btn-danger" onClick={deleteRefblock}>
                删除
              </button>
            </div>
          </div>
        </Popover>
      )}

      {renamingRef && (
        <InputDialog
          title="重命名代码块"
          initial={renamingRef.title}
          onConfirm={(v) => {
            setRefblockTitle(renamingRef.id, v);
            setRenamingRef(null);
            setPopover(null);
          }}
          onCancel={() => setRenamingRef(null)}
        />
      )}

      {/* 编辑器右键菜单：选中文字后的常用操作 */}
      {createPortal(
        <button
          ref={aiFabRef}
          className={"ai-polish-fab" + (aiBtn && !aiBusy ? " show" : "")}
          style={{ left: aiBtnPos.x, top: aiBtnPos.y }}
          title={aiQuotaTip}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (aiBtn && !aiBusy) void polishRange(aiBtn.from, aiBtn.to);
          }}
        >
          <Icon src={aiSvg} size={12} />
          AI 润色
        </button>,
        document.body,
      )}

      {refMenu && (
        <ContextMenu
          x={refMenu.x}
          y={refMenu.y}
          items={[
            {
              row: [
                {
                  label: "格式刷",
                  icon: <Icon src={brushSvg} size={16} />,
                  onClick: () => onBrushClick(),
                },
                {
                  label: "剪切",
                  icon: <Icon src={cutSvg} size={16} />,
                  onClick: () => cutSelection(),
                },
                {
                  label: "复制",
                  icon: <Icon src={copySvg} size={16} />,
                  onClick: () => copySelection(),
                },
                {
                  label: "删除",
                  icon: <Icon src={shanchuSvg} size={16} />,
                  danger: true,
                  onClick: () => editor.chain().focus().deleteSelection().run(),
                },
              ],
            },
            { separator: true },
            {
              label: "加粗",
              icon: <Icon src={boldSvg} size={15} />,
              onClick: () => editor.chain().focus().toggleBold().run(),
            },
            {
              label: "下划线",
              icon: <Icon src={underlineSvg} size={15} />,
              onClick: () => editor.chain().focus().toggleUnderline().run(),
            },
            {
              label: "删除线",
              icon: <Icon src={strikeSvg} size={15} />,
              onClick: () => editor.chain().focus().toggleStrike().run(),
            },
            {
              label: "文字大小",
              icon: <Icon src={fontSvg} size={15} />,
              children: FONT_SIZES.map((pt) => ({
                label: `${pt} pt`,
                onClick: () => editor.chain().focus().setFontSize(pt).run(),
              })),
            },
            {
              label: "文字颜色",
              icon: <Icon src={paletteSvg} size={15} />,
              children: TEXT_COLORS.map((c) => ({
                label: c.name,
                icon: <span className="ctx-dot" style={{ background: c.value }} />,
                onClick: () => editor.chain().focus().setColor(c.value).run(),
              })),
            },
            { separator: true },
            {
              label: "删除空白行",
              onClick: () => removeEmptyLines(),
            },
            {
              label: "首行缩进2字符",
              onClick: () => setFirstLineIndent(),
            },
            { separator: true },
            {
              label: aiBusy ? "AI 润色中…" : "AI 润色",
              icon: <Icon src={aiSvg} size={15} />,
              onClick: () => {
                if (aiBusy) return;
                const { from, to } = editor.state.selection;
                if (from !== to) {
                  void polishRange(from, to);
                  return;
                }
                // 若选区已丢失，则退回整篇提示词
                const r = getDocRange(editor);
                if (r) void polishRange(r.from, r.to);
              },
            },
            {
              label: "折叠为代码引用块",
              icon: <Icon src={codeSvg} size={15} />,
              onClick: () => foldSelectionToRefBlock(),
            },
          ]}
          onClose={() => setRefMenu(null)}
        />
      )}

      {/* 粘贴长代码智能识别：确认是否折叠为引用块 */}
      {pendingCode !== null && (
        <ConfirmDialog
          title="检测到长代码"
          message="检测到长代码，是否折叠为引用块？"
          confirmText="折叠"
          onConfirm={() => {
            const uuid = uid();
            setRefblock(uuid, pendingCode);
            editor.chain().focus().insertContent({ type: "refblock", attrs: { refId: uuid } }).run();
            setPendingCode(null);
          }}
          onCancel={() => {
            if (pendingCode) insertPlainCode(editor, pendingCode, "insert");
            setPendingCode(null);
          }}
        />
      )}
    </div>

    {/* ===== 底部工具栏（贯穿横条正上方） =====
        4.8.6 顺序（左 → 右，与设置界面底部工具栏结构一致）：
          格式刷 | 文字大小、文字颜色 | 加粗、下划线、删除线、分隔线、插入图片 |
          待办框、回到底部 | 设置
        每个按钮带 data-tool（稳定锚点，供自动化校验顺序用；
        「回到底部」按钮的 title 会随滚动状态变化，不能当锚点） */}
    <div
      className={"editor-toolbar" + (scrolling ? " scrolling" : "")}
      onMouseDown={(e) => e.preventDefault()}
    >
      {/* 第 1 组：格式刷 */}
      <button
        className={"tool-btn" + (brushActive ? " tool-checked" : "")}
        data-tool="format-brush"
        title="格式刷（点击后选中要应用格式的文字）"
        onClick={onBrushClick}
      >
        <Icon src={brushSvg} size={18} />
      </button>
      <div className="tool-vline" />
      {/* 第 2 组：文字大小、文字颜色 */}
      <button
        className="tool-btn"
        data-tool="font-size"
        title="文字大小"
        onClick={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          if (popover?.kind === "size") setPopover(null);
          else openPopover("size", rect);
        }}
      >
        <Icon src={fontSvg} size={18} />
      </button>
      <button
        className="tool-btn"
        data-tool="text-color"
        title="文字颜色"
        onClick={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          if (popover?.kind === "color") setPopover(null);
          else openPopover("color", rect);
        }}
      >
        <Icon src={paletteSvg} size={18} />
        <span
          className="tool-color-bar"
          style={{ background: tsColor?.value ?? "#212121" }}
        />
      </button>
      <div className="tool-vline" />
      {/* 第 3 组：加粗、下划线、删除线、分隔线 */}
      <button
        className={"tool-btn" + (isMarkFullyActive("bold") ? " tool-checked" : "")}
        data-tool="bold"
        title="加粗"
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Icon src={boldSvg} size={18} />
      </button>
      <button
        className={"tool-btn" + (isMarkFullyActive("underline") ? " tool-checked" : "")}
        data-tool="underline"
        title="下划线"
        onClick={() => editor.chain().focus().toggleUnderline().run()}
      >
        <Icon src={underlineSvg} size={18} />
      </button>
      <button
        className={"tool-btn" + (isMarkFullyActive("strike") ? " tool-checked" : "")}
        data-tool="strike"
        title="删除线"
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Icon src={strikeSvg} size={18} />
      </button>
      <button
        className="tool-btn"
        data-tool="divider"
        title="插入分隔线"
        onClick={() =>
          editor
            .chain()
            .focus()
            .insertContent([{ type: "divider" }, { type: "paragraph" }])
            .run()
        }
      >
        <Icon src={dividerSvg} size={18} />
      </button>
      <button
        className="tool-btn"
        data-tool="insert-image"
        title={
          imageBusy ? "正在插入图片…" : "插入图片（也可直接粘贴或拖入图片）"
        }
        aria-label="插入图片"
        // 别让按钮抢走编辑器焦点：否则文件选择器关闭后选区/光标会丢
        onMouseDown={(e) => e.preventDefault()}
        onClick={openImagePicker}
      >
        <Icon src={imageSvg} size={18} />
      </button>
      <div className="tool-vline" />
      {/* 第 4 组：待办框、回到底部（滚到底后变成回到顶部） */}
      <button
        className="tool-btn"
        data-tool="todo-box"
        title="待办框（选中文字时插在文字前面；点正文方框可勾选）"
        aria-label="待办框"
        // 别让按钮抢走编辑器焦点：否则「选中文字 → 点待办框」的选区会丢
        onMouseDown={(e) => e.preventDefault()}
        onClick={insertTodoBox}
      >
        <Icon src={todoBoxSvg} size={18} />
      </button>
      <button
        className="tool-btn"
        data-tool="scroll"
        title={atBottom ? "回到顶部" : "回到底部"}
        onClick={atBottom ? scrollToTop : scrollToBottom}
      >
        <Icon
          src={arrowDownSvg}
          size={18}
          className={"tool-icon-rot" + (atBottom ? " tool-icon-flip" : "")}
        />
      </button>
      <div className="tool-vline" />
      {/* 第 5 组：设置 */}
      <button
        className="tool-btn"
        data-tool="settings"
        title="设置"
        aria-label="设置"
        onClick={() => openSettings(false)}
      >
        <Icon src={designSvg} size={18} />
      </button>
    </div>
    </>
  );
}
