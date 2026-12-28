#![allow(non_snake_case, dead_code)]

use std::ffi::c_void;

pub type HWND = isize;

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct POINT {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct RECT {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
struct MONITORINFO {
    cbSize: u32,
    rcMonitor: RECT,
    rcWork: RECT,
    dwFlags: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct RectI {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl RectI {
    pub fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        RectI { x, y, w, h }
    }
    pub fn right(&self) -> i32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> i32 {
        self.y + self.h
    }
    pub fn inflate(&self, d: i32) -> RectI {
        RectI { x: self.x - d, y: self.y - d, w: self.w + d * 2, h: self.h + d * 2 }
    }
    pub fn contains(&self, p: POINT) -> bool {
        p.x >= self.x && p.x <= self.right() && p.y >= self.y && p.y <= self.bottom()
    }
}

pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOZORDER: u32 = 0x0004;
pub const SWP_NOACTIVATE: u32 = 0x0010;

pub const WDA_NONE: u32 = 0x0000;
pub const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0011;

pub const VK_LBUTTON: i32 = 0x01;
pub const MONITOR_DEFAULTTONEAREST: u32 = 2;
pub const SW_SHOWNOACTIVATE: i32 = 4;

pub const CF_UNICODETEXT: u32 = 13;
pub const GMEM_MOVEABLE: u32 = 0x0002;

#[link(name = "user32")]
extern "system" {
    pub fn SetWindowPos(hWnd: HWND, hWndInsertAfter: HWND, X: i32, Y: i32, cx: i32, cy: i32, uFlags: u32) -> i32;
    pub fn GetWindowRect(hWnd: HWND, lpRect: *mut RECT) -> i32;
    pub fn GetCursorPos(lpPoint: *mut POINT) -> i32;
    pub fn GetAsyncKeyState(vKey: i32) -> i16;
    pub fn MonitorFromPoint(pt: POINT, dwFlags: u32) -> isize;
    pub fn GetMonitorInfoW(hMonitor: isize, lpmi: *mut MONITORINFO) -> i32;
    pub fn SetWindowDisplayAffinity(hWnd: HWND, dwAffinity: u32) -> i32;
    pub fn OpenClipboard(hWndNewOwner: HWND) -> i32;
    pub fn EmptyClipboard() -> i32;
    pub fn CloseClipboard() -> i32;
    pub fn SetClipboardData(uFormat: u32, hMem: isize) -> isize;
    pub fn ShowWindow(hWnd: HWND, nCmdShow: i32) -> i32;
    pub fn IsWindowVisible(hWnd: HWND) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    pub fn GlobalAlloc(uFlags: u32, dwBytes: usize) -> isize;
    pub fn GlobalLock(hMem: isize) -> *mut c_void;
    pub fn GlobalUnlock(hMem: isize) -> i32;
    pub fn GlobalFree(hMem: isize) -> isize;
}

#[link(name = "shell32")]
extern "system" {
    pub fn ShellExecuteW(
        hwnd: HWND,
        lpOperation: *const u16,
        lpFile: *const u16,
        lpParameters: *const u16,
        lpDirectory: *const u16,
        nShowCmd: i32,
    ) -> isize;
}

pub fn cursor() -> POINT {
    let mut p = POINT::default();
    unsafe {
        GetCursorPos(&mut p);
    }
    p
}

pub fn left_button_down() -> bool {
    unsafe { (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) != 0 }
}

pub fn work_area_for_point(x: i32, y: i32) -> RectI {
    unsafe {
        let mon = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut mi) != 0 {
            let w = mi.rcWork;
            return RectI::new(w.left, w.top, w.right - w.left, w.bottom - w.top);
        }
    }
    RectI::new(0, 0, 1920, 1040)
}

pub fn work_area_for_rect(r: RectI) -> RectI {
    work_area_for_point(r.x + r.w / 2, r.y + r.h / 2)
}

pub fn window_rect(hwnd: HWND) -> Option<RectI> {
    if hwnd == 0 {
        return None;
    }
    let mut r = RECT::default();
    unsafe {
        if GetWindowRect(hwnd, &mut r) == 0 {
            return None;
        }
    }
    Some(RectI::new(r.left, r.top, r.right - r.left, r.bottom - r.top))
}

pub fn set_bounds(hwnd: HWND, r: RectI) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        SetWindowPos(
            hwnd,
            0,
            r.x,
            r.y,
            r.w.max(1),
            r.h.max(1),
            SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
}

pub fn set_content_protection(hwnd: HWND, enabled: bool) {
    if hwnd == 0 {
        return;
    }
    unsafe {
        SetWindowDisplayAffinity(hwnd, if enabled { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE });
    }
}

pub fn show_no_activate(hwnd: HWND) {
    if hwnd != 0 {
        unsafe {
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }
}

fn to_wide(s: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut v: Vec<u16> = std::ffi::OsStr::new(s).encode_wide().collect();
    v.push(0);
    v
}

/// ShellExecuteW wrapper for opening http/https/mailto URLs or folders with the system shell.
pub fn shell_open(target: &str, params: Option<&str>) -> bool {
    let op = to_wide("open");
    let file = to_wide(target);
    let par = params.map(to_wide);
    unsafe {
        let r = ShellExecuteW(
            0,
            op.as_ptr(),
            file.as_ptr(),
            par.as_ref().map(|v| v.as_ptr()).unwrap_or(std::ptr::null()),
            std::ptr::null(),
            1,
        );
        r > 32
    }
}

pub fn set_clipboard_text(text: &str) -> bool {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = wide.len() * 2;
    unsafe {
        if OpenClipboard(0) == 0 {
            return false;
        }
        EmptyClipboard();
        let h = GlobalAlloc(GMEM_MOVEABLE, bytes);
        if h == 0 {
            CloseClipboard();
            return false;
        }
        let p = GlobalLock(h) as *mut u16;
        if p.is_null() {
            GlobalFree(h);
            CloseClipboard();
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), p, wide.len());
        GlobalUnlock(h);
        let ok = SetClipboardData(CF_UNICODETEXT, h) != 0;
        if !ok {
            GlobalFree(h);
        }
        CloseClipboard();
        ok
    }
}
