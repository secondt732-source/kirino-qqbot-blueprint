use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, Size, WebviewWindow};

const PET_WIDTH: f64 = 380.0;
const PET_HEIGHT: f64 = 560.0;
const ROOM_WIDTH: f64 = 1200.0;
const ROOM_HEIGHT: f64 = 760.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPetConfig {
    #[serde(default = "default_server_url")]
    pub server_url: String,
    #[serde(default = "default_window_layer")]
    pub window_layer: String,
    #[serde(default)]
    pub byok_enabled: bool,
    #[serde(default = "default_preset")]
    pub byok_preset: String,
    #[serde(default)]
    pub byok_base_url: String,
    #[serde(default)]
    pub byok_api_key: String,
    #[serde(default)]
    pub byok_model: String,
    #[serde(default)]
    pub byok_vision_model: String,
}

fn default_server_url() -> String {
    option_env!("KIRINO_PET_DEFAULT_URL")
        .unwrap_or("")
        .trim()
        .trim_end_matches('/')
        .to_string()
}

fn default_window_layer() -> String {
    "top".to_string()
}

fn default_preset() -> String {
    "deepseek".to_string()
}

impl Default for LocalPetConfig {
    fn default() -> Self {
        Self {
            server_url: default_server_url(),
            window_layer: default_window_layer(),
            byok_enabled: false,
            byok_preset: default_preset(),
            byok_base_url: "https://api.deepseek.com/v1".to_string(),
            byok_api_key: String::new(),
            byok_model: "deepseek-chat".to_string(),
            byok_vision_model: String::new(),
        }
    }
}

#[derive(Default)]
struct PetRuntimeState {
    pet_mode: bool,
    click_through_enabled: bool,
    ignoring_cursor: bool,
}

struct SharedState {
    config_path: PathBuf,
    config: Mutex<LocalPetConfig>,
    runtime: Arc<Mutex<PetRuntimeState>>,
    last_vision_at: Mutex<Option<Instant>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicPetConfig {
    server_url: String,
    window_layer: String,
    byok_enabled: bool,
    byok_preset: String,
    byok_base_url: String,
    has_api_key: bool,
    byok_model: String,
    byok_vision_model: String,
}

impl From<&LocalPetConfig> for PublicPetConfig {
    fn from(c: &LocalPetConfig) -> Self {
        Self {
            server_url: c.server_url.clone(),
            window_layer: normalize_window_layer(&c.window_layer).to_string(),
            byok_enabled: c.byok_enabled,
            byok_preset: c.byok_preset.clone(),
            byok_base_url: c.byok_base_url.clone(),
            has_api_key: !c.byok_api_key.trim().is_empty(),
            byok_model: c.byok_model.clone(),
            byok_vision_model: c.byok_vision_model.clone(),
        }
    }
}

fn normalize_window_layer(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "bottom" => "bottom",
        "normal" => "normal",
        _ => "top",
    }
}

fn apply_window_layer(window: &WebviewWindow, layer: &str) {
    match normalize_window_layer(layer) {
        "bottom" => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(true);
        }
        "normal" => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(false);
        }
        _ => {
            let _ = window.set_always_on_bottom(false);
            let _ = window.set_always_on_top(true);
        }
    }
}

fn config_file_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("kirino-pet"));
    let _ = fs::create_dir_all(&dir);
    dir.join("kirino-pet-config.json")
}

fn read_config_from_disk(path: &PathBuf) -> LocalPetConfig {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<LocalPetConfig>(&raw) {
            return parsed;
        }
    }
    LocalPetConfig::default()
}

fn write_config_to_disk(path: &PathBuf, cfg: &LocalPetConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| format!("配置序列化失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    {
        use std::io::Write;
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|e| format!("写入本地配置失败: {e}"))?;
        f.write_all(body.as_bytes()).map_err(|e| format!("写入本地配置失败: {e}"))?;
    }
    fs::rename(&tmp, path).map_err(|e| format!("保存本地配置失败: {e}"))?;
    Ok(())
}

fn is_localhost_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    matches!(
        parsed.host_str().map(|h| h.to_lowercase()).as_deref(),
        Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1")
    )
}

fn normalize_chat_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_lowercase();
    if lower.ends_with("/chat/completions") {
        trimmed.to_string()
    } else if lower.ends_with("/v1") {
        format!("{trimmed}/chat/completions")
    } else {
        format!("{trimmed}/v1/chat/completions")
    }
}

fn place_window_bottom_right(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let size = monitor.size();
        let pos = monitor.position();
        let scale = monitor.scale_factor();
        let win_w = (PET_WIDTH * scale) as i32;
        let win_h = (PET_HEIGHT * scale) as i32;
        let margin = (24.0 * scale) as i32;
        let x = pos.x + size.width as i32 - win_w - margin;
        let y = pos.y + size.height as i32 - win_h - (64.0 * scale) as i32;
        let _ = window.set_position(PhysicalPosition::new(x.max(pos.x), y.max(pos.y)));
    }
}

fn apply_window_mode(app: &AppHandle, state: &SharedState, pet_mode: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不存在".to_string())?;

    {
        let mut rt = state.runtime.lock().map_err(|_| "状态锁异常")?;
        rt.pet_mode = pet_mode;
        if !pet_mode {
            rt.ignoring_cursor = false;
        }
    }

    let layer = state
        .config
        .lock()
        .map(|c| normalize_window_layer(&c.window_layer).to_string())
        .unwrap_or_else(|_| "top".to_string());

    if pet_mode {
        let _ = window.set_ignore_cursor_events(false);
        let _ = window.set_decorations(false);
        let _ = window.set_shadow(false);
        apply_window_layer(&window, &layer);
        let _ = window.set_size(Size::Logical(LogicalSize::new(PET_WIDTH, PET_HEIGHT)));
        place_window_bottom_right(&window);
        let _ = window.eval("window.__kirinoPetBridge?.setPetMode?.('pet')");
    } else {
        let _ = window.set_ignore_cursor_events(false);
        let _ = window.set_always_on_top(false);
        let _ = window.set_always_on_bottom(false);
        let _ = window.set_decorations(true);
        let _ = window.set_shadow(true);
        let _ = window.set_size(Size::Logical(LogicalSize::new(ROOM_WIDTH, ROOM_HEIGHT)));
        let _ = window.center();
        let _ = window.eval("window.__kirinoPetBridge?.setPetMode?.('room')");
    }
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

#[cfg(target_os = "macos")]
fn capture_screen_jpeg_base64() -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let private_dir = std::env::temp_dir().join(format!("kirino-cap-{}-{nonce}", std::process::id()));
    fs::create_dir(&private_dir).map_err(|e| format!("创建临时截图目录失败: {e}"))?;
    let _ = fs::set_permissions(&private_dir, fs::Permissions::from_mode(0o700));
    let tmp = private_dir.join("screen.jpg");
    let status = Command::new("/usr/sbin/screencapture")
        .args(["-x", "-t", "jpg"])
        .arg(&tmp)
        .status()
        .map_err(|e| {
            let _ = fs::remove_dir_all(&private_dir);
            format!("无法调用系统截屏: {e}")
        })?;
    if !status.success() || !tmp.exists() {
        let _ = fs::remove_dir_all(&private_dir);
        return Err("截屏失败：请在系统设置 → 隐私与安全性 → 录屏中允许 Kirino Pet".to_string());
    }
    let _ = Command::new("/usr/bin/sips")
        .args(["-Z", "1280"])
        .arg(&tmp)
        .output();
    let bytes = fs::read(&tmp).map_err(|e| {
        let _ = fs::remove_dir_all(&private_dir);
        format!("读取截图失败: {e}")
    })?;
    let _ = fs::remove_dir_all(&private_dir);
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(target_os = "windows")]
fn capture_screen_jpeg_base64() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let ps_script = r#"
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$g.Dispose()
$maxW = 1280
if ($bmp.Width -gt $maxW) {
  $h = [int]($bmp.Height * ($maxW / $bmp.Width))
  $scaled = New-Object System.Drawing.Bitmap($maxW, $h)
  $sg = [System.Drawing.Graphics]::FromImage($scaled)
  $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $sg.DrawImage($bmp, 0, 0, $maxW, $h)
  $sg.Dispose()
  $bmp.Dispose()
  $bmp = $scaled
}
$ms = New-Object System.IO.MemoryStream
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, 72L)
$bmp.Save($ms, $codec, $ep)
$bmp.Dispose()
[Convert]::ToBase64String($ms.ToArray())
$ms.Dispose()
"#;
    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法调用 Windows 截屏: {e}"))?;
    if !output.status.success() {
        return Err("Windows 截屏失败，请确认当前处于交互桌面会话".to_string());
    }
    let b64 = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if b64.len() < 100 {
        return Err("Windows 截屏返回数据为空".to_string());
    }
    Ok(b64)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn capture_screen_jpeg_base64() -> Result<String, String> {
    Err("当前平台暂不支持一键抓屏".to_string())
}

#[tauri::command]
fn load_local_config(state: tauri::State<SharedState>) -> Result<PublicPetConfig, String> {
    let cfg = state.config.lock().map_err(|_| "配置锁异常")?;
    Ok(PublicPetConfig::from(&*cfg))
}

#[tauri::command]
fn save_local_config(
    patch: Value,
    state: tauri::State<SharedState>,
) -> Result<PublicPetConfig, String> {
    let mut cfg = state.config.lock().map_err(|_| "配置锁异常")?;
    if let Some(v) = patch.get("serverUrl").and_then(|x| x.as_str()) {
        if v.starts_with("http://") || v.starts_with("https://") {
            cfg.server_url = v.trim_end_matches('/').to_string();
        }
    }
    if let Some(v) = patch.get("byokEnabled").and_then(|x| x.as_bool()) {
        cfg.byok_enabled = v;
    }
    if let Some(v) = patch.get("byokPreset").and_then(|x| x.as_str()) {
        cfg.byok_preset = v.to_string();
    }
    let old_host = reqwest::Url::parse(cfg.byok_base_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()));
    let mut new_base_url = cfg.byok_base_url.clone();
    if let Some(v) = patch.get("byokBaseUrl").and_then(|x| x.as_str()) {
        new_base_url = v.trim().to_string();
    }
    let new_host = reqwest::Url::parse(new_base_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()));
    let host_changed = old_host.is_some() && new_host != old_host;
    let supplied_new_key = patch
        .get("byokApiKey")
        .and_then(|x| x.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "__STORED_IN_SHELL__");

    // Prevent cross-host API key exfiltration: changing Base URL host without supplying a new key clears the stored key.
    if host_changed && supplied_new_key.is_none() {
        cfg.byok_api_key.clear();
    }
    cfg.byok_base_url = new_base_url;

    if patch.get("clearApiKey").and_then(|x| x.as_bool()) == Some(true) {
        cfg.byok_api_key.clear();
    } else if let Some(clean) = supplied_new_key {
        cfg.byok_api_key = clean.to_string();
    }
    if let Some(v) = patch.get("byokModel").and_then(|x| x.as_str()) {
        cfg.byok_model = v.trim().to_string();
    }
    if let Some(v) = patch.get("byokVisionModel").and_then(|x| x.as_str()) {
        cfg.byok_vision_model = v.trim().to_string();
    }
    write_config_to_disk(&state.config_path, &cfg)?;
    Ok(PublicPetConfig::from(&*cfg))
}

#[tauri::command]
fn get_pet_state(state: tauri::State<SharedState>) -> Result<Value, String> {
    let rt = state.runtime.lock().map_err(|_| "状态锁异常")?;
    Ok(json!({
        "petMode": rt.pet_mode,
        "clickThroughEnabled": rt.click_through_enabled,
        "ignoringCursor": rt.ignoring_cursor
    }))
}

#[tauri::command]
fn set_pet_mode(
    pet_mode: bool,
    app: AppHandle,
    state: tauri::State<SharedState>,
) -> Result<(), String> {
    apply_window_mode(&app, &state, pet_mode)
}

#[tauri::command]
fn set_window_layer(
    layer: String,
    app: AppHandle,
    state: tauri::State<SharedState>,
) -> Result<String, String> {
    let norm = normalize_window_layer(&layer).to_string();
    {
        let mut cfg = state.config.lock().map_err(|_| "配置锁异常")?;
        cfg.window_layer = norm.clone();
        write_config_to_disk(&state.config_path, &cfg)?;
    }
    if let Some(window) = app.get_webview_window("main") {
        apply_window_layer(&window, &norm);
        let js = format!("window.__kirinoPetBridge?.setWindowLayer?.('{norm}')");
        let _ = window.eval(&js);
    }
    Ok(norm)
}

#[tauri::command]
fn set_click_through(
    ignore: bool,
    window: WebviewWindow,
    state: tauri::State<SharedState>,
) -> Result<(), String> {
    let mut rt = state.runtime.lock().map_err(|_| "状态锁异常")?;
    let effective = rt.pet_mode && rt.click_through_enabled && ignore;
    if rt.ignoring_cursor != effective {
        rt.ignoring_cursor = effective;
        let _ = window.set_ignore_cursor_events(effective);
    }
    Ok(())
}

#[tauri::command]
fn start_window_drag(window: WebviewWindow) -> Result<(), String> {
    let _ = window.set_ignore_cursor_events(false);
    window
        .start_dragging()
        .map_err(|e| format!("无法拖动窗口: {e}"))
}

#[tauri::command]
async fn byok_chat_complete(
    messages: Value,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    state: tauri::State<'_, SharedState>,
) -> Result<String, String> {
    let cfg = state.config.lock().map_err(|_| "配置锁异常")?.clone();
    if !cfg.byok_enabled {
        return Err("尚未开启自带 API 档".to_string());
    }
    let endpoint = normalize_chat_url(&cfg.byok_base_url);
    if endpoint.is_empty() || cfg.byok_model.trim().is_empty() {
        return Err("请先填写有效的 Base URL 和对话模型".to_string());
    }
    if !is_localhost_url(&endpoint) && cfg.byok_api_key.trim().is_empty() {
        return Err("请先填写你自己的 API Key（仅存本机）".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut req = client.post(&endpoint).json(&json!({
        "model": cfg.byok_model.trim(),
        "messages": messages,
        "stream": false,
        "max_tokens": max_tokens.unwrap_or(240),
        "temperature": temperature.unwrap_or(0.85),
    }));
    if !cfg.byok_api_key.trim().is_empty() {
        req = req.bearer_auth(cfg.byok_api_key.trim());
    }

    let res = req.send().await.map_err(|_| "自带 API 网络请求失败，请检查 Base URL 与网络".to_string())?;
    let status = res.status();
    if !status.is_success() {
        return Err(format!("自带 API 返回异常状态 ({})", status.as_u16()));
    }
    let json_val: Value = res.json().await.map_err(|_| "自带 API 响应格式无效".to_string())?;
    let content = json_val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if content.is_empty() {
        return Err("自带 API 没有返回文本内容".to_string());
    }
    Ok(content)
}

#[tauri::command]
async fn byok_vision_roast(
    system_prompt: String,
    user_prompt: String,
    state: tauri::State<'_, SharedState>,
) -> Result<String, String> {
    {
        let mut last = state.last_vision_at.lock().map_err(|_| "状态锁异常")?;
        if let Some(prev) = *last {
            if prev.elapsed() < Duration::from_secs(3) {
                return Err("看屏幕操作太快啦，请等 3 秒后再点一次～".to_string());
            }
        }
        *last = Some(Instant::now());
    }
    let cfg = state.config.lock().map_err(|_| "配置锁异常")?.clone();
    if !cfg.byok_enabled {
        return Err("看屏幕吐槽强制仅在「自带 API / 本机视觉模型」档可用，截图绝不上传云端服务器".to_string());
    }
    let model = if !cfg.byok_vision_model.trim().is_empty() {
        cfg.byok_vision_model.trim().to_string()
    } else if cfg.byok_preset == "ollama" {
        "llava".to_string()
    } else {
        return Err("请先在 API 设置中填写支持图片的视觉模型名称".to_string());
    };
    let endpoint = normalize_chat_url(&cfg.byok_base_url);
    if endpoint.is_empty() {
        return Err("请先填写有效的 Base URL".to_string());
    }
    if !is_localhost_url(&endpoint) && cfg.byok_api_key.trim().is_empty() {
        return Err("请先填写你自己的 API Key（仅存本机）".to_string());
    }

    // Screenshot lives purely in local memory, goes ONLY to user's own vision endpoint, never to cloud server
    let mut b64 = tauri::async_runtime::spawn_blocking(capture_screen_jpeg_base64)
        .await
        .map_err(|_| "截屏线程异常".to_string())??;

    let data_url = format!("data:image/jpeg;base64,{b64}");
    b64.clear();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut req = client.post(&endpoint).json(&json!({
        "model": model,
        "stream": false,
        "max_tokens": 180,
        "temperature": 0.85,
        "messages": [
            { "role": "system", "content": system_prompt },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": user_prompt },
                    { "type": "image_url", "image_url": { "url": data_url } }
                ]
            }
        ]
    }));
    if !cfg.byok_api_key.trim().is_empty() {
        req = req.bearer_auth(cfg.byok_api_key.trim());
    }
    drop(data_url);

    let res = req.send().await.map_err(|_| "视觉模型请求失败，请检查 Base URL 与网络".to_string())?;
    let status = res.status();
    if !status.is_success() {
        return Err(format!("视觉模型返回异常状态 ({})，请确认该模型支持图片输入", status.as_u16()));
    }
    let json_val: Value = res.json().await.map_err(|_| "视觉模型响应格式无效".to_string())?;
    let content = json_val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if content.is_empty() {
        return Err("视觉模型没有返回文本内容".to_string());
    }
    Ok(content)
}

fn start_click_through_poller(app: AppHandle, runtime: Arc<Mutex<PetRuntimeState>>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(80));
        let (pet_mode, enabled) = match runtime.lock() {
            Ok(rt) => (rt.pet_mode, rt.click_through_enabled),
            Err(_) => continue,
        };
        let Some(window) = app.get_webview_window("main") else {
            continue;
        };
        if !pet_mode || !enabled {
            continue;
        }
        if !window.is_visible().unwrap_or(false) {
            continue;
        }
        let Ok(cursor) = window.cursor_position() else {
            continue;
        };
        let Ok(pos) = window.outer_position() else {
            continue;
        };
        let Ok(size) = window.outer_size() else {
            continue;
        };
        let scale = window.scale_factor().unwrap_or(1.0);
        #[cfg(target_os = "macos")]
        let cursor_scale = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor())
            .unwrap_or(scale);
        #[cfg(not(target_os = "macos"))]
        let cursor_scale = scale;

        let cursor_lx = cursor.x / cursor_scale;
        let cursor_ly = cursor.y / cursor_scale;
        let pos_lx = pos.x as f64 / scale;
        let pos_ly = pos.y as f64 / scale;
        let win_w = size.width as f64 / scale;
        let win_h = size.height as f64 / scale;

        let inside = cursor_lx >= pos_lx
            && cursor_ly >= pos_ly
            && cursor_lx <= pos_lx + win_w
            && cursor_ly <= pos_ly + win_h;
        if !inside {
            // Fail-open when cursor leaves the window: OS already routes outside clicks to other apps,
            // and keeping ignore=false guarantees the window is immediately clickable on re-entry
            // (and never gets stuck unclickable if the remote page is still loading or showing login).
            if let Ok(mut rt) = runtime.lock() {
                if rt.ignoring_cursor {
                    rt.ignoring_cursor = false;
                    let _ = window.set_ignore_cursor_events(false);
                }
            }
            continue;
        }
        let rel_x = cursor_lx - pos_lx;
        let rel_y = cursor_ly - pos_ly;
        let js = format!(
            "(() => {{ try {{ const b = window.__kirinoPetBridge; const hit = b ? Boolean(b.isPointInteractive({rel_x:.1}, {rel_y:.1})) : true; window.__TAURI_INTERNALS__?.invoke?.('set_click_through', {{ ignore: !hit }})?.catch?.(() => {{}}); }} catch {{}} }})();"
        );
        let _ = window.eval(&js);
    });
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let cfg_path = config_file_path(&handle);
            let cfg = read_config_from_disk(&cfg_path);
            let runtime = Arc::new(Mutex::new(PetRuntimeState {
                pet_mode: true,
                click_through_enabled: true,
                ignoring_cursor: false,
            }));

            app.manage(SharedState {
                config_path: cfg_path,
                config: Mutex::new(cfg.clone()),
                runtime: runtime.clone(),
                last_vision_at: Mutex::new(None),
            });

            if let Some(win) = app.get_webview_window("main") {
                place_window_bottom_right(&win);
                apply_window_layer(&win, &cfg.window_layer);
                let _ = win.set_ignore_cursor_events(false);
                let _ = win.set_focus();
            }

            // Build native system tray menu
            let toggle_vis = MenuItem::with_id(app, "toggle_visible", "显示 / 隐藏桐乃", true, None::<&str>)?;
            let toggle_mode = MenuItem::with_id(app, "toggle_mode", "切换：桌宠 / 完整房间 v2", true, None::<&str>)?;
            let layer_top = MenuItem::with_id(app, "layer_top", "📌 窗口置顶（浮在最前）", true, None::<&str>)?;
            let layer_normal = MenuItem::with_id(app, "layer_normal", "🪟 窗口普通层级", true, None::<&str>)?;
            let layer_bottom = MenuItem::with_id(app, "layer_bottom", "⬇️ 窗口沉底（贴桌面）", true, None::<&str>)?;
            let screen_roast = MenuItem::with_id(app, "screen_roast", "👀 看看我屏幕（自带 API）", true, None::<&str>)?;
            let open_byok = MenuItem::with_id(app, "open_byok", "⚙️ 桌宠与 API 设置", true, None::<&str>)?;
            let toggle_pass = MenuItem::with_id(app, "toggle_pass", "开关鼠标穿透", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "退出桐乃桌宠", true, None::<&str>)?;

            let menu = Menu::with_items(
                app,
                &[
                    &toggle_vis,
                    &toggle_mode,
                    &layer_top,
                    &layer_normal,
                    &layer_bottom,
                    &screen_roast,
                    &open_byok,
                    &toggle_pass,
                    &sep,
                    &quit,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("kirino-pet-tray")
                .menu(&menu)
                .tooltip("高坂桐乃桌宠")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let state = app.state::<SharedState>();
                    match event.id.as_ref() {
                        "toggle_visible" => {
                            if let Some(win) = app.get_webview_window("main") {
                                if win.is_visible().unwrap_or(false) {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                        }
                        "toggle_mode" => {
                            let next = {
                                state.runtime.lock().map(|rt| !rt.pet_mode).unwrap_or(false)
                            };
                            let _ = apply_window_mode(app, &state, next);
                        }
                        "layer_top" | "layer_normal" | "layer_bottom" => {
                            let norm = match event.id.as_ref() {
                                "layer_bottom" => "bottom",
                                "layer_normal" => "normal",
                                _ => "top",
                            };
                            if let Ok(mut cfg) = state.config.lock() {
                                cfg.window_layer = norm.to_string();
                                let _ = write_config_to_disk(&state.config_path, &cfg);
                            }
                            if let Some(win) = app.get_webview_window("main") {
                                apply_window_layer(&win, norm);
                                let js = format!("window.__kirinoPetBridge?.setWindowLayer?.('{norm}')");
                                let _ = win.eval(&js);
                            }
                        }
                        "screen_roast" => {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.set_ignore_cursor_events(false);
                                let _ = win.eval("window.__kirinoPetBridge?.triggerScreenRoast?.()");
                            }
                        }
                        "open_byok" => {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.set_ignore_cursor_events(false);
                                let _ = win.set_focus();
                                let _ = win.eval("window.__kirinoPetBridge?.openByokSettings?.()");
                            }
                        }
                        "toggle_pass" => {
                            let enabled = if let Ok(mut rt) = state.runtime.lock() {
                                rt.click_through_enabled = !rt.click_through_enabled;
                                if !rt.click_through_enabled {
                                    rt.ignoring_cursor = false;
                                }
                                rt.click_through_enabled
                            } else {
                                true
                            };
                            if !enabled {
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.set_ignore_cursor_events(false);
                                }
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            start_click_through_poller(handle, runtime);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_local_config,
            save_local_config,
            get_pet_state,
            set_pet_mode,
            set_window_layer,
            set_click_through,
            start_window_drag,
            byok_chat_complete,
            byok_vision_roast,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kirino Pet");
}
