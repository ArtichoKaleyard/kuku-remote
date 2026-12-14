use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo::rustc-check-cfg=cfg(mobile)");
    if matches!(
        env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("android" | "ios")
    ) {
        println!("cargo::rustc-cfg=mobile");
    }
    emit_native_build_version();
    emit_community_build_flag();
    match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => compile_macos_capture(),
        Ok("ios") => compile_ios_bridge(),
        _ => {}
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

fn compile_macos_capture() {
    println!("cargo:rerun-if-changed=src/macos_capture.m");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    let min_macos = env::var("MACOSX_DEPLOYMENT_TARGET")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "11.0".to_owned());
    let min_macos_flag = format!("-mmacosx-version-min={min_macos}");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let obj = out_dir.join("macos_capture.o");
    let lib = out_dir.join("libkuku_macos_capture.a");

    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => "x86_64",
        _ => "arm64",
    };

    let mod_cache = out_dir.join("clang-module-cache");
    let _ = std::fs::create_dir_all(&mod_cache);
    let mod_cache_flag = format!("-fmodules-cache-path={}", mod_cache.display());

    // `-fno-autolink` prevents `-fmodules` from embedding a hard `ScreenCaptureKit` link
    // option in `macos_capture.o` so weak-linking keeps macOS 11.0 Big Sur launchable.
    let status = Command::new("clang")
        .args([
            "-fobjc-arc",
            "-fmodules",
            "-fno-autolink",
            "-Wno-unguarded-availability-new",
            &mod_cache_flag,
            "-O2",
            "-arch",
            arch,
            &min_macos_flag,
            "-c",
            "src/macos_capture.m",
            "-o",
        ])
        .arg(&obj)
        .status()
        .expect("failed to invoke clang for macos_capture.m");
    assert!(status.success(), "clang failed compiling src/macos_capture.m");

    let ar_status = Command::new("ar")
        .args(["rcs"])
        .arg(&lib)
        .arg(&obj)
        .status()
        .expect("failed to invoke ar for libkuku_macos_capture.a");
    assert!(ar_status.success(), "ar failed creating libkuku_macos_capture.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=kuku_macos_capture");
    if let Ok(res_out) = Command::new("clang").arg("--print-resource-dir").output()
        && res_out.status.success()
    {
        let darwin_rt = PathBuf::from(String::from_utf8_lossy(&res_out.stdout).trim())
            .join("lib")
            .join("darwin");
        if darwin_rt.join("libclang_rt.osx.a").is_file() {
            println!("cargo:rustc-link-search=native={}", darwin_rt.display());
            println!("cargo:rustc-link-lib=static=clang_rt.osx");
        }
    }
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    println!("cargo:rustc-link-lib=framework=IOKit");
    println!("cargo:rustc-link-lib=framework=VideoToolbox");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=CoreMedia");
    println!("cargo:rustc-link-lib=framework=CoreVideo");
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=IOSurface");
    println!("cargo:rustc-link-lib=framework=QuartzCore");
    println!("cargo:rustc-link-lib=framework=ApplicationServices");
    println!("cargo:rustc-link-lib=framework=Carbon");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
}

fn compile_ios_bridge() {
    println!("cargo:rerun-if-changed=src/ios_bridge.m");
    println!("cargo:rerun-if-env-changed=IPHONEOS_DEPLOYMENT_TARGET");
    let min_ios = env::var("IPHONEOS_DEPLOYMENT_TARGET")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "14.0".to_owned());
    let min_ios_flag = format!("-miphoneos-version-min={min_ios}");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let obj = out_dir.join("ios_bridge.o");
    let lib = out_dir.join("libkuku_ios_bridge.a");

    let sdk_out = Command::new("xcrun")
        .args(["--sdk", "iphoneos", "--show-sdk-path"])
        .output()
        .expect("failed to locate iphoneos SDK via xcrun");
    let sdk_path = String::from_utf8_lossy(&sdk_out.stdout).trim().to_owned();

    let status = Command::new("xcrun")
        .args([
            "--sdk",
            "iphoneos",
            "clang",
            "-fobjc-arc",
            "-O2",
            "-arch",
            "arm64",
            &min_ios_flag,
            "-isysroot",
            &sdk_path,
            "-c",
            "src/ios_bridge.m",
            "-o",
        ])
        .arg(&obj)
        .status()
        .expect("failed to invoke clang for ios_bridge.m");
    assert!(status.success(), "clang failed compiling src/ios_bridge.m");

    let ar_status = Command::new("ar")
        .args(["rcs"])
        .arg(&lib)
        .arg(&obj)
        .status()
        .expect("failed to invoke ar for libkuku_ios_bridge.a");
    assert!(ar_status.success(), "ar failed creating libkuku_ios_bridge.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=kuku_ios_bridge");
    println!("cargo:rustc-link-lib=framework=ReplayKit");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,AVKit");
    println!("cargo:rustc-link-lib=framework=LocalAuthentication");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-lib=framework=UIKit");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=CoreMedia");
    println!("cargo:rustc-link-lib=framework=CoreVideo");
    println!("cargo:rustc-link-lib=framework=Foundation");
}
