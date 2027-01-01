/**
 * 纯浏览器预览用的 Tauri 最小桩（只给开发期看版式，不打包进软件）。
 *
 * 必须在 App / store 之前 import：@tauri-apps/api 的 window / webview 模块
 * 在**模块初始化**阶段就会读 __TAURI_INTERNALS__.metadata，
 * 如果等 main.tsx 的函数体执行再挂桩就来不及了（会白屏）。
 *
 * invoke 的实际业务处理由 main.tsx 往 previewHandlers 里注册。
 */
type PreviewHandler = (args?: Record<string, unknown>) => unknown;

export const previewHandlers: Record<string, PreviewHandler> = {};

const internals = {
  metadata: {
    currentWindow: { label: "main" },
    currentWebview: { windowLabel: "main", label: "main" },
  },
  invoke: async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    const fn = previewHandlers[cmd];
    if (!fn) return undefined;
    return fn(args);
  },
  transformCallback: (cb: unknown) => cb,
  convertFileSrc: (p: string) => p,
};

// @ts-expect-error 浏览器预览用的最小桩
window.__TAURI_INTERNALS__ = internals;
