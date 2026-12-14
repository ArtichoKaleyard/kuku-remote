use std::env;
use std::path::PathBuf;

fn main() {
    emit_native_build_version();
    emit_community_build_flag();
    configure_windows_win7_target();
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    }
}

fn emit_community_build_flag() {
    println!("cargo:rerun-if-env-changed=KUKU_COMMUNITY_BUILD");
    println!("cargo:rerun-if-env-changed=KUKU_OFFICIAL_RELEASE");
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
    let in_private_monorepo = manifest_dir.join("../oss-overlay").is_dir();
    let explicit_community = env::var("CARGO_FEATURE_COMMUNITY_BUILD").is_ok()
        || matches!(
            env::var("KUKU_COMMUNITY_BUILD").as_deref(),
            Ok("1" | "true" | "TRUE" | "yes" | "YES")
        );
    let explicit_official = matches!(
        env::var("KUKU_OFFICIAL_RELEASE").as_deref(),
        Ok("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let is_community = if explicit_community {
        true
    } else if explicit_official {
        false
    } else {
        !in_private_monorepo
    };
    println!(
        "cargo:rustc-env=KUKU_IS_COMMUNITY_BUILD={}",
        if is_community { "1" } else { "0" }
    );
}

fn emit_native_build_version() {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
    let mut ver = None;
    for rel in ["../VERSION", "../../VERSION", "../../../VERSION"] {
        let cand = manifest_dir.join(rel);
        if cand.is_file() {
            println!("cargo:rerun-if-changed={}", cand.display());
            if let Ok(raw) = std::fs::read_to_string(&cand) {
                let clean = raw.trim().to_owned();
                if !clean.is_empty() {
                    ver = Some(clean);
                    break;
                }
            }
        }
    }
    let final_ver = ver.unwrap_or_else(|| {
        env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.8.0000".to_owned())
    });
    println!("cargo:rustc-env=KUKU_NATIVE_BUILD_VERSION={final_ver}");
}

fn configure_windows_win7_target() {
    println!("cargo:rerun-if-env-changed=KUKU_WIN7_THUNKS_DIR");
    println!("cargo:rerun-if-env-changed=KUKU_WIN7_REQUIRE_THUNKS");

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os != "windows" || target_env != "msvc" {
        return;
    }

    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    let arch_subdir = match arch.as_str() {
        "x86_64" => "x64",
        "x86" => "x86",
        other => panic!("Unsupported Windows target arch for kuku-remote-lite: {other}"),
    };

    let bin = "kuku-remote-lite";
    println!("cargo:rustc-link-arg-bin={bin}=/SUBSYSTEM:WINDOWS,6.1");

    // Embed Windows 7..11 compatibility + PerMonitorV2 DPI + asInvoker manifest.
    if let Ok(out_dir) = env::var("OUT_DIR") {
        let manifest_path = PathBuf::from(out_dir).join("kuku-remote-lite.manifest");
        let manifest_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="1.0.0.0" processorArchitecture="*" name="com.kukuvm.remote.lite" type="win32"/>
  <description>KuKu Remote Lite</description>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>
      <supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2, PerMonitor</dpiAwareness>
    </windowsSettings>
  </application>
</assembly>
"#;
        if std::fs::write(&manifest_path, manifest_xml).is_ok() {
            println!("cargo:rustc-link-arg-bin={bin}=/MANIFEST:EMBED");
            println!(
                "cargo:rustc-link-arg-bin={bin}=/MANIFESTINPUT:{}",
                manifest_path.display()
            );
        }
    }

    let require_thunks = matches!(
        env::var("KUKU_WIN7_REQUIRE_THUNKS").as_deref(),
        Ok("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let thunks_dir = resolve_win7_thunks_dir(arch_subdir);
    match thunks_dir {
        Some(dir) => {
            println!("cargo:rustc-link-search=native={}", dir.display());
            println!("cargo:rustc-link-lib=static=yy_thunks_win7");
            let ole32_path = dir.join("Ole32.Lib");
            if ole32_path.is_file() {
                // Ensure Ole32.Lib from YY-Thunks resolves before SDK combase/ole32.
                println!("cargo:rustc-link-arg-bin={bin}={}", ole32_path.display());
            } else {
                println!("cargo:rustc-link-lib=Ole32");
            }
        }
        None if require_thunks => {
            panic!(
                "KUKU_WIN7_REQUIRE_THUNKS=1 is set, but YY-Thunks ({arch_subdir}/yy_thunks_win7.lib) was not found. \
                 Set KUKU_WIN7_THUNKS_DIR or place yy_thunks_win7.lib + Ole32.Lib under ~/.kukuvm/win7-thunks/{arch_subdir}/."
            );
        }
        None => {
            println!(
                "cargo:warning=YY-Thunks not staged for {arch_subdir}; building without Win7 thunks (set KUKU_WIN7_THUNKS_DIR or run with ~/.kukuvm/win7-thunks/{arch_subdir})"
            );
        }
    }
}

fn resolve_win7_thunks_dir(arch_subdir: &str) -> Option<PathBuf> {
    if let Ok(explicit) = env::var("KUKU_WIN7_THUNKS_DIR") {
        let p = PathBuf::from(explicit);
        if p.join("yy_thunks_win7.lib").is_file() {
            return Some(p);
        }
        let nested = p.join(arch_subdir);
        if nested.join("yy_thunks_win7.lib").is_file() {
            return Some(nested);
        }
    }
    let home = env::var("HOME")
        .or_else(|_| env::var("USERPROFILE"))
        .ok()?;
    let default_dir = PathBuf::from(home)
        .join(".kukuvm")
        .join("win7-thunks")
        .join(arch_subdir);
    if default_dir.join("yy_thunks_win7.lib").is_file() {
        Some(default_dir)
    } else {
        None
    }
}
