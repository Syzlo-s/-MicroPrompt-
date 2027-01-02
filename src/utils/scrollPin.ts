/**
 * 编辑区滚动位置「钉住」工具
 *
 * 背景（AI 润色框）：
 *   润色框在【插入 / 逐段生成 / 折叠展开】时高度会变化，这是一个纯 CSS
 *   高度过渡（.ai-block-body 的 grid-template-rows 0fr↔1fr，340ms）。
 *   高度一变，浏览器会自作主张做两件事：
 *     1) 滚动锚定（scroll anchoring）补偿，自己改 scrollTop；
 *     2) 重排后把光标 / 选区重新滚进可视区。
 *   结果就是「方框一展开，整个画面自己动了」——用户没滚，界面却滚了。
 *
 * 做法：
 *   在给定时间内，每一帧把滚动位置还原成调用时的值。
 *   方框于是从当前位置就地展开：画面上方不动、不跳、不滚。
 *
 * 不抢用户的操作：
 *   用户滚轮 / 触摸 / 按键时立即放手（钉住只用于抵消「自动」滚动）。
 *
 * @param scroller 滚动容器（.editor-scroll）
 * @param ms       钉住时长，默认 420ms（覆盖 340ms 展开动画 + 余量）
 * @returns        release(tailMs?)：提前结束；传 tailMs 则再多钉一会儿，
 *                 用于吸收最后一次光标重定位引发的自动滚动
 */
export function pinScroll(
  scroller: HTMLElement | null,
  ms = 420,
): (tailMs?: number) => void {
  if (!scroller) return () => {};

  const keep = scroller.scrollTop;
  let deadline = performance.now() + ms;
  let raf = 0;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    scroller.removeEventListener("wheel", stop);
    scroller.removeEventListener("touchstart", stop);
    window.removeEventListener("keydown", stop);
  };

  const correct = () => {
    if (Math.abs(scroller.scrollTop - keep) > 0.5) scroller.scrollTop = keep;
  };

  const tick = () => {
    if (stopped) return;
    correct();
    if (performance.now() < deadline) raf = requestAnimationFrame(tick);
    else stop();
  };

  scroller.addEventListener("wheel", stop, { passive: true });
  scroller.addEventListener("touchstart", stop, { passive: true });
  window.addEventListener("keydown", stop);
  raf = requestAnimationFrame(tick);

  return (tailMs = 0) => {
    if (tailMs > 0) {
      // 延长一点，等浏览器这一轮自动滚动落地后再放手
      deadline = performance.now() + tailMs;
      return;
    }
    stop();
  };
}

/**
 * 侧栏开合期间「锚定当前可见的第一块正文」。
 *
 * 为什么不只钉 scrollTop：
 *   侧栏展开时编辑区宽度变窄，长段落会重新换行 —— 同样一屏文字，
 *   段落总高度变了，只保持 scrollTop 会让画面上方的段落整体漂移。
 *   这里记住顶部可见块（段落 / 图片 / 分隔线…）在视口里的位置，
 *   每帧用 scrollTop 把它拉回原位，直到宽度过渡结束。
 *
 * 与 pinScroll 相同：用户一滚轮 / 触屏 / 按键 / 点击就立刻放手，
 * 绝不拦用户自己的滚动。
 */
export function pinScrollAnchor(
  scroller: HTMLElement | null,
  ms = 560,
): () => void {
  if (!scroller) return () => {};
  const content = scroller.querySelector<HTMLElement>(".ProseMirror");
  if (!content) return pinScroll(scroller, ms) as unknown as () => void;

  const scrollerTop = scroller.getBoundingClientRect().top;
  let anchor: HTMLElement | null = null;
  let partial: HTMLElement | null = null;
  for (const el of Array.from(content.children)) {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.bottom <= scrollerTop + 1) continue; // 完全在视口上方
    // 优先锚定「第一块完整可见的正文」：顶部被裁掉一半的段落会随换行
    // 改变高度，拿它当锚点反而会把下面所有段落推走。
    if (r.top >= scrollerTop - 1) {
      anchor = el as HTMLElement;
      break;
    }
    if (!partial) partial = el as HTMLElement; // 顶部只露出一部分的段落
  }
  if (!anchor) anchor = partial;
  if (!anchor) return pinScroll(scroller, ms) as unknown as () => void;

  const anchorEl = anchor;
  const keepTop = anchorEl.getBoundingClientRect().top;
  let deadline = performance.now() + ms;
  let raf = 0;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    scroller.removeEventListener("wheel", stop);
    scroller.removeEventListener("touchstart", stop);
    scroller.removeEventListener("pointerdown", stop);
    window.removeEventListener("keydown", stop);
  };

  const correct = () => {
    if (!anchorEl.isConnected) {
      stop();
      return;
    }
    const delta = anchorEl.getBoundingClientRect().top - keepTop;
    if (Math.abs(delta) > 0.5) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = Math.max(
        0,
        Math.min(max, scroller.scrollTop + delta),
      );
    }
  };

  const tick = () => {
    if (stopped) return;
    correct();
    if (performance.now() < deadline) raf = requestAnimationFrame(tick);
    else stop();
  };

  scroller.addEventListener("wheel", stop, { passive: true });
  scroller.addEventListener("touchstart", stop, { passive: true });
  scroller.addEventListener("pointerdown", stop);
  window.addEventListener("keydown", stop);
  raf = requestAnimationFrame(tick);

  return stop;
}
