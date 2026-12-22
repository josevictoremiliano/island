#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account_usage;
mod agent_presence;
mod calendar;
mod claude;
mod clipboard;
mod codex;
mod codex_reply;
mod codex_activity;
mod codex_lifecycle;
mod codex_usage;
mod config;
mod focus;
mod core;
mod hover;
mod links;
mod lyrics;
mod media;
mod net;
mod permissions;
mod server;
mod shelf;
mod system;
mod updater;
mod volume;
mod weather;

use std::{path::Path, sync::Arc};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::ShortcutState;

use crate::{
    config::Config,
    core::{Core, Rect, Snapshot},
};

const ISLAND_W: f64 = 760.0; // room for the widest island (4 own apps) plus the ears
const ISLAND_H: f64 = 560.0;
// every webview of the app must get the same arguments (WebView2 shares one environment)
const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

pub fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

// ---------- windows ----------

/// The screen chosen in Settings (by name), or the main one.
fn island_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let name = app.try_state::<Arc<Core>>().map(|c| c.cfg().monitor).unwrap_or_default();
    if !name.is_empty() {
        if let Some(m) = app.available_monitors().ok().and_then(|list| list.into_iter().find(|m| m.name().map_or(false, |n| *n == name))) {
            return Some(m);
        }
    }
    app.primary_monitor().ok().flatten()
}

/// Centered at the top of the island's screen. In that screen's own pixels: a logical position would be
/// measured with the DPI of the screen the window is on now, and land wrong on a screen with another scale.
fn position_island(win: &WebviewWindow) {
    if let Some(m) = island_monitor(win.app_handle()) {
        let w = (ISLAND_W * m.scale_factor()).round() as i32;
        let (size, pos) = (m.size(), m.position());
        let _ = win.set_position(PhysicalPosition::new(pos.x + (size.width as i32 - w) / 2, pos.y));
    }
}

#[derive(serde::Serialize)]
struct MonitorInfo {
    name: String,
    primary: bool,
    width: u32,
    height: u32,
}

#[tauri::command]
fn list_monitors(app: AppHandle) -> Vec<MonitorInfo> {
    let primary = app.primary_monitor().ok().flatten().and_then(|m| m.name().cloned());
    app.available_monitors()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| {
            let name = m.name()?.clone();
            Some(MonitorInfo { primary: primary.as_ref() == Some(&name), width: m.size().width, height: m.size().height, name })
        })
        .collect()
}

fn create_island(app: &AppHandle) -> tauri::Result<()> {
    // Created visible and already in place: Tauri installs its file drop receiver while the webview is created,
    // and a window created hidden ended up without it (dropped files went to the webview and never reached the tray).
    let (x, y) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let scale = m.scale_factor();
            let (size, pos) = (m.size(), m.position());
            (pos.x as f64 / scale + (size.width as f64 / scale - ISLAND_W) / 2.0, pos.y as f64 / scale)
        })
        .unwrap_or((0.0, 0.0));
    let win = WebviewWindowBuilder::new(app, "island", WebviewUrl::App("island.html".into()))
        .title("Ilha")
        .inner_size(ISLAND_W, ISLAND_H)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .visible(true)
        .additional_browser_args(BROWSER_ARGS)
        .build()?;
    let _ = win.set_ignore_cursor_events(true);
    position_island(&win);
    // files dropped on the island go into the file tray
    let handle = app.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::DragDrop(drop) = event {
            let enabled = handle.state::<Arc<Core>>().cfg().apps.shelf;
            match drop {
                tauri::DragDropEvent::Enter { .. } if enabled => {
                    let _ = handle.emit_to("island", "dragging", true);
                }
                tauri::DragDropEvent::Leave => {
                    let _ = handle.emit_to("island", "dragging", false);
                }
                tauri::DragDropEvent::Drop { paths, .. } => {
                    let _ = handle.emit_to("island", "dragging", false);
                    if enabled {
                        shelf::add(&handle, paths);
                    }
                }
                _ => {}
            }
        }
    });
    win.show()?;
    Ok(())
}

pub fn open_settings(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Ilha · Configurações")
        .inner_size(1120.0, 780.0)
        .min_inner_size(880.0, 600.0)
        .theme(Some(tauri::Theme::Dark))
        .center()
        .additional_browser_args(BROWSER_ARGS)
        .build();
}

fn toggle_island(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("island") {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            position_island(&win);
            let _ = win.show();
        }
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "settings", "Configurações", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Mostrar / ocultar a ilha", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Sair da Ilha", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&settings, &toggle, &separator, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Ilha")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "settings" => open_settings(app),
            "toggle" => toggle_island(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                open_settings(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

// ---------- commands ----------

type Shared<'a> = State<'a, Arc<Core>>;

/// Commands that change settings, install hooks, run programs or quit answer only the Settings window.
/// The island shows text from outside (calendar invites, song titles, window titles): if any of it ever
/// slipped through as code, it still could not reach these.
fn settings_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "settings" { Ok(()) } else { Err("Só a janela de Configurações pode fazer isso.".into()) }
}

#[tauri::command]
fn get_state(core: Shared) -> Snapshot {
    core.snapshot()
}

#[tauri::command]
fn save_config(window: WebviewWindow, app: AppHandle, core: Shared, cfg: Config) -> Result<Snapshot, String> {
    settings_only(&window)?;
    let monitor_before = core.cfg().monitor;
    core.save_config(cfg)?;
    if core.cfg().monitor != monitor_before {
        if let Some(win) = app.get_webview_window("island") {
            position_island(&win);
        }
    }
    Ok(core.snapshot())
}

#[tauri::command]
fn set_claude(window: WebviewWindow, core: Shared, on: bool) -> Result<Snapshot, String> {
    settings_only(&window)?;
    core.set_claude(on)?;
    Ok(core.snapshot())
}

#[tauri::command]
fn decide(core: Shared, session_id: String, request_id: u64, behavior: String) -> Result<(), String> {
    core.decide(&session_id, request_id, &behavior)
}

#[tauri::command]
async fn send_reply(window: WebviewWindow, core: Shared<'_>, session_id: String, message_id: String, reply_to: String, text: String) -> Result<codex_reply::Receipt, String> {
    if window.label() != "island" { return Err("Envie a mensagem pela Ilha.".into()); }
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || core.send_reply(&session_id, &message_id, &reply_to, &text))
        .await.map_err(|_| "Não consegui confirmar o envio. Confira a conversa no Codex.".to_string())?
}

#[tauri::command]
fn acquire_keyboard(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "island" { return Err("Comando disponível somente na Ilha.".into()); }
    if let Ok(hwnd) = window.hwnd() { focus::remember_foreground_unless(hwnd.0 as isize); }
    window.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
fn dismiss(core: Shared, session_id: String) {
    core.dismiss(&session_id)
}

#[tauri::command]
fn clear_history(window: WebviewWindow, core: Shared) {
    if settings_only(&window).is_err() {
        return;
    }
    core.clear_history()
}

#[tauri::command]
fn set_hit_rects(core: Shared, rects: Vec<Rect>) {
    *core.hit.lock().unwrap() = rects;
}

/// A notice from the island itself (timer done, back to focus) or a test from Settings.
#[tauri::command]
fn notice(core: Shared, id: String, title: String, body: String) {
    core.notice(&id, &title, &body)
}

#[tauri::command]
fn get_note(core: Shared) -> String {
    std::fs::read_to_string(core.note_path()).unwrap_or_default()
}

#[tauri::command]
fn set_note(core: Shared, text: String) {
    let _ = write_atomic(&core.note_path(), &text);
}

/// All notes, as the island's own JSON ("" before the first save: the island then starts from note.txt).
#[tauri::command]
fn get_notes(core: Shared) -> String {
    std::fs::read_to_string(core.note_path().with_file_name("notes.json")).unwrap_or_default()
}

#[tauri::command]
fn set_notes(core: Shared, json: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string())?;
    write_atomic(&core.note_path().with_file_name("notes.json"), &json).map_err(|e| e.to_string())
}

#[tauri::command]
fn notify(core: Shared, title: String, body: String) {
    core.notify(&title, &body)
}

#[tauri::command]
fn test_notify(app: AppHandle, core: Shared) {
    core.notify("Ilha: teste", "É assim que a ilha avisa quando o Claude Code termina.");
    let _ = app.emit_to("island", "chime", "done");
    let _ = app.emit_to("island", "test", ());
}

// must be async: creating a window from a sync command deadlocks WebView2 on Windows (blank white window)
#[tauri::command]
async fn open_settings_cmd(app: AppHandle) {
    open_settings(&app)
}

#[tauri::command]
async fn media_control(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || media::control(&action))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_media() -> Option<media::Media> {
    media::current()
}

#[tauri::command]
fn get_sys() -> Option<system::Sys> {
    system::current()
}

#[tauri::command]
fn set_codex(window: WebviewWindow, core: Shared, on: bool) -> Result<Snapshot, String> {
    settings_only(&window)?;
    core.set_codex(on)?;
    Ok(core.snapshot())
}

// ---- clipboard ----
#[tauri::command]
fn get_clips() -> Vec<clipboard::Clip> {
    clipboard::list()
}

#[tauri::command]
fn clip_copy(app: AppHandle, id: u64) -> Result<(), String> {
    clipboard::copy(&app, id)
}

#[tauri::command]
fn clip_remove(app: AppHandle, id: Option<u64>) {
    clipboard::remove(&app, id)
}

// ---- file tray ----
#[tauri::command]
fn get_shelf() -> Vec<shelf::ShelfItem> {
    shelf::list()
}

#[tauri::command]
fn shelf_remove(app: AppHandle, id: Option<String>) {
    shelf::remove(&app, id.as_deref())
}

#[tauri::command]
fn shelf_open(id: String) -> Result<(), String> {
    shelf::open(&id)
}

#[tauri::command]
fn shelf_reveal(id: String) -> Result<(), String> {
    shelf::reveal(&id)
}

/// Drag files out of the island into another app. Sync on purpose: Windows' drag and drop must run on the main thread.
#[tauri::command]
fn shelf_drag(window: tauri::Window, ids: Vec<String>) -> Result<(), String> {
    let paths = shelf::paths(&ids);
    if paths.is_empty() {
        return Err("Esse arquivo não existe mais nesse lugar.".into());
    }
    let icon = include_bytes!("../icons/64x64.png").to_vec();
    drag::start_drag(&window, drag::DragItem::Files(paths), drag::Image::Raw(icon), |_, _| {}, drag::Options::default())
        .map_err(|e| e.to_string())
}

// ---- Wi‑Fi and Bluetooth ----
#[tauri::command]
fn get_net() -> Option<net::Net> {
    net::current()
}

#[tauri::command]
async fn net_set(kind: String, on: bool) -> Result<(), String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let r = net::set(&kind, on);
        if r.is_err() {
            net::open_settings(&kind);
        }
        r
    })
    .await
    .map_err(|e| e.to_string())?;
    result
}

#[tauri::command]
fn net_settings(which: String) {
    net::open_settings(&which)
}

// ---- your own sites and programs ----
#[tauri::command]
fn open_link(window: WebviewWindow, core: Shared, target: String) -> Result<(), String> {
    // the island opens only the sites and programs you added in Settings
    if window.label() != "settings" {
        let t = links::normalize(&target);
        if !core.cfg().links.iter().any(|l| links::normalize(&l.target) == t) {
            return Err("Esse link não está nos seus apps.".into());
        }
    }
    links::open(&target)
}

#[tauri::command]
async fn link_icon(target: String) -> Option<String> {
    links::icon(&target).await
}

#[tauri::command]
async fn pick_program(window: WebviewWindow, app: AppHandle) -> Option<String> {
    settings_only(&window).ok()?;
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Escolha um programa")
            .add_filter("Programas e atalhos", &["exe", "lnk", "bat", "cmd", "url"])
            .blocking_pick_file()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

// ---- focus guard ----
#[tauri::command]
fn focus_timer(running: bool) {
    focus::TIMER_RUNNING.store(running, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
fn focus_snooze(minutes: i64) {
    focus::snooze(minutes)
}

#[tauri::command]
fn focus_leave() {
    focus::leave()
}

// ---- lyrics and calendar ----
#[tauri::command]
fn get_lyrics() -> Option<lyrics::Lyrics> {
    lyrics::current()
}

#[tauri::command]
fn get_calendar() -> Option<calendar::Calendar> {
    calendar::current()
}

// ---- updates ----
#[tauri::command]
fn update_get() -> updater::UpdateState {
    updater::current()
}

#[tauri::command]
fn update_check(app: AppHandle, core: Shared) {
    let core = core.inner().clone();
    tauri::async_runtime::spawn(updater::check(app, core, true));
}

#[tauri::command]
async fn update_install(window: WebviewWindow, app: AppHandle, core: Shared<'_>) -> Result<(), String> {
    settings_only(&window)?;
    let core = core.inner().clone();
    tauri::async_runtime::spawn_blocking(move || updater::install(&app, &core)).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn get_weather() -> Option<weather::Weather> {
    weather::current()
}

#[tauri::command]
fn weather_refresh() {
    weather::NOW.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// The island is done typing (quick note): the keyboard goes back to the window you were in.
#[tauri::command]
fn release_keyboard() {
    focus::restore_foreground();
}

#[tauri::command]
fn calendar_open(id: String) -> Result<(), String> {
    calendar::open(&id)
}

#[tauri::command]
fn calendar_refresh() {
    calendar::NOW.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
fn quit(window: WebviewWindow, app: AppHandle) {
    if settings_only(&window).is_err() {
        return;
    }
    app.exit(0)
}

fn main() {
    if std::env::args().any(|a| a == "--probe-agents") {
        println!("{}", serde_json::to_string(&agent_presence::read()).unwrap_or_default());
        return;
    }
    if std::env::args().any(|a| a == "--probe") {
        println!("MÚSICA:\n{}\n\nSISTEMA:\n{}\n\nREDE:\n{}\n\nCODEX: encontrado={} conectado={}\n\nUSO DA CONTA:\n{}\n\nUSO DO CODEX:\n{}", media::probe(), system::probe(), net::probe(), codex::found(), codex::is_installed(), account_usage::probe(), codex_usage::probe());
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_settings(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let action = app.try_state::<Arc<Core>>().and_then(|core| core.shortcut_action(shortcut));
                    match action {
                        Some("toggle") | None => {
                            let _ = app.emit_to("island", "toggle", ());
                        }
                        Some(action) => {
                            // the quick note needs the keyboard: take it, and give it back with release_keyboard
                            if action == "note" {
                                if let Some(win) = app.get_webview_window("island") {
                                    focus::remember_foreground();
                                    let _ = win.set_focus();
                                }
                            }
                            let _ = app.emit_to("island", "key", action);
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data)?;
            shelf::init(&data);
            let (core, first_run) = Core::new(handle.clone(), data);
            let core = Arc::new(core);
            app.manage(core.clone());
            create_island(&handle)?;
            build_tray(&handle)?;
            core.apply_shortcut();
            server::spawn(core.clone());
            hover::spawn(handle.clone(), core.clone());
            media::spawn(handle.clone());
            system::spawn(handle.clone(), core.clone());
            clipboard::spawn(handle.clone(), core.clone());
            net::spawn(handle.clone());
            account_usage::spawn(core.clone());
            codex_usage::spawn(core.clone());
            codex_lifecycle::spawn(core.clone());
            agent_presence::spawn(core.clone());
            focus::spawn(handle.clone(), core.clone());
            lyrics::spawn(handle.clone(), core.clone());
            calendar::spawn(handle.clone(), core.clone());
            volume::spawn(handle.clone(), core.clone());
            weather::spawn(handle.clone(), core.clone());
            updater::spawn(handle.clone(), core.clone());
            if first_run {
                open_settings(&handle);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            save_config,
            set_claude,
            decide,
            send_reply,
            acquire_keyboard,
            dismiss,
            clear_history,
            set_hit_rects,
            notice,
            get_note,
            set_note,
            get_notes,
            set_notes,
            notify,
            test_notify,
            open_settings_cmd,
            media_control,
            get_media,
            get_sys,
            set_codex,
            get_clips,
            clip_copy,
            clip_remove,
            get_shelf,
            shelf_remove,
            shelf_open,
            shelf_reveal,
            shelf_drag,
            get_net,
            net_set,
            net_settings,
            open_link,
            link_icon,
            pick_program,
            focus_timer,
            focus_snooze,
            focus_leave,
            get_lyrics,
            get_calendar,
            calendar_refresh,
            calendar_open,
            release_keyboard,
            list_monitors,
            get_weather,
            update_get,
            update_check,
            update_install,
            weather_refresh,
            quit
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar a Ilha");
}
