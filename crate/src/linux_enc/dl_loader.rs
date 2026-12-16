//! Dynamic shared-library loader and backend preference parsing for Linux in-process encoders.
//!
//! All `dlopen` / `dlsym` primitives are strictly isolated behind
//! `#[cfg(all(target_os = "linux", not(target_env = "musl")))]` and route through
//! `libc::dlopen` / `libc::dlsym` (never `#[link(name = "dl")]`) so static `musl`
//! `kuku-remote-agent` builds and `GLIBC <= 2.28` `kuku-remote-lite` builds stay clean.

/// User / QA override for Linux video encoder backend selection (`KUKU_LINUX_ENCODER_BACKEND`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LinuxBackendPreference {
    Auto,
    Nvenc,
    Vaapi,
    Lavc,
    Ffmpeg,
}

/// Parses `KUKU_LINUX_ENCODER_BACKEND` (`auto` default, `nvenc`, `vaapi`, `lavc`, `ffmpeg`).
pub(crate) fn parse_backend_override(raw: Option<&str>) -> LinuxBackendPreference {
    let Some(val) = raw else {
        return LinuxBackendPreference::Auto;
    };
    match val.trim().to_ascii_lowercase().as_str() {
        "nvenc" | "cuda" => LinuxBackendPreference::Nvenc,
        "vaapi" | "libva" => LinuxBackendPreference::Vaapi,
        "lavc" | "libavcodec" => LinuxBackendPreference::Lavc,
        "ffmpeg" | "cli" => LinuxBackendPreference::Ffmpeg,
        _ => LinuxBackendPreference::Auto,
    }
}

/// Reads `KUKU_LINUX_ENCODER_BACKEND` from process environment.
#[cfg(target_os = "linux")]
pub(crate) fn active_backend_preference() -> LinuxBackendPreference {
    let raw = std::env::var("KUKU_LINUX_ENCODER_BACKEND").ok();
    parse_backend_override(raw.as_deref())
}

#[cfg(all(target_os = "linux", not(target_env = "musl")))]
pub(crate) mod sys {
    use std::ffi::{CStr, c_void};

    /// Process-lifetime dynamic library handle (`dlopen` without `dlclose` on drop).
    ///
    /// Intended for driver runtimes such as `libcuda.so.1` and `libnvidia-encode.so.1`
    /// cached in `OnceLock` so NVIDIA driver `atexit` hooks never run against an unloaded DSO.
    #[derive(Clone, Copy)]
    pub(crate) struct DynLib {
        handle: *mut c_void,
    }

    // SAFETY: ELF shared object handles from `dlopen` are thread-safe to retain and query via `dlsym`.
    unsafe impl Send for DynLib {}
    // SAFETY: Same as `Send`; `dlsym` is thread-safe per POSIX.
    unsafe impl Sync for DynLib {}

    impl DynLib {
        /// Attempts to open the first available shared object from `candidates` using
        /// `RTLD_NOW | RTLD_LOCAL` (falling back to `RTLD_LAZY | RTLD_LOCAL`).
        pub(crate) fn open_any(candidates: &[&CStr]) -> Option<Self> {
            for &cand in candidates {
                // SAFETY: `cand` is a valid NUL-terminated static/stack C string.
                let h = unsafe { libc::dlopen(cand.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
                if !h.is_null() {
                    return Some(Self { handle: h });
                }
                // SAFETY: Same as above; lazy binding fallback for drivers with optional symbols.
                let h_lazy =
                    unsafe { libc::dlopen(cand.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
                if !h_lazy.is_null() {
                    return Some(Self { handle: h_lazy });
                }
            }
            None
        }

        /// Resolves a typed symbol pointer from this shared library handle.
        ///
        /// # Safety
        /// Caller must ensure `T` matches the exact C ABI signature of `sym`.
        pub(crate) unsafe fn load_sym<T: Copy>(&self, sym: &CStr) -> Option<T> {
            if self.handle.is_null() {
                return None;
            }
            // SAFETY: `self.handle` is a valid open `dlopen` handle and `sym` is NUL-terminated.
            let raw = unsafe { libc::dlsym(self.handle, sym.as_ptr()) };
            if raw.is_null() {
                None
            } else {
                // SAFETY: Function/data pointer size matches `*mut c_void` on LP64 targets; caller verifies ABI.
                Some(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&raw) })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backend_override_parses_expected_variants() {
        assert_eq!(parse_backend_override(None), LinuxBackendPreference::Auto);
        assert_eq!(parse_backend_override(Some("")), LinuxBackendPreference::Auto);
        assert_eq!(parse_backend_override(Some("auto")), LinuxBackendPreference::Auto);
        assert_eq!(parse_backend_override(Some("NVENC")), LinuxBackendPreference::Nvenc);
        assert_eq!(parse_backend_override(Some(" cuda ")), LinuxBackendPreference::Nvenc);
        assert_eq!(parse_backend_override(Some("vaapi")), LinuxBackendPreference::Vaapi);
        assert_eq!(parse_backend_override(Some("libva")), LinuxBackendPreference::Vaapi);
        assert_eq!(parse_backend_override(Some("lavc")), LinuxBackendPreference::Lavc);
        assert_eq!(parse_backend_override(Some("libavcodec")), LinuxBackendPreference::Lavc);
        assert_eq!(parse_backend_override(Some("ffmpeg")), LinuxBackendPreference::Ffmpeg);
        assert_eq!(parse_backend_override(Some("unknown")), LinuxBackendPreference::Auto);
    }
}
