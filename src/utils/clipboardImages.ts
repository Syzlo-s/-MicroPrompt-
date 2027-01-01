/* ============================================================
 * 编辑器图片：剪贴板（复制出去）与序列化增强
 * ------------------------------------------------------------
 * 正文里 mpImage 节点只存 image id（不存 base64），ProseMirror 默认
 * 序列化出来的 <img data-mp-image="id"> 没有 src —— 复制到 Word /
 * 浏览器 / 微信等其它软件时图片就是空的。
 *
 * 这里做两件事：
 *   1) imageClipboardSerializer：复制时给 <img> 补上当前已缓存的
 *      data URL（只在剪贴板 HTML 里补，notes.json 仍然只存 id）；
 *   2) copyImageDataUrlToClipboard：把图片转成 image/png 写入系统
 *      剪贴板，单独复制图片时，Word / 微信 / QQ 都能直接粘贴出图。
 * ============================================================ */
import type { Editor } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";
import { DOMSerializer } from "@tiptap/pm/model";
import type {
  DOMOutputSpec,
  Node as PMNode,
  Schema,
} from "@tiptap/pm/model";
import { peekImageDataUrl } from "./noteImages";

/** 纯文本里图片的占位符（复制成纯文本 / 列表摘要时不再整张丢失） */
export const IMAGE_PLACEHOLDER = "[图片]";

/** 复制 / 拖动时使用的 HTML 序列化器：mpImage 输出带 data URL 的 <img> */
export function imageClipboardSerializer(schema: Schema): DOMSerializer {
  const base = DOMSerializer.fromSchema(schema);
  const nodes: { [node: string]: (node: PMNode) => DOMOutputSpec } = {
    ...base.nodes,
  };
  nodes.mpImage = (node: PMNode): DOMOutputSpec => {
    const attrs = node.attrs as { imageId?: string; mode?: string };
    const id = String(attrs.imageId ?? "");
    const url = id ? peekImageDataUrl(id) : null;
    const spec: Record<string, string> = {
      "data-mp-image": id,
      "data-mp-mode": attrs.mode === "preview" ? "preview" : "normal",
      alt: "图片",
      draggable: "false",
    };
    // 有缓存就写真实图片地址，目标软件才能显示 / 粘贴出图
    if (url) spec.src = url;
    return ["img", spec] as DOMOutputSpec;
  };
  return new DOMSerializer(nodes, base.marks);
}

/** 当前选区是否包含图片节点 */
export function selectionHasImage(editor: Editor): boolean {
  const { from, to } = editor.state.selection;
  if (from === to) return false;
  let found = false;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.type.name === "mpImage") {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/** 选区恰好是「一张图片」节点（点选图片 / 键盘选中图片）时返回该节点 */
export function singleSelectedImage(editor: Editor): PMNode | null {
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection && sel.node.type.name === "mpImage") {
    return sel.node;
  }
  return null;
}

/** 把当前选区序列化成带图片 src 的 HTML（复制到外部软件用） */
export function selectionHtmlWithImages(
  editor: Editor,
  from: number,
  to: number,
): string {
  const serializer = imageClipboardSerializer(editor.state.schema);
  const fragment = serializer.serializeFragment(
    editor.state.doc.slice(from, to).content,
  );
  const container = document.createElement("div");
  container.appendChild(fragment);
  return container.innerHTML;
}

/** data URL → PNG Blob（剪贴板写图片只认 image/png；原本就是 PNG 原样返回） */
export async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  const resp = await fetch(dataUrl);
  const blob = await resp.blob();
  if (blob.type === "image/png") return blob;

  const img = new Image();
  img.decoding = "async";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = dataUrl;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (w <= 0 || h <= 0) throw new Error("图片尺寸无效");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建画布");
  ctx.drawImage(img, 0, 0, w, h);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("图片转码失败"))),
      "image/png",
    );
  });
}

/**
 * 把图片写入系统剪贴板（image/png）。
 * extras 可选附带 text/html / text/plain：部分目标（例如本软件自己）读 HTML
 * 更合适，一次写入多种格式时优先保留全部；环境不支持组合格式就退回纯图片。
 */
export async function copyImageDataUrlToClipboard(
  dataUrl: string,
  extras?: { html?: string; plain?: string },
): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    throw new Error("当前系统不支持写入图片剪贴板");
  }
  const png = await dataUrlToPngBlob(dataUrl);
  if (extras?.html || extras?.plain) {
    try {
      const items: Record<string, Blob> = { "image/png": png };
      if (extras.html) {
        items["text/html"] = new Blob([extras.html], { type: "text/html" });
      }
      if (extras.plain) {
        items["text/plain"] = new Blob([extras.plain], { type: "text/plain" });
      }
      await navigator.clipboard.write([new ClipboardItem(items)]);
      return;
    } catch {
      /* 组合格式不被支持：退回到只写图片 */
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
