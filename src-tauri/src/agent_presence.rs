//! Visible desktop windows, including minimized ones. Background helpers and
//! tray-only processes do not keep an agent's usage row visible.
use serde::Serialize;
use std::{collections::HashMap, sync::Arc, time::Duration};
use windows::{
    core::{BOOL, PWSTR},
    Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible},
    },
};

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AgentPresence {
    pub codex: bool,
    pub claude: bool,
}

fn agent(path: &str) -> Option<&'static str> {
    let path = path.replace('/', "\\").to_ascii_lowercase();
    match path.rsplit('\\').next().unwrap_or("") {
        "claude.exe" => Some("claude"),
        "codex.exe" => Some("codex"),
        "chatgpt.exe" if path.contains("\\openai.codex_") => Some("codex"),
        _ => None,
    }
}

#[derive(Default)]
struct Scan {
    presence: AgentPresence,
    processes: HashMap<u32, Option<&'static str>>,
}

unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() { return BOOL(1); }
    let scan = &mut *(data.0 as *mut Scan);
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    let which = scan.processes.entry(pid).or_insert_with(|| {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut path = [0u16; 2048];
        let mut len = path.len() as u32;
        let result = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        result.ok()?;
        agent(&String::from_utf16_lossy(&path[..len as usize]))
    });
    match which {
        Some("codex") => scan.presence.codex = true,
        Some("claude") => scan.presence.claude = true,
        _ => {}
    }
    BOOL(1)
}

pub fn read() -> Option<AgentPresence> {
    let mut scan = Scan::default();
    unsafe { EnumWindows(Some(visit), LPARAM(&mut scan as *mut Scan as isize)).ok()?; }
    Some(scan.presence)
}

pub fn spawn(core: Arc<crate::core::Core>) {
    std::thread::spawn(move || loop {
        if let Some(presence) = read() { core.set_agent_presence(presence); }
        std::thread::sleep(Duration::from_secs(2));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_desktop_apps_without_counting_helpers_or_regular_chatgpt() {
        assert_eq!(agent(r"C:\Program Files\WindowsApps\OpenAI.Codex_26.0\app\ChatGPT.exe"), Some("codex"));
        assert_eq!(agent(r"C:\Apps\Claude\Claude.exe"), Some("claude"));
        assert_eq!(agent(r"C:\Apps\Codex\Codex.exe"), Some("codex"));
        assert_eq!(agent(r"C:\Apps\ChatGPT\ChatGPT.exe"), None);
        assert_eq!(agent(r"C:\Apps\Codex\codex-code-mode-host.exe"), None);
        assert_eq!(agent(r"C:\Windows\explorer.exe"), None);
    }
}
