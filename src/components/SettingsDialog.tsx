import React from "react";
import {
  useStore,
  THEMES,
  EDITOR_ZOOM_DEFAULT,
} from "../store";
import {
  EDITOR_FONTS,
  LETTER_SPACING_MAX,
  LETTER_SPACING_MIN,
  LETTER_SPACING_STEP,
  LINE_HEIGHT_MAX,
  LINE_HEIGHT_MIN,
  LINE_HEIGHT_STEP,
} from "../utils/editorTypography";
import { uploadAvatar, updateProfile } from "../services/auth";
import { formatMemberUntil, memberDaysLeft, AI_PLANS, FREE_DAILY_QUOTA } from "../services/ai";
import { useUpdateStore, formatBytes, UPDATE_BASE } from "../services/updater";
import { fileToAvatarDataUrl, MAX_AVATAR_BYTES } from "../utils";
import defaultAvatar from "../assets/icons/default-avatar.svg";
import ChangePasswordDialog from "./ChangePasswordDialog";
import StorageControls from "./StoragePanel";

/** 设置面板的设计尺寸（缩放基准）：版式与「轻记事 MicroMemo」的设置页一致 */
const PANEL_W = 760;
const PANEL_H = 600;
/** 仅账号模式（点左上角头像进来）的窄面板宽度 */
const PANEL_W_NARROW = 430;
/** 客服反馈邮箱 */
const SUPPORT_EMAIL = "Songyizhen5565@outlook.com";
/** 头像大小上限（MB）：只做界面文案用，数值来源同 utils.MAX_AVATAR_BYTES */
const AVATAR_MAX_MB = Math.round(MAX_AVATAR_BYTES / (1024 * 1024));

/* ============================================================
 * 基础控件（4.9.1：全部换成 .sv2- 前缀，样式见 styles/settings-v2.css）
 * ============================================================ */

/** 说明提示：文字右侧的小感叹号，鼠标悬停后显示作用说明 */
function InfoTip({ text }: { text: string }) {
  return (
    <span className="info-tip" data-tip={text}>
      <svg
        viewBox="0 0 24 24"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <circle cx="12" cy="12" r="9" />
        <line x1="12" y1="11" x2="12" y2="16" />
        <circle cx="12" cy="7.6" r="0.7" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

/** 开关：与轻记事同款（38×22，滑块带回弹） */
function Switch({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={"sv2-switch" + (on ? " is-on" : "")}
      role="switch"
      aria-checked={on}
      onClick={onClick}
    >
      <span />
    </button>
  );
}

/** 分段控件：小 / 中 / 大、8 / 10 / 12 pt 这类三选一 */
function Seg<T extends string | number>({
  items,
  value,
  onChange,
}: {
  items: { value: T; label: React.ReactNode }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="sv2-seg">
      {items.map((it) => (
        <button
          key={String(it.value)}
          type="button"
          className={value === it.value ? "is-on" : ""}
          onClick={() => onChange(it.value)}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

/** 分组卡片：标题栏（图标 + 标题 + 右侧补充说明）+ 内容 */
function Card({
  icon,
  title,
  extra,
  children,
}: {
  icon?: React.ReactNode;
  title: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="sv2-card">
      <div className="sv2-card-head">
        {icon && <span className="sv2-card-ico">{icon}</span>}
        <span className="sv2-card-title">{title}</span>
        {extra && <span className="sv2-card-extra">{extra}</span>}
      </div>
      <div className="sv2-card-body">{children}</div>
    </section>
  );
}

/** 一行设置：左标题 + 说明，右控件 */
function Row({
  label,
  desc,
  children,
  stack = false,
}: {
  label: React.ReactNode;
  desc?: React.ReactNode;
  children?: React.ReactNode;
  /** 控件换行放到说明下面（头像、预览这类宽控件用） */
  stack?: boolean;
}) {
  return (
    <div className={"sv2-row" + (stack ? " sv2-row-col" : "")}>
      <div className="sv2-row-main">
        <div className="sv2-label">{label}</div>
        {desc && <div className="sv2-desc">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

/**
 * 带小窗预览的一行：标题 + 说明 + 右侧开关，下面挂一个迷你 UI 预览。
 * 护眼模式 / 字数统计 / 笔记时间三行共用，省掉三份同样的结构。
 */
function PreviewRow({
  label,
  desc,
  on,
  onToggle,
  preview,
}: {
  label: string;
  desc: string;
  on: boolean;
  onToggle: () => void;
  preview: React.ReactNode;
}) {
  return (
    <div className="sv2-row sv2-row-col">
      <div className="sv2-line">
        <div className="sv2-row-main">
          <div className="sv2-label">{label}</div>
          <div className="sv2-desc">{desc}</div>
        </div>
        <Switch on={on} onClick={onToggle} />
      </div>
      <div className="sv2-preview">{preview}</div>
    </div>
  );
}

/** 迷你 UI 预览窗口：随开关 / 主题实时变化（沿用 4.1.8 的 mini-* 样式） */
function MiniUI({
  kind,
  on = true,
}: {
  kind: "eyecare" | "count" | "time" | "theme";
  on?: boolean;
}) {
  if (kind === "time") {
    return (
      <div className={"mini-bubble" + (on ? " on" : "")}>
        <span className="mini-bubble-title">我的提示词</span>
        {on && <span className="mini-bubble-date">2026-09-29 12:00</span>}
      </div>
    );
  }
  const cls =
    "mini-ui mini-editor" +
    (kind === "eyecare" ? " mini-eyecare" : "") +
    (kind === "theme" ? " mini-theme" : "") +
    (on ? " on" : "");
  return (
    <div className={cls}>
      <div className="mini-topbar">
        <span className="mini-dot" />
        <span className="mini-dot" />
        <span className="mini-dot" />
      </div>
      <div className="mini-body">
        <div className="mini-line" style={{ width: "70%" }} />
        <div className="mini-line" style={{ width: "92%" }} />
        <div className="mini-line" style={{ width: "60%" }} />
      </div>
      {kind === "count" && <div className="mini-count">123 字</div>}
      {kind === "theme" && (
        <div className="mini-actions">
          <span className="mini-btn" />
          <span className="mini-chip" />
        </div>
      )}
    </div>
  );
}

/* ============================================================
 * 左侧分类（顺序与旧版一级菜单一致）
 * ============================================================ */

type ViewKey = "user" | "display" | "ai" | "page" | "storage" | "about";

const ICONS: Record<ViewKey, React.ReactNode> = {
  user: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
    </svg>
  ),
  display: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  ),
  ai: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l1.9 5.4L19 10.5l-5.1 2.1L12 18l-1.9-5.4L5 10.5l5.1-2.1L12 3z" />
    </svg>
  ),
  page: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8.6" cy="9" r="1.2" fill="currentColor" stroke="none" />
      <path d="M3 15l5-4 3.5 2.8L16 9.5l5 5" />
    </svg>
  ),
  storage: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round">
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.2h7A1.5 1.5 0 0 1 19 9.7v7.8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  ),
  about: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="11" x2="12" y2="16" />
      <circle cx="12" cy="7.6" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  ),
};

const MENU: { key: ViewKey; name: string }[] = [
  { key: "user", name: "用户" },
  { key: "display", name: "显示" },
  { key: "ai", name: "AI 助手" },
  { key: "page", name: "页面设置" },
  { key: "storage", name: "存储" },
  { key: "about", name: "关于" },
];

/* ============================================================
 * 设置弹窗
 * ------------------------------------------------------------
 * 4.9.1 重构：版式换成「左侧分类导航 + 右侧卡片内容」（参考轻记事），
 * 设置项与旧版一一对应，一个不少：
 *   用户：头像（含云端同步）/ 恢复默认 / 用户名 / 修改密码 / 退出登录 / 客服邮箱
 *   显示：护眼模式 / 字数统计 / 笔记时间（各带小窗预览）
 *   AI 助手：会员额度卡 / 自动润色 / 润色框字号 / 代码块自动识别
 *   页面设置：7 色主题 / 页面大小 / 效果预览
 *   存储：保存位置、搬移、打开文件夹、文件管理台入口
 *   关于：版本、在线更新、反馈邮箱
 * 另：点左上角头像进来时只显示「用户」（面板收窄，无左侧导航）。
 * ============================================================ */
export default function SettingsDialog({
  onClose,
  accountOnly = false,
}: {
  onClose: () => void;
  accountOnly?: boolean;
}) {
  const uiScale = useStore((s) => s.uiScale);
  const setUiScale = useStore((s) => s.setUiScale);
  const avatar = useStore((s) => s.avatar);
  const setAvatar = useStore((s) => s.setAvatar);
  const eyeCare = useStore((s) => s.eyeCareMode);
  const setEyeCare = useStore((s) => s.setEyeCareMode);
  const themeColor = useStore((s) => s.themeColor);
  const setThemeColor = useStore((s) => s.setThemeColor);
  const showWordCount = useStore((s) => s.showWordCount);
  const setShowWordCount = useStore((s) => s.setShowWordCount);
  // 编辑区字体 / 字间距 / 行间距 / 缩放（只作用于正文，不是软件 UI）
  const editorFont = useStore((s) => s.editorFont);
  const setEditorFont = useStore((s) => s.setEditorFont);
  const editorLetterSpacing = useStore((s) => s.editorLetterSpacing);
  const setEditorLetterSpacing = useStore((s) => s.setEditorLetterSpacing);
  const editorLineHeight = useStore((s) => s.editorLineHeight);
  const setEditorLineHeight = useStore((s) => s.setEditorLineHeight);
  const editorZoom = useStore((s) => s.editorZoom);
  const setEditorZoom = useStore((s) => s.setEditorZoom);
  const autoDetect = useStore((s) => s.autoDetectCodeBlock);
  const setAutoDetect = useStore((s) => s.setAutoDetectCodeBlock);
  const autoPolish = useStore((s) => s.autoPolish);
  const setAutoPolish = useStore((s) => s.setAutoPolish);
  const aiFontSize = useStore((s) => s.aiFontSize);
  const setAiFontSize = useStore((s) => s.setAiFontSize);
  const aiQuota = useStore((s) => s.aiQuota);
  const aiQuotaError = useStore((s) => s.aiQuotaError);
  const aiQuotaErrorCode = useStore((s) => s.aiQuotaErrorCode);
  const aiQuotaLoading = useStore((s) => s.aiQuotaLoading);
  const refreshAiQuota = useStore((s) => s.refreshAiQuota);
  const openMember = useStore((s) => s.openMember);
  const showNoteTime = useStore((s) => s.showNoteTime);
  const setShowNoteTime = useStore((s) => s.setShowNoteTime);
  const authToken = useStore((s) => s.authToken);
  const authUser = useStore((s) => s.authUser);
  const setAuth = useStore((s) => s.setAuth);
  const clearAuth = useStore((s) => s.clearAuth);
  const openNotesManager = useStore((s) => s.openNotesManager);

  // 在线升级（4.7.0）：与右下角提示卡共用同一个 store
  const updPhase = useUpdateStore((s) => s.phase);
  const updManifest = useUpdateStore((s) => s.manifest);
  const updProgress = useUpdateStore((s) => s.progress);
  const updError = useUpdateStore((s) => s.error);
  const updVersion = useUpdateStore((s) => s.info?.version);
  const updAuto = useUpdateStore((s) => s.autoCheck);
  const updCheck = useUpdateStore((s) => s.check);
  const updDownload = useUpdateStore((s) => s.download);
  const updApply = useUpdateStore((s) => s.apply);
  const updSkip = useUpdateStore((s) => s.skipCurrent);
  const updSetAuto = useUpdateStore((s) => s.setAutoCheck);
  React.useEffect(() => {
    if (!updVersion) void useUpdateStore.getState().loadInfo();
  }, [updVersion]);

  const username = authUser?.username ?? "用户";

  /** 当前分类；点头像进来时固定停在「用户」 */
  const [view, setView] = React.useState<ViewKey>("user");
  const [tabKey, setTabKey] = React.useState(0);

  const switchView = React.useCallback((key: ViewKey) => {
    setView(key);
    setTabKey((n) => n + 1); // 换页时给内容区换 key，触发一次淡入
  }, []);

  // 关闭动画：先播放淡出，再真正卸载
  const [closing, setClosing] = React.useState(false);
  const closingRef = React.useRef(false);
  const requestClose = React.useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    window.setTimeout(onClose, 240);
  }, [onClose]);

  // 随软件窗口大小同步缩放（面板 760×560，窗口小时整体缩小，不裁切）
  const [panelZoom, setPanelZoom] = React.useState(1);
  React.useEffect(() => {
    const appZoom = [1, 1.15, 1.3][uiScale] ?? 1;
    const baseW = accountOnly ? PANEL_W_NARROW : PANEL_W;
    const baseH = accountOnly ? 520 : PANEL_H;
    const compute = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const s = Math.min(
        (w - 48) / (baseW * appZoom),
        (h - 48) / (baseH * appZoom),
      );
      setPanelZoom(Math.max(0.5, Math.min(1, s)));
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [uiScale, accountOnly]);

  // 打开设置时刷新一次 AI 额度 / 会员状态
  React.useEffect(() => {
    void refreshAiQuota();
  }, [refreshAiQuota]);

  /** 修改密码的二级小窗开关（4.1.8） */
  const [pwdOpen, setPwdOpen] = React.useState(false);

  // Esc：改密码小窗开着时交给它自己处理，其余情况关闭设置
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (pwdOpen) return;
      requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [requestClose, pwdOpen]);

  const handleLogout = () => {
    clearAuth();
    requestClose();
  };

  /** AI 接口返回"登录状态已失效"时：清掉本地登录态 → 回到登录页重新登录 */
  const handleRelogin = () => {
    clearAuth();
    requestClose();
  };

  /**
   * 改密成功（4.1.8）：服务端把凭证版本 +1 并补发一张新令牌，
   * 这里必须把它存回本地 —— 否则本机自己也被踢下线了。
   */
  const handlePasswordChanged = (freshToken: string) => {
    setAuth(freshToken, authUser ?? { id: username, username });
    setAccMsg("密码已修改：其它设备上的登录已失效，本机继续保持登录");
  };

  // ---- 用户信息 ----
  const isCloud = !!authToken;
  const [accName, setAccName] = React.useState(username);
  const [accMsg, setAccMsg] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const avatarInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setAccName(username);
  }, [username]);

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAccMsg("");
    if (file.size > MAX_AVATAR_BYTES) {
      setAccMsg(`图片过大，请选择小于 ${AVATAR_MAX_MB}MB 的图片`);
      return;
    }
    try {
      const dataUrl = await fileToAvatarDataUrl(file, 256);
      setAvatar(dataUrl);
    } catch {
      setAccMsg("图片处理失败，请换一张试试");
      return;
    }
    // 云端账号：同步头像到 Casdoor。
    // 注意顺序：上面已经先把头像存进本地 store（并落 localStorage），
    // 所以即使服务端对文件大小另有更严的限制、上传失败，本地头像也不会丢。
    if (isCloud && authToken) {
      const token = authToken;
      try {
        const url = await uploadAvatar(token, file);
        await updateProfile(token, { avatar: url });
        setAccMsg("头像已同步到云端");
      } catch (err) {
        setAccMsg(
          "已保存到本机；云端同步失败：" +
            (err instanceof Error ? err.message : "未知错误") +
            "（本机头像已生效，不影响使用，可换张小一点的图再试）",
        );
      }
    }
  };

  const handleSaveAccount = async () => {
    setAccMsg("");
    const token = authToken;
    if (!token) {
      setAccMsg("未登录，请重新登录");
      return;
    }
    const newName = accName.trim();
    if (!newName) {
      setAccMsg("用户名不能为空");
      return;
    }
    setSaving(true);
    try {
      await updateProfile(token, { displayName: newName });
      setAuth(authToken, {
        ...(authUser ?? {}),
        id: authUser?.id ?? newName,
        username: newName,
      });
      try {
        localStorage.setItem("microprompt.savedUsername", newName);
      } catch {
        /* ignore */
      }
      setAccMsg("已保存并同步到云端");
    } catch (err) {
      setAccMsg("云端同步失败：" + (err instanceof Error ? err.message : ""));
    } finally {
      setSaving(false);
    }
  };

  const copySupportEmail = async () => {
    try {
      await navigator.clipboard.writeText(SUPPORT_EMAIL);
      setAccMsg("客服邮箱已复制：" + SUPPORT_EMAIL);
    } catch {
      setAccMsg("客服邮箱：" + SUPPORT_EMAIL);
    }
  };

  // ---- AI 会员卡片：状态 / 今日剩余额度 / 文案（4.1.2 原样保留）----
  const aiUnlimited = Boolean(aiQuota?.free);
  const aiIsMember = Boolean(aiQuota?.member) && !aiUnlimited;
  const aiCapToday = aiIsMember
    ? aiQuota?.memberCap ?? 0
    : aiQuota?.freeQuota ?? FREE_DAILY_QUOTA;
  const aiLeftToday = aiUnlimited
    ? -1
    : aiIsMember
      ? Math.max(0, aiCapToday - (aiQuota?.memberUsedToday ?? 0))
      : Math.max(0, aiQuota?.remainingToday ?? aiCapToday);
  const aiLeftPct =
    aiUnlimited || aiCapToday <= 0
      ? 100
      : Math.max(0, Math.min(100, Math.round((aiLeftToday / aiCapToday) * 100)));
  const aiUsedToday = aiUnlimited
    ? aiQuota?.unlimitedUsedToday ?? 0
    : aiIsMember
      ? aiQuota?.memberUsedToday ?? 0
      : aiQuota?.freeUsedToday ?? Math.max(0, aiCapToday - aiLeftToday);
  const aiCardBroken = Boolean(aiQuotaErrorCode && !aiQuota);
  const aiPlanName = aiUnlimited
    ? "免费不限量"
    : aiIsMember
      ? "AI 会员"
      : aiQuota
        ? "免费版"
        : aiQuotaError
          ? "额度暂不可用"
          : "正在获取额度…";
  const aiPlanChip = aiUnlimited
    ? "已开通"
    : aiIsMember
      ? "生效中"
      : aiQuota
        ? "未开通"
        : aiQuotaLoading
          ? "加载中"
          : "离线";
  const aiPlanDesc = aiUnlimited
    ? "管理员已为你的账号开通，AI 润色不限次数"
    : aiIsMember
      ? `有效期至 ${formatMemberUntil(aiQuota?.memberUntil ?? 0)} · 剩余 ${memberDaysLeft(aiQuota?.memberUntil ?? 0)} 天`
      : aiQuota
        ? `每天 ${aiCapToday} 次免费润色，开通后不限量`
        : "稍后会自动重试，也可点右上角刷新";

  /* ---------------- 用户 ---------------- */
  const viewUser = (
    <div className="set-stack">
      <Card
        title="个人资料"
        icon={ICONS.user}
        extra={`≤${AVATAR_MAX_MB}MB · 正方形最好看`}
      >
        <div className="sv2-row">
          <span className="sv2-avatar">
            <img src={avatar ?? defaultAvatar} alt="头像" />
          </span>
          <div className="sv2-row-main">
            <div className="sv2-label">用户头像</div>
            <div className="sv2-desc">显示在窗口左上角与设置页；点击右侧按钮更换</div>
          </div>
          <div className="sv2-actions">
            <input
              ref={avatarInputRef}
              className="sv2-file"
              type="file"
              accept="image/*"
              onChange={handleAvatarFile}
            />
            <button className="sv2-btn" onClick={() => avatarInputRef.current?.click()}>
              更换头像
            </button>
            {avatar && (
              <button
                className="sv2-btn"
                onClick={() => {
                  setAvatar(null);
                  setAccMsg("已恢复默认头像");
                }}
              >
                恢复默认
              </button>
            )}
          </div>
        </div>

        <Row
          label="当前账号"
          desc={`${aiPlanDesc}`}
        >
          <span className="acc-chip" style={{ marginRight: 0 }}>
            {aiPlanName}
          </span>
        </Row>
      </Card>

      <Card title="用户名" icon={ICONS.user} extra="软件内显示的名字">
        <Row
          stack
          label="显示名"
          desc="只改软件里显示的名字，登录账号不变"
        >
          <div className="sv2-line">
            <input
              className="sv2-input"
              value={accName}
              placeholder="用户名"
              onChange={(e) => setAccName(e.target.value)}
            />
            <button
              className="sv2-btn is-primary"
              disabled={saving || !isCloud}
              onClick={handleSaveAccount}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </Row>
      </Card>

      <Card
        title="账号安全"
        icon={
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="10.5" width="16" height="10" rx="3" />
            <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
          </svg>
        }
      >
        <Row
          label={
            <>
              修改密码
              <InfoTip text="需要先输入原密码；改完其它设备上的登录会失效，本机继续保持登录。忘了原密码就点右侧「复制邮箱」联系客服" />
            </>
          }
          desc="忘了原密码？点右侧「复制邮箱」联系客服"
        >
          <div className="sv2-actions">
            <button className="sv2-btn" onClick={copySupportEmail}>
              复制邮箱
            </button>
            <button
              className="sv2-btn"
              disabled={!isCloud}
              onClick={() => setPwdOpen(true)}
            >
              修改
            </button>
          </div>
        </Row>
        <Row
          label={
            <>
              退出登录
              <InfoTip text="只清除本机的登录状态，不影响会员与额度；重新登录即可继续用" />
            </>
          }
        >
          <button className="sv2-btn is-danger" onClick={handleLogout}>
            退出
          </button>
        </Row>
      </Card>

      {accMsg && <div className="sv2-hint">{accMsg}</div>}
    </div>
  );

  /* ---------------- 显示 ---------------- */
  const viewDisplay = (
    <>
      <Card title="外观" icon={ICONS.display}>
        <PreviewRow
          label="护眼模式"
          desc="关闭为纯白背景，打开为纸张黄 #FFF8E7，整个软件统一生效"
          on={eyeCare}
          onToggle={() => setEyeCare(!eyeCare)}
          preview={<MiniUI kind="eyecare" on={eyeCare} />}
        />
      </Card>

      <Card title="编辑区" icon={ICONS.page}>
        <PreviewRow
          label="显示字数统计"
          desc="右下角显示当前笔记字数（不含空白字符）"
          on={showWordCount}
          onToggle={() => setShowWordCount(!showWordCount)}
          preview={<MiniUI kind="count" on={showWordCount} />}
        />
        <PreviewRow
          label="显示笔记时间"
          desc="笔记列表里每张卡片显示修改时间"
          on={showNoteTime}
          onToggle={() => setShowNoteTime(!showNoteTime)}
          preview={<MiniUI kind="time" on={showNoteTime} />}
        />
      </Card>
    </>
  );

  /* ---------------- AI 助手 ---------------- */
  const viewAi = (
    <div className="set-stack">
      {/* 4.9.5：AI 额度区改为 Codex 式单色用量面板 —— 白底细边框、
          大数字剩余额度 + 细进度条 + 套餐双卡片 + 黑色主按钮，
          不再使用品牌色渐变 / 彩色图标。 */}
      <section
        className={
          "codex-usage" +
          (aiIsMember ? " is-member" : "") +
          (aiUnlimited ? " is-unlimited" : "") +
          (aiCardBroken ? " is-warn" : "")
        }
        aria-label="AI 使用量"
      >
        <div className="codex-usage-head">
          <div className="codex-usage-heading">
            <div className="codex-usage-kicker">AI 使用量</div>
            <div className="codex-usage-titleline">
              <span className="codex-usage-title">{aiPlanName}</span>
              <span
                className={
                  "codex-usage-tag" +
                  (aiUnlimited || aiIsMember ? " is-active" : "")
                }
              >
                {aiPlanChip}
              </span>
            </div>
            <div className="codex-usage-desc">{aiPlanDesc}</div>
          </div>
          <button
            className={
              "codex-usage-refresh" + (aiQuotaLoading ? " is-spinning" : "")
            }
            onClick={() => void refreshAiQuota()}
            title="刷新额度"
            aria-label="刷新 AI 额度"
            disabled={aiQuotaLoading}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1" />
              <path d="M20.5 4.5V10h-5.5" />
            </svg>
          </button>
        </div>

        {aiQuota ? (
          <div className="codex-usage-panel">
            <div className="codex-usage-metrics">
              <div className="codex-usage-metric">
                <div className="codex-usage-metric-value">
                  <span className="codex-usage-number">
                    {aiUnlimited ? "∞" : aiLeftToday}
                  </span>
                  <span className="codex-usage-unit">
                    {aiUnlimited ? "不限量" : `/ ${aiCapToday} 次剩余`}
                  </span>
                </div>
                <div className="codex-usage-metric-label">今日 AI 润色额度</div>
              </div>
              <div className="codex-usage-metric is-side">
                <div className="codex-usage-side-value">
                  {aiUnlimited
                    ? `${aiUsedToday} 次`
                    : `${aiUsedToday} / ${aiCapToday}`}
                </div>
                <div className="codex-usage-metric-label">今日已用</div>
              </div>
            </div>
            <div
              className={
                "codex-usage-bar" +
                (aiUnlimited
                  ? " is-infinite"
                  : aiLeftToday <= 0
                    ? " is-empty"
                    : aiLeftPct <= 20
                      ? " is-low"
                      : "")
              }
              role="progressbar"
              aria-label={
                aiUnlimited ? "AI 润色不限量" : "今日 AI 剩余额度"
              }
              aria-valuemin={aiUnlimited ? undefined : 0}
              aria-valuemax={aiUnlimited ? undefined : 100}
              aria-valuenow={aiUnlimited ? undefined : aiLeftPct}
            >
              <span
                className="codex-usage-bar-fill"
                style={aiUnlimited ? undefined : { width: aiLeftPct + "%" }}
              />
            </div>
            <div className="codex-usage-foot">
              <span>
                {aiUnlimited
                  ? "管理员已开通不限量"
                  : aiLeftToday <= 0
                    ? "今日额度已用完"
                    : `剩余 ${aiLeftPct}%`}
              </span>
              <span>
                {aiIsMember
                  ? "会员每日防滥用上限"
                  : aiUnlimited
                    ? "不受每日次数限制"
                    : "每日 0 点重置"}
              </span>
            </div>
          </div>
        ) : (
          <div className="codex-usage-empty">
            {aiCardBroken ? aiQuotaError : "正在获取额度…"}
          </div>
        )}

        {aiQuota && !aiUnlimited && !aiIsMember && (
          <div className="codex-plans" aria-label="会员套餐">
            {AI_PLANS.map((p) => (
              <div className="codex-plan" key={p.key}>
                <div className="codex-plan-info">
                  <div className="codex-plan-name">{p.name}</div>
                  <div className="codex-plan-desc">{p.desc}</div>
                </div>
                <div className="codex-plan-price">
                  <span className="codex-plan-yen">¥</span>
                  {p.amount}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="codex-usage-actions">
          {aiQuotaErrorCode === "auth" ? (
            <button
              className="codex-btn codex-btn-primary"
              onClick={handleRelogin}
            >
              重新登录
            </button>
          ) : (
            <button
              className="codex-btn codex-btn-primary"
              onClick={openMember}
              disabled={!aiQuota}
              title={aiQuota ? "" : "额度信息不可用时无法下单"}
            >
              {aiUnlimited || aiIsMember ? "续费 / 升级" : "开通会员"}
            </button>
          )}
        </div>

        {aiCardBroken && aiQuotaError && (
          <div className="codex-usage-note">{aiQuotaError}</div>
        )}
        {aiQuota && aiQuotaError && (
          <div className="codex-usage-note">
            暂时连不上 AI 服务，上面显示的是上次获取到的额度
          </div>
        )}
      </section>

      <Card title="AI 润色" icon={ICONS.ai}>
        <Row
          label={
            <>
              自动润色
              <InfoTip text="开启后选中文本会出现「AI 润色」小按钮；无论开关如何，右键菜单中始终有「AI 润色」" />
            </>
          }
          desc="选中文字后浮出润色按钮"
        >
          <Switch on={autoPolish} onClick={() => setAutoPolish(!autoPolish)} />
        </Row>
        <Row label="润色框文字大小" desc="单位 pt，影响 AI 润色结果框的观感">
          <Seg
            items={[
              { value: 8, label: "8" },
              { value: 10, label: "10" },
              { value: 12, label: "12" },
            ]}
            value={aiFontSize}
            onChange={setAiFontSize}
          />
        </Row>
      </Card>

      <Card
        title="代码块"
        icon={
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 7l-5 5 5 5" />
            <path d="M15 7l5 5-5 5" />
          </svg>
        }
      >
        <Row
          label={
            <>
              代码块自动识别
              <InfoTip text="打开后粘贴代码会询问是否添加为代码块；关闭后只能手动添加" />
            </>
          }
          desc="粘贴长代码时自动询问是否转成代码块"
        >
          <Switch on={autoDetect} onClick={() => setAutoDetect(!autoDetect)} />
        </Row>
      </Card>
    </div>
  );

  /* ---------------- 页面设置 ---------------- */
  const viewPage = (
    <>
      <Card title="主题色" icon={ICONS.page} extra={THEMES.find((t) => t.key === themeColor)?.name}>
        <Row stack label="软件主题色" desc="按钮、选中态、焦点环都跟着变；默认墨黑">
          <div className="sv2-swatches">
            {THEMES.map((t) => (
              <button
                key={t.key}
                className={"sv2-swatch" + (themeColor === t.key ? " is-on" : "")}
                style={{ background: `rgb(${t.rgb})` }}
                title={t.name}
                onClick={() => setThemeColor(t.key)}
              >
                {themeColor === t.key && (
                  <svg viewBox="0 0 24 24" width="14" height="14">
                    <path
                      d="M5 13l4 4L19 7"
                      fill="none"
                      stroke="#fff"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            ))}
          </div>
        </Row>
      </Card>

      <Card title="页面大小" icon={ICONS.page}>
        <Row label="界面缩放" desc="整窗等比缩放，不需要重启">
          <Seg
            items={[
              { value: 0, label: "小" },
              { value: 1, label: "中" },
              { value: 2, label: "大" },
            ]}
            value={uiScale}
            onChange={setUiScale}
          />
        </Row>
        <Row
          label="编辑区缩放"
          desc="只缩放编辑区内容（10%–500%），字号与文字格式不变；电脑上按住 Ctrl 滚动鼠标滚轮也可调整"
        >
          <div className="sv2-zoom">
            <span className="sv2-zoom-val">{editorZoom}%</span>
            <button
              className="sv2-btn"
              disabled={editorZoom === EDITOR_ZOOM_DEFAULT}
              onClick={() => setEditorZoom(EDITOR_ZOOM_DEFAULT)}
            >
              重置
            </button>
          </div>
        </Row>
        <Row stack label="效果预览" desc="当前主题色 + 页面大小下的观感">
          <div className="sv2-preview">
            <div className="mini-ui mini-editor mini-theme on">
              <div className="mini-topbar">
                <span className="mini-dot" />
                <span className="mini-dot" />
                <span className="mini-dot" />
              </div>
              <div className="mini-body">
                <div className="mini-line" style={{ width: "70%" }} />
                <div className="mini-line" style={{ width: "92%" }} />
                <div className="mini-line" style={{ width: "60%" }} />
              </div>
              <div className="mini-actions">
                <span className="mini-btn" />
                <span className="mini-chip" />
              </div>
            </div>
          </div>
        </Row>
      </Card>

      <Card
        title="编辑区字体"
        extra="只作用于正文，不改软件界面"
        icon={
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 18L8.5 6l5 12" />
            <path d="M5.4 14h6.2" />
            <path d="M15.5 18v-6.2a2.4 2.4 0 0 1 4.8 0V18" />
            <path d="M15.5 15.2h4.8" />
          </svg>
        }
      >
        <Row
          stack
          label="全局字体"
          desc="编辑区正文统一使用这套字体；顶栏、按钮、设置页等软件界面字体不受影响"
        >
          <div className="sv2-fonts" role="radiogroup" aria-label="编辑区全局字体">
            {EDITOR_FONTS.map((f) => (
              <button
                key={f.key}
                type="button"
                role="radio"
                aria-checked={editorFont === f.key}
                data-editor-font={f.key}
                className={"sv2-font" + (editorFont === f.key ? " is-on" : "")}
                style={{ fontFamily: f.stack }}
                onClick={() => setEditorFont(f.key)}
              >
                <span className="sv2-font-name">{f.name}</span>
                <span className="sv2-font-sample">轻提词 Aa 123</span>
              </button>
            ))}
          </div>
        </Row>
        <Row label="字间距" desc="正文两个字之间的距离，0 为标准">
          <div className="sv2-range">
            <input
              className="sv2-range-input"
              type="range"
              min={LETTER_SPACING_MIN}
              max={LETTER_SPACING_MAX}
              step={LETTER_SPACING_STEP}
              value={editorLetterSpacing}
              data-set="editor-letter-spacing"
              aria-label="编辑区字间距（像素）"
              onChange={(e) => setEditorLetterSpacing(Number(e.target.value))}
            />
            <span className="sv2-range-val">
              {editorLetterSpacing.toFixed(1)} px
            </span>
          </div>
        </Row>
        <Row label="行间距" desc="每一行文字占用的高度，1.6 倍为默认">
          <div className="sv2-range">
            <input
              className="sv2-range-input"
              type="range"
              min={LINE_HEIGHT_MIN}
              max={LINE_HEIGHT_MAX}
              step={LINE_HEIGHT_STEP}
              value={editorLineHeight}
              data-set="editor-line-height"
              aria-label="编辑区行间距（倍）"
              onChange={(e) => setEditorLineHeight(Number(e.target.value))}
            />
            <span className="sv2-range-val">
              {editorLineHeight.toFixed(1)} 倍
            </span>
          </div>
        </Row>
      </Card>
    </>
  );

  /** 关于页里那行"更新状态"文案 */
  const updateStatusText = (() => {
    switch (updPhase) {
      case "checking":
        return "正在向更新服务器查询…";
      case "latest":
        return `已是最新版本（${updVersion ?? "4.9.5"}）`;
      case "available":
        return `发现新版本 ${updManifest?.version ?? ""}${
          updManifest?.releasedAt ? `（${updManifest.releasedAt}）` : ""
        }`;
      case "downloading": {
        const p = updProgress.total
          ? Math.round((updProgress.got / updProgress.total) * 100)
          : 0;
        return `正在下载 ${p}%（${formatBytes(updProgress.got)} / ${formatBytes(updProgress.total)}）`;
      }
      case "ready":
        return "已下载并校验通过，点「重启并安装」即可（约 10 秒，笔记不会动）";
      case "applying":
        return "正在重启并安装…";
      case "error":
        return `失败：${updError}`;
      default:
        return `当前版本 ${updVersion ?? "4.9.5"} · 更新源：${UPDATE_BASE}`;
    }
  })();

  const viewAbout = (
    <>
      <Card title="版本" icon={ICONS.about}>
        <Row label="轻提词 测试 4.9.5" desc="本地桌面速记 · AI 额度与会员制">
          <span className="acc-chip" style={{ marginRight: 0 }}>
            正式版
          </span>
        </Row>
        <Row
          label="AI 免费额度"
          desc={`免费版每天 ${aiQuota?.freeQuota ?? FREE_DAILY_QUOTA} 次润色 · 日卡 ¥2（24 小时）/ 月卡 ¥8（30 天）`}
        />
        <Row label="反馈邮箱" desc={SUPPORT_EMAIL}>
          <button className="sv2-btn" onClick={copySupportEmail}>
            复制
          </button>
        </Row>
      </Card>

      <Card title="软件更新" icon={ICONS.about} extra={updAuto ? "启动时自动检查" : undefined}>
        <div className="upd-set">
          <div className="upd-set-row">
            <span className="upd-set-label">检查新版本</span>
            <button
              className="sv2-btn"
              disabled={
                updPhase === "checking" ||
                updPhase === "downloading" ||
                updPhase === "applying"
              }
              onClick={() => void updCheck()}
            >
              {updPhase === "checking" ? "检查中…" : "检查更新"}
            </button>
          </div>
          <div className="upd-set-status">{updateStatusText}</div>
          {(updPhase === "downloading" || updPhase === "ready") && (
            <div className="upd-bar upd-bar-set">
              <div
                className={"upd-bar-fill" + (updProgress.total ? "" : " indet")}
                style={
                  updProgress.total
                    ? {
                        width:
                          Math.min(
                            100,
                            Math.round((updProgress.got / updProgress.total) * 100),
                          ) + "%",
                      }
                    : undefined
                }
              />
            </div>
          )}
          {updManifest?.notes &&
            (updPhase === "available" ||
              updPhase === "downloading" ||
              updPhase === "ready" ||
              updPhase === "error") && (
              <div className="upd-set-notes">{updManifest.notes}</div>
            )}
          <div className="upd-set-actions">
            {updPhase === "available" && (
              <>
                <button
                  className="sv2-btn is-primary"
                  onClick={() => void updDownload()}
                >
                  立即更新
                </button>
                <button className="upd-link" onClick={updSkip}>
                  忽略此版本
                </button>
              </>
            )}
            {updPhase === "ready" && (
              <button className="sv2-btn is-primary" onClick={() => void updApply()}>
                重启并安装
              </button>
            )}
            {updPhase === "error" && (
              <button className="sv2-btn" onClick={() => void updDownload()}>
                重试下载
              </button>
            )}
          </div>
          <label className="upd-set-auto">
            <input
              type="checkbox"
              checked={updAuto}
              onChange={(e) => updSetAuto(e.target.checked)}
            />
            启动时自动检查更新
          </label>
        </div>
      </Card>
    </>
  );

  const viewStorage = (
    <StorageControls
      variant="card"
      onOpenManager={() => {
        requestClose();
        openNotesManager();
      }}
    />
  );

  const CONTENT: Record<ViewKey, React.ReactNode> = {
    user: viewUser,
    display: viewDisplay,
    ai: viewAi,
    page: viewPage,
    storage: viewStorage,
    about: viewAbout,
  };

  const tabs = accountOnly ? MENU.filter((m) => m.key === "user") : MENU;

  return (
    <div
      className={"dialog-overlay sv2-overlay" + (closing ? " closing" : "")}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        className={"sv2-panel" + (accountOnly ? " is-narrow" : "")}
        style={{ zoom: panelZoom }}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
      >
        <div className="sv2-head">
          <span className="sv2-title">设置</span>
          <span className="sv2-sub">即时生效，无需保存</span>
          <button
            className="sv2-x"
            title="关闭（Esc）"
            onClick={requestClose}
            aria-label="关闭设置"
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="sv2-body">
          {!accountOnly && (
            <nav className="sv2-nav" aria-label="设置分类">
              {tabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={"sv2-nav-item" + (view === item.key ? " is-on" : "")}
                  aria-pressed={view === item.key}
                  onClick={() => switchView(item.key)}
                >
                  <span className="sv2-nav-ico">{ICONS[item.key]}</span>
                  <span className="sv2-nav-name">{item.name}</span>
                  {item.key === "ai" && !aiQuota?.member && !aiQuota?.free && (
                    <span
                      className="sv2-nav-dot"
                      role="img"
                      aria-label="未开通 AI 会员"
                      title="未开通 AI 会员"
                    />
                  )}
                </button>
              ))}

              <button
                type="button"
                className="sv2-nav-user"
                title={`当前账号：${username}（点击打开用户设置）`}
                onClick={() => switchView("user")}
              >
                <span className="sv2-nav-avatar">
                  <img src={avatar ?? defaultAvatar} alt="" />
                </span>
                <span className="sv2-nav-uname">{username}</span>
              </button>
            </nav>
          )}

          <div className="sv2-content" key={tabKey}>
            <div className="sv2-content-enter">{CONTENT[view]}</div>
          </div>
        </div>
      </div>

      {/* 修改密码：二级小窗（4.1.8），盖在设置面板之上 */}
      {pwdOpen && authToken && (
        <ChangePasswordDialog
          token={authToken}
          onClose={() => setPwdOpen(false)}
          onChanged={handlePasswordChanged}
        />
      )}
    </div>
  );
}
