//! Native OS-level pointer lock, cursor confinement, and unconditional emergency cursor restore
//! for desktop remote control & 3D/FPS relative-mouse sessions (`docs/08-KUKU-REMOTE-ARCHITECTURE.md` §5.3).
//!
//! Why native OS pointer lock instead of browser `Element.requestPointerLock()` alone:
//! - Browser DOM Pointer Lock requires a transient user activation gesture, shows intrusive
//!   repeated browser toast banners, and swallows `Escape` before the remote session can see it.
//! - Native OS pointer lock (`CoreGraphics` `CGAssociateMouseAndMouseCursorPosition` on macOS,
//!   Win32 `ClipCursor` + `SetCursorPos` on Windows, and Tauri window cursor grab on Linux)
//!   locks at an exact stage anchor `(fix_x_pct, fix_y_pct)`, keeps `CURSOR_HIDDEN` strictly
//!   balanced, and restores the user's original entry cursor position unconditionally on unlock,
//!   focus loss, session disconnect, or window close.

use std::sync::atomic::{AtomicBool, Ordering};

static POINTER_LOCKED: AtomicBool = AtomicBool::new(false);

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn clamp_anchor_pct(pct: f64) -> f64 {
    if pct.is_finite() {
        pct.clamp(0.1, 0.9)
    } else {
        0.5
    }
}

/// Evaluates whether the active Win32 foreground window (or its `GA_ROOT` top-level owner, covering
/// cross-process WebView2 child `HWND`s) still belongs to `my_pid` and is not minimized (`IsIconic`).
#[cfg(any(target_os = "windows", test))]
fn is_win32_foreground_owned_by_us(
    my_pid: u32,
    fg_pid: u32,
    root_pid: u32,
    is_iconic: bool,
) -> bool {
    my_pid != 0 && !is_iconic && (fg_pid == my_pid || root_pid == my_pid)
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn accumulate_macos_relative_delta(
    dx: f64,
    dy: f64,
    scale_factor: f64,
    pointer_speed: f64,
    rem_x: &mut f64,
    rem_y: &mut f64,
) -> Option<(i32, i32)> {
    let eff_scale = if scale_factor.is_finite() {
        scale_factor
    } else {
        2.0
    }
    .clamp(1.0, 3.0);
    let eff_speed = if pointer_speed.is_finite() {
        pointer_speed
    } else {
        1.0
    }
    .clamp(0.1, 20.0);
    let gain = eff_scale * 2.0 * eff_speed;
    if dx.is_finite() {
        *rem_x += dx * gain;
    }
    if dy.is_finite() {
        *rem_y += dy * gain;
    }
    let ix = rem_x.trunc() as i32;
    let iy = rem_y.trunc() as i32;
    *rem_x -= f64::from(ix);
    *rem_y -= f64::from(iy);
    if ix != 0 || iy != 0 {
        Some((ix, iy))
    } else {
        None
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn resolve_macos_relative_buttons(hw_buttons: u8, js_buttons: u8) -> u8 {
    let hw = hw_buttons & 0x1f;
    let js = js_buttons & 0x1f;
    if hw == 0 {
        return 0;
    }
    if hw == 0x01 && js == 0x02 {
        return 0x02;
    }
    hw
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGMainDisplayID() -> u32;
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *const c_void) -> CGPoint;
        fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;
        fn CGAssociateMouseAndMouseCursorPosition(connected: bool) -> i32;
        fn CGDisplayHideCursor(display: u32) -> i32;
        fn CGDisplayShowCursor(display: u32) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    struct MacRelDispatch {
        client: Arc<kuku_remote::KrpRemoteClient>,
        scale_factor: f64,
        pointer_speed: f64,
        rem_x: f64,
        rem_y: f64,
    }

    static CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);
    static SAVED_ENTRY_POS: OnceLock<Mutex<Option<(f64, f64)>>> = OnceLock::new();
    static MAC_REL_DISPATCH: OnceLock<Mutex<Option<MacRelDispatch>>> = OnceLock::new();
    static MAC_REL_MONITOR_ACTIVE: AtomicBool = AtomicBool::new(false);
    static MAC_REL_ACTIVE_BUTTONS: AtomicU8 = AtomicU8::new(0);
    static MAC_REL_HW_BUTTONS: AtomicU8 = AtomicU8::new(0);
    static MAC_REL_LAST_SENT_BUTTONS: AtomicU8 = AtomicU8::new(0);

    fn saved_pos_slot() -> &'static Mutex<Option<(f64, f64)>> {
        SAVED_ENTRY_POS.get_or_init(|| Mutex::new(None))
    }

    fn mac_rel_dispatch_slot() -> &'static Mutex<Option<MacRelDispatch>> {
        MAC_REL_DISPATCH.get_or_init(|| Mutex::new(None))
    }

    extern "C" fn on_macos_rel_mouse_delta(
        dx: f64,
        dy: f64,
        hw_buttons: u8,
        is_button_edge: u8,
    ) {
        if !super::POINTER_LOCKED.load(Ordering::Acquire) {
            return;
        }
        let clean_hw = hw_buttons & 0x1f;
        MAC_REL_HW_BUTTONS.store(clean_hw, Ordering::Release);
        let js_buttons = MAC_REL_ACTIVE_BUTTONS.load(Ordering::Acquire);
        let effective_buttons = super::resolve_macos_relative_buttons(clean_hw, js_buttons);

        let (client_only, dispatch_pair) = {
            let Ok(mut guard) = mac_rel_dispatch_slot().lock() else {
                return;
            };
            let Some(st) = guard.as_mut() else {
                return;
            };
            let delta = if is_button_edge == 0 || dx != 0.0 || dy != 0.0 {
                super::accumulate_macos_relative_delta(
                    dx,
                    dy,
                    st.scale_factor,
                    st.pointer_speed,
                    &mut st.rem_x,
                    &mut st.rem_y,
                )
                .map(|(ix, iy)| (Arc::clone(&st.client), ix, iy))
            } else {
                None
            };
            (Arc::clone(&st.client), delta)
        };
        if let Some((client, ix, iy)) = dispatch_pair {
            MAC_REL_LAST_SENT_BUTTONS.store(effective_buttons, Ordering::Release);
            let _ = client.send_pointer_mouse(true, effective_buttons, ix, iy);
        } else {
            let prev = MAC_REL_LAST_SENT_BUTTONS.swap(effective_buttons, Ordering::AcqRel);
            if effective_buttons != prev {
                let _ = client_only.send_pointer_mouse(true, effective_buttons, 0, 0);
            }
        }
    }

    pub fn set_macos_relative_dispatch_target(
        client: Option<Arc<kuku_remote::KrpRemoteClient>>,
        scale_factor: f64,
        pointer_speed: f64,
    ) {
        let Some(client) = client else {
            MAC_REL_MONITOR_ACTIVE.store(false, Ordering::Release);
            MAC_REL_ACTIVE_BUTTONS.store(0, Ordering::Release);
            MAC_REL_HW_BUTTONS.store(0, Ordering::Release);
            MAC_REL_LAST_SENT_BUTTONS.store(0, Ordering::Release);
            if let Ok(mut guard) = mac_rel_dispatch_slot().lock() {
                *guard = None;
            }
            if !cfg!(test) {
                kuku_remote_backend::desktop_host::stop_relative_mouse_monitor();
            }
            return;
        };
        if !MAC_REL_MONITOR_ACTIVE.load(Ordering::Acquire) {
            MAC_REL_ACTIVE_BUTTONS.store(0, Ordering::Release);
            MAC_REL_HW_BUTTONS.store(0, Ordering::Release);
            MAC_REL_LAST_SENT_BUTTONS.store(0, Ordering::Release);
        }
        if let Ok(mut guard) = mac_rel_dispatch_slot().lock() {
            *guard = Some(MacRelDispatch {
                client,
                scale_factor,
                pointer_speed,
                rem_x: 0.0,
                rem_y: 0.0,
            });
        }
        if !cfg!(test) && !MAC_REL_MONITOR_ACTIVE.load(Ordering::Acquire) {
            let ok = kuku_remote_backend::desktop_host::start_relative_mouse_monitor(
                on_macos_rel_mouse_delta,
            );
            MAC_REL_MONITOR_ACTIVE.store(ok, Ordering::Release);
            if !ok && let Ok(mut guard) = mac_rel_dispatch_slot().lock() {
                *guard = None;
            }
        }
    }

    pub fn update_macos_relative_pointer_speed(pointer_speed: f64) {
        if let Ok(mut guard) = mac_rel_dispatch_slot().lock()
            && let Some(st) = guard.as_mut()
        {
            st.pointer_speed = if pointer_speed.is_finite() {
                pointer_speed
            } else {
                1.0
            };
        }
    }

    pub fn is_native_relative_delta_active() -> bool {
        super::POINTER_LOCKED.load(Ordering::Acquire)
            && MAC_REL_MONITOR_ACTIVE.load(Ordering::Acquire)
    }

    pub fn note_macos_relative_buttons(buttons: u8) -> u8 {
        let clean_js = buttons & 0x1f;
        MAC_REL_ACTIVE_BUTTONS.store(clean_js, Ordering::Release);
        let eff = if is_native_relative_delta_active() {
            let hw = MAC_REL_HW_BUTTONS.load(Ordering::Acquire);
            super::resolve_macos_relative_buttons(hw, clean_js)
        } else {
            clean_js
        };
        MAC_REL_LAST_SENT_BUTTONS.store(eff, Ordering::Release);
        eff
    }

    fn current_quartz_mouse_pos() -> Option<(f64, f64)> {
        unsafe {
            let ev = CGEventCreate(ptr::null());
            if ev.is_null() {
                return None;
            }
            let pt = CGEventGetLocation(ev);
            CFRelease(ev.cast());
            Some((pt.x, pt.y))
        }
    }

    pub fn set_pointer_lock(
        window: &tauri::WebviewWindow,
        locked: bool,
        fix_x_pct: f64,
        fix_y_pct: f64,
    ) -> Result<bool, String> {
        if !locked {
            restore_unconditional();
            return Ok(false);
        }

        let fx = super::clamp_anchor_pct(fix_x_pct);
        let fy = super::clamp_anchor_pct(fix_y_pct);

        if !super::POINTER_LOCKED.load(Ordering::Acquire)
            && let Some(cur_pos) = current_quartz_mouse_pos()
            && let Ok(mut guard) = saved_pos_slot().lock()
        {
            *guard = Some(cur_pos);
        }

        let scale = window.scale_factor().unwrap_or(2.0).max(1.0);
        let pos = window
            .inner_position()
            .map_err(|e| format!("macOS inner_position failed: {e}"))?;
        let size = window
            .inner_size()
            .map_err(|e| format!("macOS inner_size failed: {e}"))?;

        let lx = (pos.x as f64) / scale;
        let ly = (pos.y as f64) / scale;
        let lw = ((size.width as f64) / scale).max(1.0);
        let lh = ((size.height as f64) / scale).max(1.0);
        let anchor_pt = CGPoint {
            x: lx + lw * fx,
            y: ly + lh * fy,
        };

        kuku_remote_backend::desktop_host::clear_local_event_suppression();
        unsafe {
            let _ = CGWarpMouseCursorPosition(anchor_pt);
            let _ = CGAssociateMouseAndMouseCursorPosition(false);
            if !CURSOR_HIDDEN.swap(true, Ordering::AcqRel) {
                let _ = CGDisplayHideCursor(CGMainDisplayID());
            }
        }
        super::POINTER_LOCKED.store(true, Ordering::Release);
        Ok(true)
    }

    pub fn restore_unconditional() {
        super::POINTER_LOCKED.store(false, Ordering::Release);
        MAC_REL_MONITOR_ACTIVE.store(false, Ordering::Release);
        MAC_REL_ACTIVE_BUTTONS.store(0, Ordering::Release);
        MAC_REL_HW_BUTTONS.store(0, Ordering::Release);
        MAC_REL_LAST_SENT_BUTTONS.store(0, Ordering::Release);
        if let Ok(mut guard) = mac_rel_dispatch_slot().lock() {
            *guard = None;
        }
        if cfg!(test) {
            CURSOR_HIDDEN.store(false, Ordering::Release);
            if let Ok(mut guard) = saved_pos_slot().lock() {
                let _ = guard.take();
            }
            return;
        }
        kuku_remote_backend::desktop_host::stop_relative_mouse_monitor();
        kuku_remote_backend::desktop_host::clear_local_event_suppression();
        unsafe {
            let _ = CGAssociateMouseAndMouseCursorPosition(true);
            if CURSOR_HIDDEN.swap(false, Ordering::AcqRel) {
                let _ = CGDisplayShowCursor(CGMainDisplayID());
            }
        }
        let prev = saved_pos_slot().lock().ok().and_then(|mut g| g.take());
        if let Some((sx, sy)) = prev {
            unsafe {
                let _ = CGWarpMouseCursorPosition(CGPoint { x: sx, y: sy });
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Condvar, Mutex, OnceLock};
    use std::time::Duration;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    #[allow(clippy::upper_case_acronyms)]
    struct POINT {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    #[allow(clippy::upper_case_acronyms)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    const GA_ROOT: u32 = 2;
    const DESKTOP_SWITCHDESKTOP: u32 = 0x0100;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(lp_point: *mut POINT) -> i32;
        fn SetCursorPos(x: i32, y: i32) -> i32;
        fn ClipCursor(lp_rect: *const RECT) -> i32;
        fn GetForegroundWindow() -> *mut c_void;
        fn GetAncestor(hwnd: *mut c_void, ga_flags: u32) -> *mut c_void;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn OpenInputDesktop(dw_flags: u32, f_inherit: i32, dw_desired_access: u32) -> *mut c_void;
        fn CloseDesktop(h_desktop: *mut c_void) -> i32;
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum ForegroundState {
        OwnedAndActive,
        TransientNull,
        LostToExternal,
    }

    static SAVED_ENTRY_POS: OnceLock<Mutex<Option<(i32, i32)>>> = OnceLock::new();
    static ACTIVE_LOCKED_WINDOW: OnceLock<Mutex<Option<tauri::WebviewWindow>>> = OnceLock::new();
    static WATCHDOG_WAKE: OnceLock<(Mutex<bool>, Condvar)> = OnceLock::new();
    static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);

    fn saved_pos_slot() -> &'static Mutex<Option<(i32, i32)>> {
        SAVED_ENTRY_POS.get_or_init(|| Mutex::new(None))
    }

    fn active_win_slot() -> &'static Mutex<Option<tauri::WebviewWindow>> {
        ACTIVE_LOCKED_WINDOW.get_or_init(|| Mutex::new(None))
    }

    fn watchdog_wake_pair() -> &'static (Mutex<bool>, Condvar) {
        WATCHDOG_WAKE.get_or_init(|| (Mutex::new(false), Condvar::new()))
    }

    fn check_foreground_ownership() -> ForegroundState {
        unsafe {
            // If Windows switched to UAC Secure Desktop or Lock Screen (`WinSta0\Winlogon`),
            // `OpenInputDesktop` fails for the user controller process — release immediately!
            let h_desk = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP);
            if h_desk.is_null() {
                return ForegroundState::LostToExternal;
            }
            let _ = CloseDesktop(h_desk);

            let fg = GetForegroundWindow();
            if fg.is_null() {
                return ForegroundState::TransientNull;
            }
            let mut fg_pid: u32 = 0;
            let _ = GetWindowThreadProcessId(fg, &mut fg_pid);
            let root = GetAncestor(fg, GA_ROOT);
            let top = if root.is_null() { fg } else { root };
            let mut root_pid: u32 = 0;
            let _ = GetWindowThreadProcessId(top, &mut root_pid);
            let is_iconic = IsIconic(top) != 0;
            if super::is_win32_foreground_owned_by_us(
                std::process::id(),
                fg_pid,
                root_pid,
                is_iconic,
            ) {
                ForegroundState::OwnedAndActive
            } else {
                ForegroundState::LostToExternal
            }
        }
    }

    /// Spawns a single 0%-idle foreground safety watchdog thread (`kuku-win-ptr-guard`) that
    /// unconditionally releases `ClipCursor` + cursor hiding within <=25ms whenever the user
    /// presses `Alt+Tab`, hits the `Win` key, opens Task Manager, triggers UAC, or minimizes,
    /// even if WebView2 swallows or delays Tauri's `WindowEvent::Focused(false)`.
    fn notify_and_ensure_foreground_watchdog() {
        if cfg!(test) {
            return;
        }
        if WATCHDOG_STARTED
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            let _ = std::thread::Builder::new()
                .name("kuku-win-ptr-guard".into())
                .spawn(|| {
                    let pair = watchdog_wake_pair();
                    let mut null_fg_streak: u8 = 0;
                    loop {
                        if !super::POINTER_LOCKED.load(Ordering::Acquire) {
                            null_fg_streak = 0;
                            let mut guard = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                            while !super::POINTER_LOCKED.load(Ordering::Acquire) && !*guard {
                                guard = pair.1.wait(guard).unwrap_or_else(|e| e.into_inner());
                            }
                            *guard = false;
                            continue;
                        }

                        match check_foreground_ownership() {
                            ForegroundState::OwnedAndActive => {
                                null_fg_streak = 0;
                            }
                            ForegroundState::TransientNull => {
                                null_fg_streak = null_fg_streak.saturating_add(1);
                                if null_fg_streak >= 2 {
                                    null_fg_streak = 0;
                                    restore_unconditional();
                                    continue;
                                }
                            }
                            ForegroundState::LostToExternal => {
                                null_fg_streak = 0;
                                restore_unconditional();
                                continue;
                            }
                        }

                        let guard = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                        let (mut next_guard, _) = pair
                            .1
                            .wait_timeout(guard, Duration::from_millis(25))
                            .unwrap_or_else(|e| e.into_inner());
                        *next_guard = false;
                    }
                });
        }
        let pair = watchdog_wake_pair();
        if let Ok(mut guard) = pair.0.lock() {
            *guard = true;
            pair.1.notify_all();
        }
    }

    pub fn set_pointer_lock(
        window: &tauri::WebviewWindow,
        locked: bool,
        fix_x_pct: f64,
        fix_y_pct: f64,
    ) -> Result<bool, String> {
        if !locked {
            restore_unconditional();
            let _ = window.set_cursor_grab(false);
            let _ = window.set_cursor_visible(true);
            return Ok(false);
        }

        // Refuse to trap the user's physical mouse if a delayed IPC request arrives after our
        // controller process has already lost foreground focus (e.g. `Alt+Tab` / `Win` / UAC).
        if !cfg!(test) && check_foreground_ownership() != ForegroundState::OwnedAndActive {
            restore_unconditional();
            let _ = window.set_cursor_grab(false);
            let _ = window.set_cursor_visible(true);
            return Ok(false);
        }

        let fx = super::clamp_anchor_pct(fix_x_pct);
        let fy = super::clamp_anchor_pct(fix_y_pct);

        if !super::POINTER_LOCKED.load(Ordering::Acquire) {
            let mut pt = POINT::default();
            if unsafe { GetCursorPos(&mut pt) } != 0
                && let Ok(mut guard) = saved_pos_slot().lock()
            {
                *guard = Some((pt.x, pt.y));
            }
        }

        let pos = window
            .inner_position()
            .map_err(|e| format!("Windows inner_position failed: {e}"))?;
        let size = window
            .inner_size()
            .map_err(|e| format!("Windows inner_size failed: {e}"))?;

        let w = (size.width.max(2)) as i32;
        let h = (size.height.max(2)) as i32;
        let rect = RECT {
            left: pos.x,
            top: pos.y,
            right: pos.x.saturating_add(w),
            bottom: pos.y.saturating_add(h),
        };
        let anchor_x = pos.x.saturating_add(((w as f64) * fx).round() as i32);
        let anchor_y = pos.y.saturating_add(((h as f64) * fy).round() as i32);

        if let Ok(mut guard) = active_win_slot().lock() {
            if let Some(prev) = guard.as_ref()
                && prev.label() != window.label()
            {
                let _ = prev.set_cursor_grab(false);
                let _ = prev.set_cursor_visible(true);
            }
            *guard = Some(window.clone());
        }

        unsafe {
            let _ = SetCursorPos(anchor_x, anchor_y);
            let _ = ClipCursor(&rect);
        }
        let _ = window.set_cursor_grab(true);
        let _ = window.set_cursor_visible(false);

        super::POINTER_LOCKED.store(true, Ordering::Release);
        notify_and_ensure_foreground_watchdog();
        Ok(true)
    }

    pub fn restore_unconditional() {
        super::POINTER_LOCKED.store(false, Ordering::Release);
        if cfg!(test) {
            if let Ok(mut guard) = active_win_slot().lock() {
                let _ = guard.take();
            }
            if let Ok(mut guard) = saved_pos_slot().lock() {
                let _ = guard.take();
            }
            return;
        }
        unsafe {
            let _ = ClipCursor(ptr::null());
        }
        let prev_win = active_win_slot().lock().ok().and_then(|mut g| g.take());
        if let Some(win) = prev_win {
            use tauri::Emitter;
            let _ = win.set_cursor_grab(false);
            let _ = win.set_cursor_visible(true);
            let _ = win.emit("native-pointer-lock-released", ());
        }
        // Second `ClipCursor(NULL)` after `set_cursor_grab(false)` guarantees neither our clip
        // rectangle nor Wry/Tao's internal grab clip survives focus loss or rapid unlock!
        unsafe {
            let _ = ClipCursor(ptr::null());
        }
        let prev_pos = saved_pos_slot().lock().ok().and_then(|mut g| g.take());
        if let Some((sx, sy)) = prev_pos {
            unsafe {
                let _ = SetCursorPos(sx, sy);
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::sync::atomic::Ordering;
    use std::sync::{Mutex, OnceLock};

    static ACTIVE_LOCKED_WINDOW: OnceLock<Mutex<Option<tauri::WebviewWindow>>> = OnceLock::new();

    fn active_win_slot() -> &'static Mutex<Option<tauri::WebviewWindow>> {
        ACTIVE_LOCKED_WINDOW.get_or_init(|| Mutex::new(None))
    }

    pub fn set_pointer_lock(
        window: &tauri::WebviewWindow,
        locked: bool,
        fix_x_pct: f64,
        fix_y_pct: f64,
    ) -> Result<bool, String> {
        if !locked {
            restore_unconditional();
            let _ = window.set_cursor_grab(false);
            let _ = window.set_cursor_visible(true);
            return Ok(false);
        }

        let fx = super::clamp_anchor_pct(fix_x_pct);
        let fy = super::clamp_anchor_pct(fix_y_pct);
        if let Ok(size) = window.inner_size() {
            let ax = ((size.width.max(2) as f64) * fx).round() as i32;
            let ay = ((size.height.max(2) as f64) * fy).round() as i32;
            let _ = window
                .set_cursor_position(tauri::Position::Physical(tauri::PhysicalPosition::new(ax, ay)));
        }
        let _ = window.set_cursor_grab(true);
        let _ = window.set_cursor_visible(false);
        if let Ok(mut guard) = active_win_slot().lock() {
            *guard = Some(window.clone());
        }
        super::POINTER_LOCKED.store(true, Ordering::Release);
        Ok(true)
    }

    pub fn restore_unconditional() {
        super::POINTER_LOCKED.store(false, Ordering::Release);
        let prev_win = active_win_slot().lock().ok().and_then(|mut g| g.take());
        if let Some(win) = prev_win {
            let _ = win.set_cursor_grab(false);
            let _ = win.set_cursor_visible(true);
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod imp {
    use std::sync::atomic::Ordering;

    pub fn set_pointer_lock(
        window: &tauri::WebviewWindow,
        locked: bool,
        fix_x_pct: f64,
        fix_y_pct: f64,
    ) -> Result<bool, String> {
        let _ = (window, locked, fix_x_pct, fix_y_pct);
        super::POINTER_LOCKED.store(false, Ordering::Release);
        Ok(false)
    }

    pub fn restore_unconditional() {
        super::POINTER_LOCKED.store(false, Ordering::Release);
    }
}

/// Locks (`locked == true`) or unlocks (`locked == false`) the local OS mouse pointer inside
/// `window` around normalized client anchor `(fix_x_pct, fix_y_pct)` (`0.1..=0.9`), hiding the
/// local cursor while locked and restoring the original pre-lock position upon unlock.
pub fn set_pointer_lock(
    window: &tauri::WebviewWindow,
    locked: bool,
    fix_x_pct: f64,
    fix_y_pct: f64,
) -> Result<bool, String> {
    imp::set_pointer_lock(window, locked, fix_x_pct, fix_y_pct)
}

/// Unconditionally releases any active OS pointer lock, restores cursor association & visibility,
/// and warps the pointer back to its saved pre-lock entry position (`docs/08` §5.3).
pub fn restore_pointer_lock_unconditional() {
    imp::restore_unconditional();
}

/// Returns whether native OS pointer lock is currently engaged.
pub fn is_pointer_locked() -> bool {
    POINTER_LOCKED.load(Ordering::Acquire)
}

#[cfg(target_os = "macos")]
pub use imp::{
    is_native_relative_delta_active, note_macos_relative_buttons,
    set_macos_relative_dispatch_target, update_macos_relative_pointer_speed,
};

#[cfg(not(target_os = "macos"))]
pub fn update_macos_relative_pointer_speed(_pointer_speed: f64) {}

#[cfg(not(target_os = "macos"))]
pub fn is_native_relative_delta_active() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn note_macos_relative_buttons(buttons: u8) -> u8 {
    buttons & 0x1f
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unconditional_restore_is_idempotent_when_unlocked() {
        assert!(!is_pointer_locked());
        restore_pointer_lock_unconditional();
        restore_pointer_lock_unconditional();
        assert!(!is_pointer_locked());
    }

    #[test]
    fn macos_relative_delta_accumulator_preserves_subpixel_remainders_and_scaling() {
        let mut rem_x = 0.0;
        let mut rem_y = 0.0;

        // 1x display at 1.0x speed -> gain = 2.0: 0.2 + 0.2 + 0.2 accumulates without truncating to 0
        assert_eq!(
            accumulate_macos_relative_delta(0.2, 0.0, 1.0, 1.0, &mut rem_x, &mut rem_y),
            None
        );
        assert_eq!(
            accumulate_macos_relative_delta(0.2, 0.0, 1.0, 1.0, &mut rem_x, &mut rem_y),
            None
        );
        assert_eq!(
            accumulate_macos_relative_delta(0.2, 0.0, 1.0, 1.0, &mut rem_x, &mut rem_y),
            Some((1, 0))
        );
        assert!((rem_x - 0.2).abs() < 1e-9);

        // 2x Retina scale at 1.0x speed -> gain = 4.0: 1.0 pt -> 4 raw mickeys
        rem_x = 0.0;
        rem_y = 0.0;
        assert_eq!(
            accumulate_macos_relative_delta(1.0, -0.5, 2.0, 1.0, &mut rem_x, &mut rem_y),
            Some((4, -2))
        );

        // 2x Retina scale at 2.5x speed -> gain = 10.0
        rem_x = 0.0;
        rem_y = 0.0;
        assert_eq!(
            accumulate_macos_relative_delta(0.25, -0.15, 2.0, 2.5, &mut rem_x, &mut rem_y),
            Some((2, -1))
        );
        assert!((rem_x - 0.5).abs() < 1e-9);
        assert!((rem_y + 0.5).abs() < 1e-9);

        // Non-finite inputs must not corrupt accumulated remainders
        assert_eq!(
            accumulate_macos_relative_delta(f64::NAN, f64::INFINITY, 2.0, 1.0, &mut rem_x, &mut rem_y),
            None
        );
        assert!((rem_x - 0.5).abs() < 1e-9);
        assert!((rem_y + 0.5).abs() < 1e-9);
    }

    #[test]
    fn macos_relative_button_resolution_preserves_hardware_holds_and_chords() {
        // Stale JS (0) while hardware holds Left (0x01), Right (0x02), or Left+Right (0x03)
        assert_eq!(resolve_macos_relative_buttons(0x01, 0x00), 0x01);
        assert_eq!(resolve_macos_relative_buttons(0x02, 0x00), 0x02);
        assert_eq!(resolve_macos_relative_buttons(0x03, 0x01), 0x03);
        // Hardware release back to 0 overrides stale JS bits
        assert_eq!(resolve_macos_relative_buttons(0x00, 0x03), 0x00);
        // Software right-click mode remapping physical Left -> Right is preserved
        assert_eq!(resolve_macos_relative_buttons(0x01, 0x02), 0x02);
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn anchor_percentage_clamps_bounds_and_nan_cleanly() {
        assert_eq!(clamp_anchor_pct(0.0), 0.1);
        assert_eq!(clamp_anchor_pct(-5.0), 0.1);
        assert_eq!(clamp_anchor_pct(1.0), 0.9);
        assert_eq!(clamp_anchor_pct(f64::INFINITY), 0.5);
        assert_eq!(clamp_anchor_pct(f64::NEG_INFINITY), 0.5);
        assert_eq!(clamp_anchor_pct(0.5), 0.5);
        assert_eq!(clamp_anchor_pct(f64::NAN), 0.5);
    }

    #[test]
    fn win32_foreground_pid_classifier_accepts_webview2_child_and_rejects_alt_tab_or_iconic() {
        // Direct Tauri top-level HWND focused
        assert!(is_win32_foreground_owned_by_us(4200, 4200, 4200, false));
        // Embedded WebView2 child HWND (`msedgewebview2.exe` PID 9900 parented under root PID 4200)
        assert!(is_win32_foreground_owned_by_us(4200, 9900, 4200, false));
        // Minimized window must immediately release ClipCursor
        assert!(!is_win32_foreground_owned_by_us(4200, 4200, 4200, true));
        // External foreground window (`Alt+Tab`, `Win` Start menu, Task Manager, Explorer)
        assert!(!is_win32_foreground_owned_by_us(4200, 1804, 1804, false));
        assert!(!is_win32_foreground_owned_by_us(0, 0, 0, false));
    }
}
