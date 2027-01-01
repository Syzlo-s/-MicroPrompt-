import { Extension, Node, mergeAttributes } from "@tiptap/core";
import Paragraph from "@tiptap/extension-paragraph";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import type { NodeViewProps } from "@tiptap/react";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";
import { analyzeCodeBlock } from "../utils/codeBlockAnalyzer";
import { pinScroll } from "../utils/scrollPin";
import { showToast } from "../utils/toast";
import { loadImageDataUrl, peekImageDataUrl } from "../utils/noteImages";
import { copyImageDataUrlToClipboard } from "../utils/clipboardImages";
import { exportImage, getImageExportDir } from "../backend";
import FolderPicker from "../components/FolderPicker";

/* ============================================================
 * 段落扩展：在默认 paragraph 基础上支持首行缩进（text-indent）
 * 用于右键菜单「首行缩进2字符」；随笔记 HTML 持久化
 * ============================================================ */
export const IndentParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      textIndent: {
        default: null as string | null,
        parseHTML: (el: HTMLElement) => el.style.textIndent || null,
        renderHTML: (attrs: Record<string, unknown>) => {
          if (!attrs.textIndent) return {};
          return { style: `text-indent:${attrs.textIndent}` };
        },
      },
      aiGenerated: {
        default: false,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-ai") === "1",
        renderHTML: (attrs: Record<string, unknown>) => {
          if (!attrs.aiGenerated) return {};
          return { "data-ai": "1", contenteditable: "false" };
        },
      },
      aiGenerating: {
        default: false,
        parseHTML: () => false,
        renderHTML: (attrs: Record<string, unknown>) => {
          if (!attrs.aiGenerating) return {};
          return { "data-ai-generating": "1" };
        },
      },
    };
  },
});

/* ============================================================
 * 字号 Mark（textStyle 全局属性）：<span style="font-size:10pt">
 * 档位与 C++ 版一致：8/10/12/14/16/18/20/24/28/32
 * ============================================================ */
export const FONT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32];

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    fontSize: {
      setFontSize: (pt: number) => ReturnType;
      unsetFontSize: () => ReturnType;
    };
    refblock: {
      insertRefblock: (id: string) => ReturnType;
    };
  }
}

export const FontSize = Extension.create({
  name: "fontSize",

  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          fontSize: {
            default: null as number | null,
            parseHTML: (el: HTMLElement) => {
              const v = el.style.fontSize;
              if (!v) return null;
              const m = /^([\d.]+)\s*pt$/i.exec(v);
              if (m) return Math.round(parseFloat(m[1]) * 100) / 100;
              return null;
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              if (!attrs.fontSize) return {};
              return { style: `font-size: ${attrs.fontSize}pt` };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize:
        (pt: number) =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize: pt }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain()
            .setMark("textStyle", { fontSize: null })
            .removeEmptyTextStyle()
            .run(),
    };
  },
});

/* ============================================================
 * 分隔线 Node：<hr data-style="N"/>
 *   4.0.0 起统一样式（细线，与 AI 润色框框线一致）；
 *   保留 data-style 以兼容旧笔记，n 不再影响显示。
 *   块高固定 22px（对齐 C++ kHrBlockHeight），线居中
 *   注：用户可见文案统一叫「分隔线」（不是「分割线」）
 * ============================================================ */
export interface DividerAttrs {
  style: number;
}

export const DividerNode = Node.create({
  name: "divider",
  group: "block",
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      style: {
        default: 0,
        parseHTML: (el: HTMLElement) => {
          const v = parseInt(el.getAttribute("data-style") || "0", 10);
          return Number.isFinite(v) ? v : 0;
        },
        renderHTML: (attrs: { style: number }) => ({
          "data-style": String(attrs.style),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "hr" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["hr", HTMLAttributes];
  },

  addNodeView() {
    return ReactNodeViewRenderer(DividerView);
  },
});

function DividerView({ selected }: NodeViewProps) {
  return (
    <NodeViewWrapper
      className={"mp-divider" + (selected ? " mp-divider-selected" : "")}
    />
  );
}

/* ============================================================
 * 引用块占位 Node：<span data-refblock="uuid">　</span>
 *   Phase 1 仅保证：加载不破坏既有内容、保存时原样序列化；
 *   展开/识别交互在 Phase 3 实现。
 * ============================================================ */
export const RefblockNode = Node.create({
  name: "refblock",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      refId: {
        default: "" as string,
        parseHTML: (el: HTMLElement) =>
          el.getAttribute("data-refblock") || "",
        renderHTML: (attrs: { refId: string }) => ({
          "data-refblock": attrs.refId,
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-refblock]",
        getAttrs: (el: HTMLElement) => ({
          refId: el.getAttribute("data-refblock") || "",
        }),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      { "data-refblock": HTMLAttributes?.["data-refblock"] ?? "" },
      "　",
    ];
  },

  addCommands() {
    return {
      insertRefblock:
        (id: string) =>
        ({ chain }) =>
          chain()
            .insertContent({ type: this.name, attrs: { refId: id } })
            .run(),
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(RefblockView);
  },
});

function RefblockView({
  node,
  getPos,
}: {
  node: unknown;
  getPos: () => number | undefined;
}) {
  const refId = (node as { attrs: { refId: string } }).attrs.refId;
  const code = useStore((s) => s.refblocks[refId]);
  const manual = useStore((s) => s.refblockMeta[refId]);

  const meta = useMemo(
    () =>
      analyzeCodeBlock(
        code ?? "",
        undefined,
        manual?.manualTitle ? manual.title : undefined,
      ),
    [code, manual?.manualTitle, manual?.title],
  );

  return (
    <NodeViewWrapper
      as="span"
      className="mp-refblock"
      data-refblock={refId}
      data-language={meta.language}
      title="代码引用（点击展开，可重命名/还原/删除）"
      contentEditable={false}
      onClick={(e: React.MouseEvent) => {
        e.preventDefault();
        const pos = getPos();
        window.dispatchEvent(
          new CustomEvent("mp-refblock-click", {
            detail: { uuid: refId, pos, x: e.clientX, y: e.clientY },
          }),
        );
      }}
    >
      <span className="mp-refblock-tag">{`<${meta.title}>`}</span>
    </NodeViewWrapper>
  );
}

/* ============================================================
 * AI 润色方框节点（4.0.0）：atom 只读节点，文本存于 attrs.text
 *   - 不可编辑、光标不可进入
 *   - 生成中：NodeView 带逐段生成 + 模糊
 * ============================================================ */
function AiBlockView({ node, editor, getPos }: NodeViewProps) {
  const attrs = node.attrs as {
    text?: string;
    generating?: boolean;
    collapsed?: boolean;
  };
  const text = String(attrs.text ?? "");
  const lines = text.split("\n");
  const title = (lines[0] ?? "").trim() || "AI 润色";
  const bodyLines = lines.slice(1);
  const collapsed = Boolean(attrs.collapsed);
  const generating = Boolean(attrs.generating);

  // 复制润色结果：双击方框任意位置，或点右上角「复制」按钮
  const copyText = useCallback(
    (e?: React.MouseEvent) => {
      e?.preventDefault();
      e?.stopPropagation();
      if (generating) return;
      const payload = text.trim();
      if (!payload) return;
      const done = () =>
        showToast({
          text: "已复制到剪贴板",
          tone: "success",
          key: "ai-block-copied",
        });
      const fallback = () => {
        try {
          const ta = document.createElement("textarea");
          ta.value = payload;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
          done();
        } catch {
          /* ignore */
        }
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(payload).then(done).catch(fallback);
      } else {
        fallback();
      }
    },
    [text, generating],
  );

  /* 折叠 / 展开：只改 attr，高度由 .ai-block-body 的 CSS 过渡完成。
     过渡期间把编辑区滚动位置钉住 —— 方框就从用户点击的当前位置展开，
     浏览器不会顺手把画面滚一下（滚动锚定 / 光标重定位都在这期间被抵消）。 */
  const toggle = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (pos === undefined || pos === null) return;
      const scroller = (e.currentTarget as HTMLElement | null)?.closest(
        ".editor-scroll",
      ) as HTMLElement | null;
      // 340ms 展开动画 + 余量
      pinScroll(scroller, 420);
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          collapsed: !collapsed,
        }),
      );
    },
    [collapsed, editor, getPos, node.attrs],
  );

  /** 删除整个润色框（结果容器），可一键撤销 */
  const remove = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return;
      const ed = editor;
      ed.view.dispatch(ed.state.tr.delete(pos, pos + node.nodeSize));
      showToast({
        text: "已删除润色框",
        tone: "success",
        actionLabel: "撤销",
        onAction: () => ed.commands.undo(),
        key: "ai-block-remove",
      });
    },
    [editor, getPos, node.nodeSize],
  );

  const stopDbl = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <NodeViewWrapper
      className={
        "ai-block" +
        (attrs.generating ? " generating" : "") +
        (collapsed ? " collapsed" : "")
      }
      contentEditable={false}
      onDoubleClick={copyText}
    >
      {/* 悬停操作条：复制 / 折叠 / 删除 */}
      <div className="ai-block-tools" contentEditable={false} onDoubleClick={stopDbl}>
        <button
          className="ai-block-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={copyText}
          title={generating ? "润色中，暂不可复制" : "复制全文（也可双击方框）"}
          disabled={generating}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="9" y="9" width="11" height="11" rx="2.5" />
            <path d="M15 5.6A2.6 2.6 0 0 0 12.4 4H6.5A2.5 2.5 0 0 0 4 6.5v5.9A2.6 2.6 0 0 0 5.6 15" />
          </svg>
        </button>
        <button
          className="ai-block-btn chev"
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
          title={collapsed ? "展开" : "折叠"}
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        <button
          className="ai-block-btn danger"
          onMouseDown={(e) => e.preventDefault()}
          onClick={remove}
          title="删除润色框（可撤销）"
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 7h16M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M10.5 11v5.5M13.5 11v5.5" />
          </svg>
        </button>
      </div>
      <span className="ai-block-title">{title}</span>
      <div className="ai-block-body" aria-hidden={collapsed}>
        <div className="ai-block-body-inner">
          {bodyLines.map((line, i) => (
            <span
              className="ai-block-line"
              key={i}
              style={{ "--i": i } as React.CSSProperties}
            >
              {line || "\u00A0"}
            </span>
          ))}
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const AiBlockNode = Node.create({
  name: "aiBlock",
  group: "block",
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      text: {
        default: "",
        parseHTML: (el: HTMLElement) => el.getAttribute("data-ai-text") ?? "",
        renderHTML: (attrs: Record<string, unknown>) => ({
          "data-ai-text": String(attrs.text ?? ""),
        }),
      },
      generating: {
        default: false,
        parseHTML: () => false,
        renderHTML: () => ({}),
      },
      /**
       * 4.9.2：本次润色任务的临时标记（只用于“切笔记时清掉未完成占位框”）。
       * 会写进本次 save_data 的 HTML，但读回时丢弃（parseHTML 恒 null），
       * 所以不会永久污染笔记；正常润色完成时也会在最后一帧清成 null。
       */
      jobId: {
        default: null as string | null,
        parseHTML: () => null,
        renderHTML: (attrs: Record<string, unknown>) =>
          attrs.jobId ? { "data-ai-job": String(attrs.jobId) } : {},
      },
      collapsed: {
        default: false,
        parseHTML: (el: HTMLElement) =>
          el.getAttribute("data-ai-collapsed") === "1",
        renderHTML: (attrs: Record<string, unknown>) =>
          attrs.collapsed ? { "data-ai-collapsed": "1" } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-ai-block]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-ai-block": "1" }),
      String(HTMLAttributes["data-ai-text"] ?? ""),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(AiBlockView);
  },
});

/* ============================================================
 * 待办框 Node（4.8.6）：<span data-todo-box="1|0" class="mp-todo-box">
 *   - 行内原子节点（不是列表）：点工具栏「待办框」在当前光标处插入一个空方框
 *   - 点击正文里的方框 → 勾选，填充**软件主题色**（CSS 变量 --c-brand，
 *     换主题色、护眼模式都自动跟随）；再点一下取消勾选
 *   - 持久化：data-todo-box="1|0"，保存后重开笔记、复制粘贴都能带回勾选状态；
 *     旧版本不认识这个 span 时会被当成普通行内元素忽略，不会报错
 * ============================================================ */
export const TodoBoxNode = Node.create({
  name: "todoBox",
  group: "inline",
  inline: true,
  atom: true,
  // 点击由 NodeView 自己接管（勾选 / 取消勾选），不做整块选中的效果
  selectable: false,

  addAttributes() {
    return {
      checked: {
        default: false,
        // 回读：新格式 data-todo-box="1"；同时兼容 data-checked="1"
        parseHTML: (el: HTMLElement) =>
          el.getAttribute("data-todo-box") === "1" ||
          el.getAttribute("data-checked") === "1",
        renderHTML: (attrs: Record<string, unknown>) => ({
          "data-todo-box": attrs.checked ? "1" : "0",
        }),
      },
    };
  },

  parseHTML() {
    return [
      { tag: "span[data-todo-box]" },
      // 兼容别的写法（例如外部 HTML 只有 data-checked）
      { tag: "span[data-checked]" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    // 勾选状态由 data-todo-box 承载；填充色交给 CSS（.mp-todo-box），
    // 这样主题色一变，正文里所有待办框立刻跟着变，不需要重写文档。
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "mp-todo-box",
        contenteditable: "false",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(TodoBoxView);
  },
});

/** 待办框 NodeView：点击切换勾选状态（颜色由 CSS 主题变量决定） */
function TodoBoxView({ node, editor, getPos }: NodeViewProps) {
  const checked = Boolean((node.attrs as { checked?: boolean }).checked);

  // 点击方框 = 勾选 / 取消勾选。
  // mousedown 必须 preventDefault + stopPropagation：否则 ProseMirror 会把这次
  // 点击当成「移动光标 / 整块选中」，用户正在输入的位置会被悄悄改掉。
  // 切换放在 click 里做，纯 JS 触发（el.click()）也能生效。
  const toggle = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return;
      // 方框可能已被撤销/删除，pos 失效时不能再写属性，避免改错节点
      const cur = editor.state.doc.nodeAt(pos);
      if (!cur || cur.type.name !== "todoBox") return;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          checked: !checked,
        }),
      );
    },
    [checked, editor, getPos, node.attrs],
  );

  return (
    <NodeViewWrapper
      as="span"
      className="mp-todo-box"
      data-todo-box={checked ? "1" : "0"}
      data-checked={checked ? "1" : "0"}
      contentEditable={false}
      title={checked ? "待办框（点击取消勾选）" : "待办框（点击用主题色勾选）"}
      onMouseDown={(e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={toggle}
    />
  );
}

/* ============================================================
 * 编辑器图片 Node（4.9.0）：<img data-mp-image="<id>" data-mp-mode="normal|preview">
 *   - 正文只存 image id，不存 base64：图片二进制落在 <笔记目录>/images/，
 *     NodeView 挂载时按 id 读回 data URL 显示，notes.json 体积不随图片膨胀
 *   - 默认展示尺寸固定（320×200，见 styles/mp-image.css），
 *     所以大图、小图插入后占用的编辑区大小一致
 *   - 两种展示方式：
 *       normal  = 正常显示（默认）
 *       preview = 缩成一行紧凑预览条，避免图片一直占着大块编辑区；
 *     模式写在 data-mp-mode 里，随笔记保存，重开笔记保持
 * ============================================================ */
export type MpImageMode = "normal" | "preview";

export const MpImageNode = Node.create({
  name: "mpImage",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      imageId: {
        default: "" as string,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-mp-image") ?? "",
        renderHTML: (attrs: Record<string, unknown>) => ({
          "data-mp-image": String(attrs.imageId ?? ""),
        }),
      },
      mode: {
        default: "normal" as MpImageMode,
        // 只认 preview，其它（含旧数据缺失）一律按 normal，保证默认正常显示
        parseHTML: (el: HTMLElement): MpImageMode =>
          el.getAttribute("data-mp-mode") === "preview" ? "preview" : "normal",
        renderHTML: (attrs: Record<string, unknown>) => ({
          "data-mp-mode": attrs.mode === "preview" ? "preview" : "normal",
        }),
      },
      /**
       * 仅用于「插入后定位刚插入的节点」的临时标记：
       * 块级节点插在段落里时，PM 会拆/丢空段落，插入点可能跑到光标之前，
       * 靠位置硬算会算错（连插两张时第二张排到第一张上面）。
       * 不写进 HTML（renderHTML 返回空 + parseHTML 恒 null），清标后不影响数据。
       */
      tmpTag: {
        default: null as string | null,
        parseHTML: () => null,
        renderHTML: () => ({}),
      },
    };
  },

  parseHTML() {
    return [
      { tag: "img[data-mp-image]" },
      // 兼容以后可能出现的 figure 包裹写法
      { tag: "figure[data-mp-image]" },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    // 只写 id + 展示模式，不写 src（真实地址由 NodeView 按需读取）：
    // 若把 data URL 写进正文，复制/保存时会把整张图 base64 塞进 notes.json。
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        alt: "图片",
        contenteditable: "false",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(MpImageView);
  },
});

/** 图片 NodeView：先加载 data URL，再按 mode 渲染正常图 / 紧凑预览条 */
function MpImageView({ node, editor, getPos, selected }: NodeViewProps) {
  const attrs = node.attrs as { imageId?: string; mode?: MpImageMode };
  const imageId = String(attrs.imageId ?? "");
  const preview = attrs.mode === "preview";

  const [url, setUrl] = useState<string | null>(() =>
    imageId ? peekImageDataUrl(imageId) : null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!imageId) {
      setFailed(true);
      return;
    }
    let alive = true;
    const cached = peekImageDataUrl(imageId);
    if (cached) {
      setUrl(cached);
      setFailed(false);
      return;
    }
    setFailed(false);
    loadImageDataUrl(imageId)
      .then((dataUrl) => {
        if (alive) setUrl(dataUrl);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [imageId]);

  /** 只改当前图片节点的 mode 属性（随笔记落盘，重开笔记后保持） */
  const setMode = useCallback(
    (mode: MpImageMode) => {
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return;
      const cur = editor.state.doc.nodeAt(pos);
      // 节点可能已被删除/撤销，pos 失效时不能乱写属性，否则会改错节点
      if (!cur || cur.type.name !== "mpImage") return;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, mode }),
      );
    },
    [editor, getPos],
  );

  /** 切换正常 / 预览：图片高度从 200px 变一行（或反之）会让整页位移，
   *  切换期间把编辑区滚动位置钉住，看起来就是“原地收起 / 原地展开”。 */
  const toggleMode = useCallback(
    (e: React.MouseEvent, mode: MpImageMode) => {
      e.preventDefault();
      e.stopPropagation();
      const scroller = (e.currentTarget as HTMLElement | null)?.closest(
        ".editor-scroll",
      ) as HTMLElement | null;
      pinScroll(scroller, 320);
      setMode(mode);
    },
    [setMode],
  );

  /** 删除图片节点（可一键撤销；图片文件由后端在保存时统一清理孤儿） */
  const remove = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = typeof getPos === "function" ? getPos() : undefined;
      if (typeof pos !== "number") return;
      const ed = editor;
      ed.view.dispatch(ed.state.tr.delete(pos, pos + node.nodeSize));
      showToast({
        text: "已删除图片",
        tone: "success",
        actionLabel: "撤销",
        onAction: () => ed.commands.undo(),
        key: "mp-image-remove",
      });
    },
    [editor, getPos, node.nodeSize],
  );

  /* 4.9.4：复制 / 导出图片 —— 插入后的图片可以重新拿出来用 */
  const [copying, setCopying] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportStart, setExportStart] = useState<string | undefined>(undefined);

  const copyImage = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!imageId || copying) return;
      setCopying(true);
      try {
        const dataUrl = url ?? (await loadImageDataUrl(imageId));
        await copyImageDataUrlToClipboard(dataUrl);
        showToast({
          text: "图片已复制，可直接粘贴到其它软件",
          tone: "success",
          key: "mp-image-copy",
        });
      } catch (err) {
        showToast({
          text:
            "复制图片失败：" +
            (err instanceof Error ? err.message : String(err)),
          tone: "error",
          key: "mp-image-copy",
        });
      } finally {
        setCopying(false);
      }
    },
    [imageId, url, copying],
  );

  const openExport = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!imageId) return;
      try {
        setExportStart(await getImageExportDir());
      } catch {
        setExportStart(undefined);
      }
      setExportOpen(true);
    },
    [imageId],
  );

  const exportTo = useCallback(
    async (dir: string) => {
      setExportOpen(false);
      if (!imageId) return;
      try {
        const saved = await exportImage(imageId, dir);
        showToast({
          text: `图片已导出：${saved}`,
          tone: "success",
          key: "mp-image-export",
        });
      } catch (err) {
        showToast({
          text:
            "导出图片失败：" +
            (err instanceof Error ? err.message : String(err)),
          tone: "error",
          key: "mp-image-export",
        });
      }
    },
    [imageId],
  );

  // 图片区域内的 mousedown 不能把光标带走（点击按钮/预览条时不移动光标）
  const stopMouse = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <NodeViewWrapper
      className={
        "mp-image-node" +
        (preview ? " is-preview" : "") +
        (selected ? " is-selected" : "")
      }
      data-mode={preview ? "preview" : "normal"}
      contentEditable={false}
    >
      {preview ? (
        <div
          className="mp-image-chip"
          title="点击展开图片"
          onMouseDown={stopMouse}
          onClick={(e) => toggleMode(e, "normal")}
        >
          {url ? (
            <img
              className="mp-image-chip-thumb"
              src={url}
              alt=""
              draggable={false}
            />
          ) : (
            <span className="mp-image-chip-thumb" />
          )}
          <span className="mp-image-chip-text">图片</span>
          <span className="mp-image-chip-hint">
            {failed ? "图片读取失败" : "已收起，点击展开"}
          </span>
          <button
            className="mp-image-chip-btn"
            type="button"
            title="复制图片（可粘贴到其它软件）"
            aria-label="复制图片"
            onMouseDown={stopMouse}
            onClick={copyImage}
          >
            <svg
              viewBox="0 0 24 24"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M5 15V5a2 2 0 0 1 2-2h10" />
            </svg>
          </button>
          <button
            className="mp-image-chip-btn"
            type="button"
            title="导出图片（保存原图到文件夹）"
            aria-label="导出图片"
            onMouseDown={stopMouse}
            onClick={openExport}
          >
            <svg
              viewBox="0 0 24 24"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 4v11" />
              <path d="M8 11l4 4 4-4" />
              <path d="M5 20h14" />
            </svg>
          </button>
          <button
            className="mp-image-chip-btn"
            type="button"
            title="展开图片"
            aria-label="展开图片"
            onMouseDown={stopMouse}
            onClick={(e) => toggleMode(e, "normal")}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
        </div>
      ) : (
        <>
          <div className="mp-image-frame">
            {url ? (
              <img src={url} alt="图片" draggable={false} />
            ) : (
              <div className={failed ? "mp-image-error" : "mp-image-loading"}>
                {failed ? "图片读取失败" : "图片加载中…"}
              </div>
            )}
          </div>
          <div className="mp-image-tools">
            <button
              className="mp-image-btn"
              type="button"
              title="复制图片（可粘贴到微信 / Word 等其它软件）"
              aria-label="复制图片"
              onMouseDown={stopMouse}
              onClick={copyImage}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15V5a2 2 0 0 1 2-2h10" />
              </svg>
            </button>
            <button
              className="mp-image-btn"
              type="button"
              title="导出图片（保存原图到文件夹）"
              aria-label="导出图片"
              onMouseDown={stopMouse}
              onClick={openExport}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 4v11" />
                <path d="M8 11l4 4 4-4" />
                <path d="M5 20h14" />
              </svg>
            </button>
            <button
              className="mp-image-btn"
              type="button"
              title="缩成预览（节省编辑空间）"
              aria-label="缩成预览"
              onMouseDown={stopMouse}
              onClick={(e) => toggleMode(e, "preview")}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 15l6-6 6 6" />
              </svg>
            </button>
            <button
              className="mp-image-btn danger"
              type="button"
              title="删除图片（可撤销）"
              aria-label="删除图片"
              onMouseDown={stopMouse}
              onClick={remove}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 7h16M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M10.5 11v5.5M13.5 11v5.5" />
              </svg>
            </button>
          </div>
        </>
      )}
      {exportOpen &&
        createPortal(
          <FolderPicker
            title="导出图片"
            startPath={exportStart}
            confirmText="导出到这里"
            hint="将按原格式保存原图（不改画质），保存后可用于其它软件或备份"
            onConfirm={exportTo}
            onCancel={() => setExportOpen(false)}
          />,
          document.body,
        )}
    </NodeViewWrapper>
  );
}
