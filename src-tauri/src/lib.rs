// ============================================================
// 轻提词 (MicroPrompt) V4.0 — Rust 后端
//   · 数据持久化（原子 JSON 写入，与 C++ 版 notes.json / refblocks.json
//     数据结构完全兼容）
//   · 数据目录（4.6.0 起）：默认落在 exe 同目录 data\（安装版即安装目录），
//     用户可在设置里自选位置，支持打开文件夹 / 一键搬移 / 恢复默认
//   · 文件管理台支持：目录列举、盘符、新建文件夹、导出笔记
//   · 编辑器图片：粘贴的图片按内容哈希落盘到 <数据目录>\images，
//     正文只存 data-mp-image 引用；保存笔记时清理孤儿图、切换目录时一起搬
//   · 窗口管理（置顶 / 最大最小化 / 关闭，重绘无边框窗口）
// ============================================================

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// 单条笔记 —— 字段语义与 C++ 版 NoteManager::Note 完全一致
/// （含 color 字段：0=黑 1=红 2=蓝，已持久化，以代码为准）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(default)] // 旧数据可能缺失（C++ 侧 QJsonObject::value("background").toInt(0) 默认 0）
    pub background: i32, // 0=纯白 1=纸张黄
    #[serde(default)] // 老版本 notes.json 未持久化 color（同样默认 0），缺失时不得导致整条解析失败
    pub color: i32,      // 0=黑(默认) 1=红 2=蓝
    pub created: String, // ISO8601 本地时间 "yyyy-MM-ddTHH:mm:ss"
    pub modified: String,
    /// 4.6.0：置顶（收藏）。旧数据缺失 → false，写入后与 C++/旧版仍互相兼容。
    #[serde(default)]
    pub pinned: bool,
    /// 4.8.5：分类。缺省 / None = 未分类；系统自动归档写「灰度提示词」。
    /// 旧数据缺失 → None；写入时省略该字段（skip_serializing_if），旧版本 / C++ 版会忽略它，双向兼容。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
}

/// 应用数据全集：notes.json（数组）+ refblocks.json（对象，键=引用块 uuid）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppData {
    pub notes: Vec<Note>,
    #[serde(default)]
    pub refblocks: BTreeMap<String, String>,
}

/* ============================================================
 * 数据目录解析（4.6.0 重做）
 * ------------------------------------------------------------
 * 优先级：
 *   1) 环境变量 MICROPROMPT_DATA_DIR（测试 / 迁移用，最高优先级）
 *   2) 用户在设置里自选的位置（存 config.json 的 dataDir）
 *   3) 默认：exe 同目录 data\ —— 安装版即「安装目录\data」
 *      （不可写时退回 4)）
 *   4) profile 目录 %APPDATA%\{org}\{app}（旧版本的位置，也是迁移来源）
 *
 * 旧数据自动迁移：新默认目录里没有 notes.json，而旧位置有 → 复制过来
 * （只复制、不删除，旧文件留作备份）。
 * ============================================================ */

/// 用户配置：dataDir = 自选数据目录（空 / 缺失 = 用默认位置）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct AppConfig {
    #[serde(default, rename = "dataDir")]
    data_dir: Option<String>,
}

/// profile 目录（旧版本的数据位置；也是 config.json 的存放处）
///   dev    → %APPDATA%\DesktopNotesDev\DesktopNotes
///   test   → %APPDATA%\DesktopNotesTest\DesktopNotes
///   stable → %APPDATA%\MicroPrompt\MicroPrompt
fn profile_dir() -> PathBuf {
    let profile = std::env::var("MICROPROMPT_PROFILE").unwrap_or_else(|_| "dev".into());
    let (org, app): (&str, &str) = match profile.as_str() {
        "stable" => ("MicroPrompt", "MicroPrompt"),
        "test" => ("DesktopNotesTest", "DesktopNotes"),
        _ => ("DesktopNotesDev", "DesktopNotes"),
    };
    let base = std::env::var("APPDATA").unwrap_or_else(|_| String::from("."));
    PathBuf::from(base).join(org).join(app)
}

/// exe 所在目录（安装版 = 安装目录；免安装版 = exe 旁边）
fn exe_root() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.to_path_buf()))
}

/// 默认数据目录：<安装目录>\data
fn default_data_dir() -> PathBuf {
    match exe_root() {
        Some(root) => root.join("data"),
        None => profile_dir(),
    }
}

fn config_path() -> PathBuf {
    profile_dir().join("config.json")
}

fn read_config() -> AppConfig {
    fs::read_to_string(config_path())
        .ok()
        .and_then(|t| serde_json::from_str::<AppConfig>(&t).ok())
        .unwrap_or_default()
}

fn write_config(cfg: &AppConfig) -> std::io::Result<()> {
    let p = config_path();
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir)?;
    }
    let text = serde_json::to_string(cfg).unwrap_or_else(|_| "{}".into());
    fs::write(p, text)
}

/// 目录是否可写：试着建目录并写一个探针文件（安装到只读位置时用来降级）
fn dir_writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".mp-write-test");
    match fs::write(&probe, b"1") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 自选目录是否有效且可写
fn usable_data_dir(p: &Path) -> bool {
    !p.as_os_str().is_empty() && dir_writable(p)
}

/// 解析出的数据目录 + 是否来自用户自选
fn resolve_data_dir() -> (PathBuf, bool) {
    if let Ok(p) = std::env::var("MICROPROMPT_DATA_DIR") {
        let t = p.trim();
        if !t.is_empty() {
            return (PathBuf::from(t), false);
        }
    }
    let cfg = read_config();
    if let Some(custom) = cfg.data_dir.as_ref() {
        let t = custom.trim();
        if !t.is_empty() {
            let p = PathBuf::from(t);
            if usable_data_dir(&p) {
                return (p, true);
            }
        }
    }
    let def = default_data_dir();
    if usable_data_dir(&def) {
        return (def, false);
    }
    // 兜底：exe 目录不可写（例如装进了只读位置）→ 回到旧版 APPDATA 位置
    (profile_dir(), false)
}

/// 旧版数据位置（%APPDATA%\...），迁移提示用
fn legacy_dir() -> PathBuf {
    profile_dir()
}

fn legacy_has_data() -> bool {
    legacy_dir().join("notes.json").exists()
}

/// 首次使用新默认目录时，把旧位置的数据复制过来（只复制，不删除）
fn migrate_legacy_if_needed(dir: &Path) -> bool {
    let legacy = legacy_dir();
    if legacy == dir || dir.join("notes.json").exists() || !legacy.join("notes.json").exists() {
        return false;
    }
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let mut moved = false;
    for name in ["notes.json", "refblocks.json"] {
        let src = legacy.join(name);
        let dst = dir.join(name);
        if src.exists() && !dst.exists() && fs::copy(&src, &dst).is_ok() {
            moved = true;
        }
    }
    moved
}

/// 当前生效的数据目录（含一次性旧数据迁移）
fn data_dir() -> PathBuf {
    let (dir, custom) = resolve_data_dir();
    if !custom {
        let _ = migrate_legacy_if_needed(&dir);
    }
    dir
}

/* ============================================================
 * 存储信息 / 目录浏览（设置页「存储」与文件管理台用）
 * ============================================================ */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub name: String,
    pub size: u64,
    /// 修改时间（Unix 毫秒；取不到给 0），前端负责按本地时区格式化
    pub modified_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    /// 当前生效的笔记目录（绝对路径）
    pub dir: String,
    /// 默认目录（安装目录\data）
    pub default_dir: String,
    /// exe 所在目录（安装目录）
    pub app_root: String,
    /// 当前用的是不是默认目录
    pub is_default: bool,
    /// 是否用户自选（自选 = 与默认不同）
    pub is_custom: bool,
    pub writable: bool,
    /// 旧版本的数据位置（%APPDATA%\...），用于提示
    pub legacy_dir: String,
    pub legacy_has_data: bool,
    /// 目录下的数据文件（notes.json / refblocks.json / 备份）
    pub files: Vec<FileInfo>,
    pub total_bytes: u64,
    /// 笔记条数
    pub note_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    /// 是否还能再往下展开（用于选择器画箭头）
    pub has_child: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchReport {
    pub dir: String,
    pub previous_dir: String,
    pub moved_files: Vec<String>,
    pub moved_bytes: u64,
    /// 目标目录里本来就有笔记（切换后显示的是这份数据）
    pub target_had_data: bool,
    /// 本次是否把旧笔记搬了过去
    pub moved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFile {
    pub name: String,
    pub content: String,
}

/// Unix 毫秒时间戳（取不到给 0）
fn mtime_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn count_notes(dir: &Path) -> usize {
    fs::read_to_string(dir.join("notes.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Vec<Note>>(&t).ok())
        .map(|v| v.len())
        .unwrap_or(0)
}

fn storage_info_of(dir: &Path) -> StorageInfo {
    let mut files: Vec<FileInfo> = Vec::new();
    let mut total: u64 = 0;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let is_data = name.ends_with(".json") || name.ends_with(".json.bak");
            if !is_data {
                continue;
            }
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            total += size;
            files.push(FileInfo {
                size,
                modified_ms: mtime_ms(&e.path()),
                name,
            });
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    let def = default_data_dir();
    StorageInfo {
        dir: dir.to_string_lossy().into_owned(),
        default_dir: def.to_string_lossy().into_owned(),
        app_root: exe_root()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        is_default: dir == def.as_path(),
        is_custom: read_config()
            .data_dir
            .as_ref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false),
        writable: dir_writable(dir),
        legacy_dir: legacy_dir().to_string_lossy().into_owned(),
        legacy_has_data: legacy_has_data(),
        files,
        total_bytes: total,
        note_count: count_notes(dir),
    }
}

/// 生成同目录兄弟文件路径：notes.json → notes.json.tmp / notes.json.bak
/// （与 C++ 版备份命名一致）
fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

/// 原子写入（对齐 C++ 版保存链路）：
///   写 .tmp → 读回校验内容一致 → 备份旧文件 .bak → rename 替换
///   连续失败 2 次后回退为“直接覆盖写（保留 .bak）”，保证零丢失。
fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = sibling(path, ".tmp");
    let bak = sibling(path, ".bak");
    let mut last_err: Option<std::io::Error> = None;
    for _ in 0..2 {
        match try_atomic(path, &tmp, &bak, bytes) {
            Ok(()) => return Ok(()),
            Err(e) => last_err = Some(e),
        }
    }
    let _ = fs::copy(path, &bak); // 回退：仍保留 .bak 副本
    fs::write(path, bytes).map_err(|e| {
        last_err
            .as_ref()
            .map(|l| std::io::Error::new(e.kind(), format!("{l}; fallback also failed: {e}")))
            .unwrap_or(e)
    })
}

fn try_atomic(path: &Path, tmp: &Path, bak: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::write(tmp, bytes)?;
    let readback = fs::read(tmp)?;
    if readback != bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            "readback mismatch",
        ));
    }
    if path.exists() {
        fs::copy(path, bak)?;
    }
    fs::rename(tmp, path)
}

/// 加载数据：notes.json / refblocks.json 缺失时返回空数据（首次启动）
#[tauri::command]
fn load_data() -> AppData {
    let dir = data_dir();
    let mut data = AppData::default();

    if let Ok(text) = fs::read_to_string(dir.join("notes.json")) {
        if let Ok(notes) = serde_json::from_str::<Vec<Note>>(&text) {
            data.notes = notes;
        }
    }
    if let Ok(text) = fs::read_to_string(dir.join("refblocks.json")) {
        if let Ok(map) = serde_json::from_str::<BTreeMap<String, String>>(&text) {
            data.refblocks = map;
        }
    }
    data
}

/// 保存数据：紧凑 JSON 输出（与 C++ 版 Compact 输出一致），原子写入
#[tauri::command]
fn save_data(data: AppData) -> Result<(), String> {
    let dir = data_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let notes_json = serde_json::to_string(&data.notes).map_err(|e| e.to_string())?;
    let rb_json = serde_json::to_string(&data.refblocks).map_err(|e| e.to_string())?;

    atomic_write(&dir.join("notes.json"), notes_json.as_bytes()).map_err(|e| e.to_string())?;
    atomic_write(&dir.join("refblocks.json"), rb_json.as_bytes()).map_err(|e| e.to_string())?;

    // 两个 json 都落盘成功后再清孤儿图：保存失败时不动图片，
    // 免得出现「笔记没存上、图却被清掉」这种更难救的状态
    prune_unused_images(&data.notes);
    Ok(())
}

// ============ 存储位置（设置页「存储」） ============

/// 返回笔记数据目录（用于设置 / 欢迎页展示 notes.json 路径）
#[tauri::command]
fn get_data_dir() -> String {
    data_dir().to_string_lossy().into_owned()
}

/// 默认数据目录（安装目录\data）
#[tauri::command]
fn get_default_data_dir() -> String {
    default_data_dir().to_string_lossy().into_owned()
}

/// 软件安装目录（exe 所在目录）
#[tauri::command]
fn get_app_root() -> String {
    exe_root()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 存储信息：路径、是否默认、文件清单、笔记条数
#[tauri::command]
fn get_storage_info() -> StorageInfo {
    storage_info_of(&data_dir())
}

/// 在资源管理器中打开文件夹（文件则定位到该文件）
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if p.as_os_str().is_empty() {
        return Err("路径为空".into());
    }
    let mut cmd = std::process::Command::new("explorer");
    if p.is_file() {
        cmd.arg(format!("/select,{}", p.to_string_lossy()));
    } else {
        if !p.exists() {
            return Err(format!("文件夹不存在：{}", p.to_string_lossy()));
        }
        cmd.arg(p.as_os_str());
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 列出目录下的子文件夹（自绘文件夹选择器用）
#[tauri::command]
fn list_dirs(path: String) -> Result<Vec<DirEntry>, String> {
    let dir = PathBuf::from(path.trim());
    if !dir.exists() {
        return Err("文件夹不存在".into());
    }
    let rd = fs::read_dir(&dir).map_err(|e| format!("无法读取该文件夹：{e}"))?;
    let mut out: Vec<DirEntry> = Vec::new();
    for e in rd.flatten() {
        let ft = match e.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !ft.is_dir() {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        // 跳过隐藏目录（.git / .vscode 之类）与系统目录
        if name.starts_with('.') || name.starts_with('$') {
            continue;
        }
        let p = e.path();
        let has_child = fs::read_dir(&p)
            .map(|mut it| it.any(|x| x.map(|y| y.path().is_dir()).unwrap_or(false)))
            .unwrap_or(false);
        out.push(DirEntry {
            name,
            path: p.to_string_lossy().into_owned(),
            has_child,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// 本机盘符列表
#[tauri::command]
fn list_drives() -> Vec<DirEntry> {
    let mut out = Vec::new();
    for c in b'C'..=b'Z' {
        let p = format!("{}:\\", c as char);
        let pb = PathBuf::from(&p);
        if pb.exists() {
            out.push(DirEntry {
                name: p.clone(),
                path: p,
                has_child: true,
            });
        }
    }
    out
}

/// 常用位置（桌面 / 文档 / 下载 / 图片 / 安装目录 / 当前笔记目录）
#[tauri::command]
fn get_quick_places() -> Vec<DirEntry> {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let mut cands: Vec<(String, PathBuf)> = Vec::new();
    if !home.is_empty() {
        let h = PathBuf::from(&home);
        cands.push(("桌面".into(), h.join("Desktop")));
        cands.push(("文档".into(), h.join("Documents")));
        cands.push(("下载".into(), h.join("Downloads")));
        cands.push(("图片".into(), h.join("Pictures")));
    }
    if let Some(root) = exe_root() {
        cands.push(("安装目录".into(), root));
    }
    cands.push(("当前笔记目录".into(), data_dir()));
    cands.push(("旧版本位置".into(), legacy_dir()));

    let mut out = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (name, p) in cands {
        if !p.is_dir() {
            continue;
        }
        let path = p.to_string_lossy().into_owned();
        if seen.contains(&path) {
            continue;
        }
        seen.push(path.clone());
        out.push(DirEntry {
            name,
            path,
            has_child: true,
        });
    }
    out
}

/// 新建文件夹（选择器里直接建一个）
#[tauri::command]
fn create_folder(path: String) -> Result<String, String> {
    let p = PathBuf::from(path.trim());
    if p.as_os_str().is_empty() {
        return Err("路径为空".into());
    }
    fs::create_dir_all(&p).map_err(|e| format!("新建失败：{e}"))?;
    Ok(p.to_string_lossy().into_owned())
}

/// 把当前笔记数据搬到目标目录 / 切换到目标目录
///   move_data = true  → 复制 notes.json / refblocks.json 过去（旧文件保留作备份）
///   move_data = false → 只切换（用目标目录里已有的数据）
#[tauri::command]
fn switch_data_dir(target: String, move_data: bool) -> Result<SwitchReport, String> {
    let t = target.trim();
    if t.is_empty() {
        return Err("请选择文件夹".into());
    }
    let dest = PathBuf::from(t);
    if !dest.is_absolute() {
        return Err("请选择完整路径的文件夹".into());
    }
    if fs::create_dir_all(&dest).is_err() {
        return Err("无法创建该文件夹（权限不足？）".into());
    }
    if !dir_writable(&dest) {
        return Err("该文件夹不可写，请换一个位置".into());
    }

    let prev = data_dir();
    let target_had_data = dest.join("notes.json").exists();
    let mut moved_files: Vec<String> = Vec::new();
    let mut moved_bytes: u64 = 0;

    if move_data && prev != dest && prev.join("notes.json").exists() {
        if target_had_data {
            // 覆盖前先给目标目录里的旧数据留个档
            let stamp = mtime_ms(&dest.join("notes.json"));
            let bak_name = if stamp > 0 {
                format!("notes.json.{stamp}.bak")
            } else {
                "notes.json.before-move.bak".to_string()
            };
            let _ = fs::copy(dest.join("notes.json"), dest.join(&bak_name));
        }
        for name in ["notes.json", "refblocks.json"] {
            let src = prev.join(name);
            if !src.exists() {
                continue;
            }
            let dst = dest.join(name);
            fs::copy(&src, &dst).map_err(|e| format!("复制 {name} 失败：{e}"))?;
            moved_bytes += fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
            moved_files.push(name.to_string());
        }
        // 读回校验：notes.json 必须是合法 JSON，否则判定本次搬移失败
        if moved_files.iter().any(|n| n == "notes.json") {
            let text = fs::read_to_string(dest.join("notes.json"))
                .map_err(|e| format!("校验失败：{e}"))?;
            serde_json::from_str::<Vec<Note>>(&text)
                .map_err(|e| format!("校验失败：目标目录里的 notes.json 不是合法笔记数据（{e}）"))?;
        }
    }

    // 图片单独搬：即使 notes.json 为空或缺失（例如刚清空过笔记）也要带上，
    // 图片目录与笔记文件是两套数据。不计入 moved_files / moved_bytes，
    // 那两个字段的语义仍是「笔记数据文件」，前端据此判断是否发生了数据搬移。
    if move_data && prev != dest {
        copy_images_dir(&prev, &dest);
    }

    // 与默认目录一致时不写自选项（等价于「恢复默认」）
    let cfg = if dest == default_data_dir() {
        AppConfig { data_dir: None }
    } else {
        AppConfig {
            data_dir: Some(dest.to_string_lossy().into_owned()),
        }
    };
    write_config(&cfg).map_err(|e| format!("保存设置失败：{e}"))?;

    Ok(SwitchReport {
        dir: dest.to_string_lossy().into_owned(),
        previous_dir: prev.to_string_lossy().into_owned(),
        moved: !moved_files.is_empty(),
        moved_files,
        moved_bytes,
        target_had_data,
    })
}

/// 恢复默认位置（安装目录\data）
#[tauri::command]
fn reset_data_dir(move_data: bool) -> Result<SwitchReport, String> {
    let def = default_data_dir();
    switch_data_dir(def.to_string_lossy().into_owned(), move_data)
}

/// 导出笔记：把若干文本文件写进指定文件夹（文件管理台的批量导出）
#[tauri::command]
fn export_notes(dir: String, files: Vec<ExportFile>) -> Result<usize, String> {
    let dest = PathBuf::from(dir.trim());
    if dest.as_os_str().is_empty() {
        return Err("请选择导出文件夹".into());
    }
    fs::create_dir_all(&dest).map_err(|e| format!("无法创建导出文件夹：{e}"))?;
    let mut used: Vec<String> = Vec::new();
    let mut count = 0usize;
    for f in files {
        // 文件名清洗：去掉路径分隔符与 Windows 非法字符
        let mut base: String = f
            .name
            .chars()
            .map(|c| match c {
                '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                c if (c as u32) < 0x20 => '_',
                c => c,
            })
            .collect();
        base = base.trim().trim_end_matches('.').to_string();
        if base.is_empty() {
            base = "未命名笔记".into();
        }
        if !base.to_lowercase().ends_with(".txt") {
            base.push_str(".txt");
        }
        // 重名自动加序号
        let mut name = base.clone();
        let mut i = 2;
        while used.contains(&name.to_lowercase()) || dest.join(&name).exists() {
            let stem = base.trim_end_matches(".txt").to_string();
            name = format!("{stem}({i}).txt");
            i += 1;
        }
        used.push(name.to_lowercase());
        fs::write(dest.join(&name), f.content.as_bytes())
            .map_err(|e| format!("写入 {name} 失败：{e}"))?;
        count += 1;
    }
    Ok(count)
}

// ============ 在线升级（4.7.0） ============
//
// 分工：**下载与校验都在前端**（WebView2 的 fetch 同时支持 http/https、能拿下载进度、
// crypto.subtle 能算 SHA-256），Rust 只做「落盘 + 应用更新 + 重启」——
// 这样**不需要引入 reqwest 等新 crate**（本项目一直是离线构建）。
//   · 安装版（exe 旁边有 unins000.exe）→ 下安装包，静默覆盖安装（快捷方式/注册表一起更新）
//   · 便携版 → 只下 exe：把正在运行的 exe 改名留底，再写新的（Windows 允许改名运行中的 exe）
//
// 更新脚本用 PowerShell 而不是 .cmd：安装目录 / 用户名都可能是中文，
// cmd 会按 OEM(GBK) 读脚本而乱码，PowerShell（UTF-8 with BOM）没这个问题。

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateInfo {
    /// 当前客户端版本（编译期写入，和 preflight 核对的 6 处版本号同源）
    version: String,
    exe_path: String,
    app_dir: String,
    /// 安装版 = 安装目录里有 Inno 的卸载器；便携版 = false
    is_installed: bool,
    /// 更新缓存目录（%LOCALAPPDATA%\轻提词\update）
    update_dir: String,
}

/// 更新缓存目录：放在 %LOCALAPPDATA% 而不是安装目录 ——
/// 便携版可能被放在只读介质/U 盘里，安装版也可能装在 Program Files。
fn update_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| String::from("."));
    PathBuf::from(base).join("轻提词").join("update")
}

/// 本地 exe 路径（拿不到时给出空串，前端会提示"请手动下载"）
fn current_exe_path() -> PathBuf {
    std::env::current_exe().unwrap_or_default()
}

#[tauri::command]
fn get_update_info() -> UpdateInfo {
    let exe = current_exe_path();
    let app_dir = exe.parent().map(|p| p.to_path_buf());
    UpdateInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        exe_path: exe.to_string_lossy().into_owned(),
        app_dir: app_dir
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        is_installed: app_dir
            .map(|d| d.join("unins000.exe").is_file())
            .unwrap_or(false),
        update_dir: update_dir().to_string_lossy().into_owned(),
    }
}

/// 前端下载完的字节（base64）落到更新目录。
/// 前端已按清单里的 SHA-256 校验过，这里只负责"先写 .part 再改名"，
/// 避免断电/崩溃留下半个可执行文件被误启动。
#[tauri::command]
fn save_update_file(name: String, base64: String) -> Result<String, String> {
    let name = name.trim().to_string();
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.starts_with('.')
    {
        return Err(format!("更新文件名不合法：{name}"));
    }
    let dir = update_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新目录：{e}"))?;
    let data = b64_decode(&base64)?;
    if data.is_empty() {
        return Err("更新文件是空的".into());
    }
    let part = dir.join(format!("{name}.part"));
    let dest = dir.join(&name);
    fs::write(&part, &data).map_err(|e| format!("写入更新文件失败：{e}"))?;
    if dest.exists() {
        let _ = fs::remove_file(&dest);
    }
    fs::rename(&part, &dest).map_err(|e| format!("落盘更新文件失败：{e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// 应用更新：写更新脚本 → 分离启动（无窗口）→ 1.2 秒后退出本进程。
/// 脚本会等本进程真正退出（按 PID 等，最多 60 秒）再动文件，
/// 所以「安装版静默覆盖」和「便携版替换 exe」都不会踩到"文件被占用"。
#[tauri::command]
fn apply_update(
    app: AppHandle,
    file_path: String,
    kind: String,
    version: String,
) -> Result<(), String> {
    let file = PathBuf::from(file_path.trim());
    if !file.is_file() {
        return Err(format!("更新文件不存在：{}", file.to_string_lossy()));
    }
    let exe = current_exe_path();
    if !exe.is_file() {
        return Err("拿不到当前程序路径，无法自动更新（请手动下载安装包）".into());
    }
    let app_dir = exe
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "拿不到程序所在目录".to_string())?;
    let dir = update_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建更新目录：{e}"))?;

    // 每次更新一个 run id：用来确认"这次"的脚本真的跑起来了（日志里可能有上次的残留）
    let run = run_id();
    let script = dir.join("apply-update.ps1");
    let text = build_update_script(&kind, &file, &exe, &app_dir, &dir, &version, &run);
    // PowerShell 读 UTF-8 脚本需要 BOM，否则中文路径会乱码
    let mut bytes: Vec<u8> = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(text.as_bytes());
    fs::write(&script, bytes).map_err(|e| format!("写入更新脚本失败：{e}"))?;
    append_update_log(
        &dir,
        &format!(
            "client: apply_update run={} kind={} version={} file={} exe={}",
            run,
            kind,
            version,
            file.display(),
            exe.display()
        ),
    );
    spawn_update_script(&script, &dir, &run)?;

    // 留一点时间让前端把「正在重启安装…」提示画出来，然后干净退出
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        app.exit(0);
    });
    Ok(())
}

/// PowerShell 单引号字符串（内部的 ' 翻倍转义），路径里带 `$`、空格、中文都安全
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// 毫秒时间戳当"这一次更新"的标识
fn run_id() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().to_string())
        .unwrap_or_else(|_| String::from("0"))
}

/// 日志里出现 `run <id>` 说明脚本已经跑到第一行了
fn log_has_run(dir: &Path, run: &str) -> bool {
    fs::read_to_string(dir.join("update.log"))
        .map(|s| s.contains(&format!("run {run}")))
        .unwrap_or(false)
}

/// 启动更新脚本，并确认它真的活起来了。
///
/// 为什么这么麻烦（都是踩出来的）：
///   1) 本程序是 windows 子系统的 GUI，标准句柄无效 —— 必须显式指到 null，
///      否则 powershell 在启动阶段就死，脚本一行都不会跑。
///   2) `CREATE_NO_WINDOW` 与 `DETACHED_PROCESS` 一起用，CreateProcess 会成功返回，
///      但子进程立刻静默死掉（日志里只剩一行 spawned）——不能靠返回码判断。
///   3) `CREATE_BREAKAWAY_FROM_JOB` 会被 WebView2 的 Job 直接拒绝（os error 5）。
/// 所以：先试 `CREATE_NO_WINDOW`（不闪黑框），**等脚本写出起始日志**才算成功；
/// 没等到就换不带任何 flag 的普通方式重来。都失败就报错、并且**不退出程序**，
/// 免得用户落到"点了重启、程序关了、更新没发生"的最糟状态。
fn spawn_update_script(script: &Path, dir: &Path, run: &str) -> Result<(), String> {
    #[cfg(windows)]
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    #[cfg(not(windows))]
    const CREATE_NO_WINDOW: u32 = 0;

    let mut last_err = String::from("未知原因");
    for (label, flags) in [("CREATE_NO_WINDOW", CREATE_NO_WINDOW), ("plain", 0u32)] {
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.arg("-NoProfile")
            .arg("-NonInteractive")
            .arg("-WindowStyle")
            .arg("Hidden")
            .arg("-ExecutionPolicy")
            .arg("Bypass")
            .arg("-File")
            .arg(script)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        if flags != 0 {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(flags);
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                append_update_log(dir, &format!("client: spawn[{label}] FAILED {e}"));
                last_err = e.to_string();
                continue;
            }
        };
        append_update_log(dir, &format!("client: spawn[{label}] pid={}", child.id()));

        // 等脚本写出起始日志（最多 ~3 秒）；进程中途退出就再等最后一眼
        let mut waited = 0u32;
        let mut alive = true;
        while waited < 3000 {
            if log_has_run(dir, run) {
                append_update_log(dir, &format!("client: script alive（{label}），准备退出"));
                return Ok(());
            }
            match child.try_wait() {
                Ok(Some(_)) => {
                    alive = false;
                    break;
                }
                Ok(None) => {}
                Err(_) => {}
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
            waited += 150;
        }
        // 超时但进程还在：当它在慢慢启动，不再重来一遍（避免两个脚本打架）
        if alive && child.try_wait().ok().flatten().is_none() {
            append_update_log(dir, &format!("client: script alive（{label}·慢启动），准备退出"));
            return Ok(());
        }
        last_err = format!("{label} 方式启动的脚本没有响应");
        append_update_log(dir, &format!("client: {last_err}，换下一种方式"));
    }
    Err(format!(
        "自动更新脚本没能启动（{last_err}）。\n请手动运行：{}\n（先退出本程序再运行）",
        script.display()
    ))
}

/// 往更新日志里追加一行（给排障用：客户端一侧的行与脚本一侧的行在同一个文件里，
/// 一眼能看出"是没启动起来"还是"启动起来了但脚本里失败了"）。
fn append_update_log(dir: &Path, line: &str) {
    let log = dir.join("update.log");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&log) {
        use std::io::Write;
        let _ = writeln!(f, "epoch {stamp}  {line}");
    }
}

/// 生成更新脚本。参数全部按单引号字符串内联，避免 Any 注入/转义问题。
fn build_update_script(
    kind: &str,
    file: &Path,
    exe: &Path,
    app_dir: &Path,
    dir: &Path,
    version: &str,
    run: &str,
) -> String {
    let log = dir.join("update.log");
    let installer_log = dir.join("installer.log");
    let exe_name = exe
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "轻提词.exe".into());
    let backup = app_dir.join(format!("{exe_name}.old-{version}"));
    let is_installer = if kind == "installer" { "$true" } else { "$false" };
    format!(
        r#"$ErrorActionPreference = 'Continue'
$log = {log}
function Write-Log($m) {{ "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Out-File -LiteralPath $log -Append -Encoding utf8 }}
Write-Log 'update: start (run {run})'

# 1) 等旧进程退出（按 PID 精确等，最多 60 秒）
$oldPid = {pid}
for ($i = 0; $i -lt 120; $i++) {{
  if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {{ break }}
  Start-Sleep -Milliseconds 500
}}
Start-Sleep -Seconds 1
Write-Log 'update: old process gone'

$ok = $false
$isInstaller = {is_installer}
try {{
  if ($isInstaller) {{
    # 2a) 安装版：静默覆盖安装（/DIR 指回当前安装目录，/CLOSEAPPLICATIONS 兜底关掉残留进程）
    $iargs = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS',
               ('/DIR="' + {app_dir} + '"'), ('/LOG="' + {installer_log} + '"'))
    Write-Log ('update: running installer ' + {file})
    $p = Start-Process -FilePath {file} -ArgumentList $iargs -PassThru -Wait
    Write-Log ('update: installer exit=' + $p.ExitCode)
    if ($p.ExitCode -eq 0) {{ $ok = $true }}
  }} else {{
    # 2b) 便携版：旧 exe 改名留底 → 写新的（改名运行中的 exe 是允许的）
    $old = {backup}
    if (Test-Path -LiteralPath $old) {{ Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue }}
    Move-Item -LiteralPath {exe} -Destination $old -Force
    Copy-Item -LiteralPath {file} -Destination {exe} -Force
    Write-Log ('update: exe replaced, backup=' + $old)
    $ok = $true
  }}
}} catch {{
  Write-Log ('update: FAILED ' + $_.Exception.Message)
}}

if ($ok) {{ Remove-Item -LiteralPath {file} -Force -ErrorAction SilentlyContinue }}
Write-Log ('update: relaunch ' + {exe})
try {{ Start-Process -FilePath {exe} }} catch {{ Write-Log ('update: relaunch failed ' + $_.Exception.Message) }}
Write-Log 'update: done'
"#,
        log = ps_quote(&log.to_string_lossy()),
        run = run,
        pid = std::process::id(),
        is_installer = is_installer,
        app_dir = ps_quote(&app_dir.to_string_lossy()),
        installer_log = ps_quote(&installer_log.to_string_lossy()),
        file = ps_quote(&file.to_string_lossy()),
        backup = ps_quote(&backup.to_string_lossy()),
        exe = ps_quote(&exe.to_string_lossy()),
    )
}

/// base64 解码（只用标准字母表；不引 crate，约 30 行）
fn b64_decode(s: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out: Vec<u8> = Vec::with_capacity(s.len() / 4 * 3);
    let mut buf: u32 = 0;
    let mut n = 0;
    for &c in s.as_bytes() {
        if c == b'=' || c == b'\n' || c == b'\r' || c == b' ' {
            continue;
        }
        let v = val(c).ok_or_else(|| format!("base64 含非法字符：{}", c as char))?;
        buf = (buf << 6) | v;
        n += 1;
        if n == 4 {
            out.push((buf >> 16) as u8);
            out.push((buf >> 8) as u8);
            out.push(buf as u8);
            buf = 0;
            n = 0;
        }
    }
    match n {
        0 => {}
        2 => out.push((buf >> 4) as u8),
        3 => {
            out.push((buf >> 10) as u8);
            out.push((buf >> 2) as u8);
        }
        _ => return Err("base64 长度不合法".into()),
    }
    Ok(out)
}

/// base64 编码（标准字母表 + '=' 补齐）。
/// 现有代码只有解码；编辑器要把磁盘上的图片转成 data URL 回给前端，需要编码这一半。
fn b64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/* ============================================================
 * 编辑器图片存储
 * ------------------------------------------------------------
 * 粘贴/插入的图片不能塞进 notes.json（会把笔记文件撑到几十 MB，原子写和
 * 前端 JSON.parse 都受不了），所以落盘到 <当前数据目录>\images，
 * 笔记正文里只留 `data-mp-image="<id>"` 引用，前端展示时调 read_image 取。
 *
 *   · 文件名即 id：<16 位小写 hex>.<ext>，hex = 内容 FNV-1a 64 哈希
 *     → 同一张图重复插入得到同一个 id，天然去重，撤销/重做也不用重复落盘
 *   · 格式按文件头魔术字节判定，不信前端给的扩展名
 *   · 保存笔记时顺手清理不再被引用的孤儿图（但留 24 小时宽限期，见 prune_unused_images）
 * ============================================================ */

/// 编辑器图片目录：<当前数据目录>\images
/// （data_dir() 已处理自选目录 / 默认目录 / 旧数据迁移，这里不再重复解析）
fn images_dir() -> PathBuf {
    data_dir().join("images")
}

/// 图片后缀 → mime（后缀只可能来自魔术字节识别或 read_image 的白名单，可信）
fn image_mime(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

/// 按文件头魔术字节识别真实格式。
/// 不信任前端扩展名：用户可能把 webp 改名成 png，也可能贴进一段根本不是图片的数据。
fn detect_image_ext(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("png");
    }
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("jpg");
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        return Some("gif");
    }
    // WebP 是 RIFF 容器：前 4 字节 "RIFF"，第 8 字节起 "WEBP"
    if data.len() >= 12 && data.starts_with(b"RIFF") && data[8..].starts_with(b"WEBP") {
        return Some("webp");
    }
    if data.starts_with(b"BM") {
        return Some("bmp");
    }
    None
}

/// FNV-1a 64 位哈希 —— 只用来给图片生成稳定 id（同内容同 id 才能去重），
/// 不是安全场景，所以不为了它引入 crate，也不追求密码学强度。
fn fnv1a64(bytes: &[u8]) -> u64 {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut h = OFFSET_BASIS;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(PRIME);
    }
    h
}

/// 图片 id 的合法性校验（防路径穿越）。
/// id 会直接拼进 images 目录，前端理论上传什么都可能，所以只认「安全文件名」形态：
/// 只允许 ASCII 字母数字和 . - _，长度 ≤ 80，不含 ..，后缀在允许清单内。
fn valid_image_id(id: &str) -> bool {
    // 正常 id 都是 hex 开头；以 . 开头在 Windows 下是隐藏文件，且没有合法用途
    if id.is_empty() || id.len() > 80 || id.contains("..") || id.starts_with('.') {
        return false;
    }
    // 只允许 ASCII 字母数字与 . - _：天然排除 / \ : 以及中文、控制字符、盘符
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return false;
    }
    // 后缀必须在清单内，避免读到目录里的 .json 等其它文件
    match id.rsplit_once('.') {
        Some((_, ext)) => image_mime(ext).is_some(),
        None => false,
    }
}

/// 保存一张编辑器图片，返回图片 id（即文件名）。
/// 前端传纯 base64（不含 `data:image/...;base64,` 前缀）；id 由内容哈希决定，
/// 同一张图重复插入会命中已存在的文件直接返回，不重复写盘。
#[tauri::command]
fn save_image(base64: String) -> Result<String, String> {
    let data = b64_decode(&base64)?;
    if data.is_empty() {
        return Err("图片内容是空的".into());
    }
    if data.len() > 12 * 1024 * 1024 {
        return Err("图片超过 12MB，请压缩后再插入".into());
    }
    let ext = detect_image_ext(&data)
        .ok_or_else(|| "不支持的图片格式（支持 PNG/JPG/GIF/WebP/BMP）".to_string())?;
    let id = format!("{:016x}.{}", fnv1a64(&data), ext);

    let dir = images_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建图片目录：{e}"))?;
    let path = dir.join(&id);
    // 去重：文件已存在说明这张图之前就存过，直接返回 id
    if !path.exists() {
        atomic_write(&path, &data).map_err(|e| format!("写入图片失败：{e}"))?;
    }
    Ok(id)
}

/// 读取一张图片，返回 data URL（前端可直接塞进 <img src>，不必再转 blob）。
#[tauri::command]
fn read_image(id: String) -> Result<String, String> {
    let id = id.trim();
    if !valid_image_id(id) {
        return Err("图片 id 不合法".into());
    }
    let path = images_dir().join(id);
    if !path.is_file() {
        return Err("图片不存在".into());
    }
    let data = fs::read(&path).map_err(|e| format!("读取图片失败：{e}"))?;
    // 能通过 valid_image_id 就说明后缀合法，这里的兜底不会真的走到
    let ext = id.rsplit_once('.').map(|(_, e)| e).unwrap_or("png");
    let mime = image_mime(ext).unwrap_or("image/png");
    Ok(format!("data:{mime};base64,{}", b64_encode(&data)))
}

/// 4.9.4：把编辑器里的一张图片导出到用户选择的文件夹。
/// 直接拷贝 images/ 下的原始字节：不改格式、不重新编码、不损失画质；
/// 文件名用「图片_<哈希前 8 位>.<ext>」，重名自动加序号。返回最终文件名。
#[tauri::command]
fn export_image(id: String, dir: String) -> Result<String, String> {
    let id = id.trim();
    if !valid_image_id(id) {
        return Err("图片 id 不合法".into());
    }
    let src = images_dir().join(id);
    if !src.is_file() {
        return Err("图片不存在".into());
    }
    let dest = PathBuf::from(dir.trim());
    if dest.as_os_str().is_empty() {
        return Err("请选择导出文件夹".into());
    }
    fs::create_dir_all(&dest).map_err(|e| format!("无法创建导出文件夹：{e}"))?;

    let (stem, ext) = match id.rsplit_once('.') {
        Some((s, e)) => (s, e.to_ascii_lowercase()),
        None => (id, "png".to_string()),
    };
    // valid_image_id 已保证 stem 为 ASCII 且非空；截短只为了让文件名好认
    let short: String = stem.chars().take(8).collect();
    let mut name = format!("图片_{short}.{ext}");
    let mut i = 2;
    while dest.join(&name).exists() {
        name = format!("图片_{short}({i}).{ext}");
        i += 1;
    }
    let data = fs::read(&src).map_err(|e| format!("读取图片失败：{e}"))?;
    fs::write(dest.join(&name), &data).map_err(|e| format!("写入图片失败：{e}"))?;
    Ok(name)
}

/// 「导出图片」文件夹选择器的默认起点：优先系统「图片」，其次桌面、文档。
#[tauri::command]
fn get_image_export_dir() -> String {
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    if !home.is_empty() {
        let h = PathBuf::from(&home);
        for sub in ["Pictures", "Desktop", "Documents"] {
            let p = h.join(sub);
            if p.is_dir() {
                return p.to_string_lossy().into_owned();
            }
        }
        return home;
    }
    data_dir().to_string_lossy().into_owned()
}

/// 跳过 HTML 属性之间的空白（空格 / 制表符 / 换行）。
/// 用 &mut 游标而不是返回值：调用方只关心“停在哪个非空白字节上”。
fn skip_html_space(bytes: &[u8], j: &mut usize) {
    while *j < bytes.len() && matches!(bytes[*j], b' ' | b'\t' | b'\r' | b'\n') {
        *j += 1;
    }
}

/// 从笔记正文里收集所有 `data-mp-image` 引用的图片 id。
/// 不用 regex：TipTap 输出的是固定形态的 HTML 属性，简单扫描就够，
/// 也避免为一次清理引入正则依赖（本项目离线构建，不加 crate）。
///
/// 方向性很重要：这里漏扫一个 id，24 小时后就会把仍在使用的图当孤儿删掉，
/// 所以宁可多认（误报只影响删除时机，不丢数据），解析上留足余量。
fn collect_used_image_ids(html: &str, out: &mut Vec<String>) {
    // 只匹配属性名、不把 `=` 写死：HTML 允许 `data-mp-image = "x"` 这种等号两侧带空白的写法
    const KEY: &str = "data-mp-image";
    let bytes = html.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let pos = match html[i..].find(KEY) {
            Some(p) => i + p,
            None => break,
        };
        let mut j = pos + KEY.len();
        skip_html_space(bytes, &mut j);
        if j >= bytes.len() {
            break;
        }
        if bytes[j] != b'=' {
            // 只是恰好同名的前缀（例如 data-mp-image-x）→ 跳过继续往后找
            i = j;
            continue;
        }
        j += 1;
        skip_html_space(bytes, &mut j);
        if j >= bytes.len() {
            break;
        }
        let quote = bytes[j];
        if quote != b'"' && quote != b'\'' {
            // 不是引号包起来的值（畸形片段）→ 跳过这一段继续往后找
            i = j;
            continue;
        }
        j += 1;
        let start = j;
        while j < bytes.len() && bytes[j] != quote {
            j += 1;
        }
        // start 紧跟在 ASCII 引号后、j 落在 ASCII 引号上，都是合法 UTF-8 边界
        let v = &html[start..j];
        if !v.is_empty() && !out.iter().any(|x| x == v) {
            out.push(v.to_string());
        }
        i = j.saturating_add(1);
    }
}

/// 保存成功后清理不再被引用的孤儿图，避免磁盘无限增长。
///
/// 两个刻意保守的地方：
///   1) 只删修改时间早于 24 小时的文件 —— 撤销/重做时图片常常是「刚删又恢复」，
///      立刻删会把用户正要恢复的图打掉；
///   2) 读不出修改时间就跳过 —— 宁可有残留，也不误删。
fn prune_unused_images(notes: &[Note]) {
    let dir = images_dir();
    let rd = match fs::read_dir(&dir) {
        Ok(r) => r,
        Err(_) => return, // 还没有 images 目录 = 没图可清
    };
    let mut used: Vec<String> = Vec::new();
    for note in notes {
        collect_used_image_ids(&note.content, &mut used);
    }
    let now = std::time::SystemTime::now();
    let min_age = std::time::Duration::from_secs(24 * 60 * 60);
    for e in rd.flatten() {
        if !e.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if used.iter().any(|u| u == &name) {
            continue;
        }
        let modified = match e.metadata().and_then(|m| m.modified()) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let age = match now.duration_since(modified) {
            Ok(d) => d,
            Err(_) => continue, // 修改时间在未来（系统时钟被调过）→ 不碰
        };
        if age < min_age {
            continue;
        }
        let _ = fs::remove_file(e.path()); // 单张删除失败不影响其它
    }
}

/// 切换数据目录时把图片一起搬过去。
/// 与 notes.json / refblocks.json 的搬移语义保持一致：只复制、不删源文件
/// （旧目录仍是一份完整备份）；目标已有同名文件就跳过 —— 同名 = 同 id = 同内容。
/// 失败不报错：笔记已经搬好了，图片搬不动不该让整个切换回滚。
fn copy_images_dir(src_root: &Path, dst_root: &Path) {
    let src = src_root.join("images");
    let rd = match fs::read_dir(&src) {
        Ok(r) => r,
        Err(_) => return,
    };
    let dst = dst_root.join("images");
    if fs::create_dir_all(&dst).is_err() {
        return;
    }
    for e in rd.flatten() {
        if !e.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let target = dst.join(e.file_name());
        if target.exists() {
            continue;
        }
        let _ = fs::copy(e.path(), &target);
    }
}

// ============ 窗口控制（前端通过 invoke 调用） ============

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn toggle_maximize(window: tauri::WebviewWindow) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn close_window(window: tauri::WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
fn get_pinned(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_always_on_top().ok())
        .unwrap_or(false)
}

/// 置顶切换（对应 C++ 版 SetWindowPos TOPMOST/NOTOPMOST；不持久化）
#[tauri::command]
fn set_pinned(app: AppHandle, pinned: bool) -> bool {
    if let Some(w) = app.get_webview_window("main") {
        if w.set_always_on_top(pinned).is_ok() {
            return w.is_always_on_top().unwrap_or(pinned);
        }
    }
    pinned
}

// WebView2 用户数据目录：**所有副本共用一个**，由 tauri.conf.json 的 identifier 决定 ——
//   %LOCALAPPDATA%\com.microprompt.v4\EBWebView
// 这里曾经想按 exe 路径生成 `webview-<hash>` 目录做隔离（好让便携版与安装版同时打开），
// 但实测**不生效**：2026-10-17 全盘搜索 `%LOCALAPPDATA%` 下从未出现过 `webview-*` 目录，
// 而注入 localStorage 的登录态在 便携版 / release / 安装版 之间是共享的（都落在那一个目录里）。
// 于是删掉那段死代码，改为把事实写进 README 与设计规范：
//   · 登录态、界面偏好是各副本共享的；
//   · 不要同时开两个副本（共用同一用户数据目录，第二个会报 ERROR_INVALID_STATE 起不来）。
// 以后真要做隔离，先查清 Tauri 2 运行期改 WindowConfig::data_directory 为什么被忽略。

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            load_data,
            save_data,
            save_image,
            read_image,
            export_image,
            get_image_export_dir,
            minimize_window,
            toggle_maximize,
            close_window,
            get_pinned,
            set_pinned,
            get_data_dir,
            get_default_data_dir,
            get_app_root,
            get_storage_info,
            open_folder,
            list_dirs,
            list_drives,
            get_quick_places,
            create_folder,
            switch_data_dir,
            reset_data_dir,
            export_notes,
            get_update_info,
            save_update_file,
            apply_update
        ])
        .run(context)
        .expect("error while running tauri application");
}
