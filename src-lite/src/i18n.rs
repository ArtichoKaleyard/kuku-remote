//! Embedded 10-language translation lookup and OS locale detection for `kuku-remote-lite`.
//!
//! All locale dictionaries are embedded at compile time via `include_str!` and lazily parsed
//! into `OnceLock<HashMap<String, String>>` maps — zero runtime file I/O and zero portable-mode
//! path hazards. Any missing or empty translation strictly falls back to English.

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::state::Lang;

macro_rules! locale_map {
    ($fn_name:ident, $path:literal) => {
        fn $fn_name() -> &'static HashMap<String, String> {
            static MAP: OnceLock<HashMap<String, String>> = OnceLock::new();
            MAP.get_or_init(|| serde_json::from_str(include_str!($path)).unwrap_or_default())
        }
    };
}

locale_map!(ja_map, "../locales/ja.json");
locale_map!(es_map, "../locales/es.json");
locale_map!(de_map, "../locales/de.json");
locale_map!(pt_br_map, "../locales/pt-BR.json");
locale_map!(ru_map, "../locales/ru.json");
locale_map!(ko_map, "../locales/ko.json");
locale_map!(zh_tw_map, "../locales/zh-TW.json");
locale_map!(fr_map, "../locales/fr.json");

fn lookup_in_map<'a>(map: &'static HashMap<String, String>, en: &'a str) -> &'a str {
    map.get(en)
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(en)
}

/// Resolves a localized label for the given language.
/// - `Lang::ZhCn` returns `zh`.
/// - `Lang::En` returns `en`.
/// - The other 8 languages look up `en` in the embedded JSON map and strictly fall back to `en`.
pub fn lookup<'a>(lang: Lang, zh: &'a str, en: &'a str) -> &'a str {
    match lang {
        Lang::ZhCn => zh,
        Lang::En => en,
        Lang::Ja => lookup_in_map(ja_map(), en),
        Lang::Es => lookup_in_map(es_map(), en),
        Lang::De => lookup_in_map(de_map(), en),
        Lang::PtBr => lookup_in_map(pt_br_map(), en),
        Lang::Ru => lookup_in_map(ru_map(), en),
        Lang::Ko => lookup_in_map(ko_map(), en),
        Lang::ZhTw => lookup_in_map(zh_tw_map(), en),
        Lang::Fr => lookup_in_map(fr_map(), en),
    }
}

/// Parses the first locale tag from `defaults read -g AppleLanguages` output, e.g.
/// `(\n    "ja-JP",\n    "en-US"\n)` -> `Some("ja-JP")`.
#[cfg(any(target_os = "macos", test))]
fn parse_apple_languages_first(stdout: &str) -> Option<&str> {
    let inner = stdout
        .trim()
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(stdout);
    let first = inner.split(',').next()?.trim();
    let unquoted = first
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(first)
        .trim();
    if unquoted.is_empty() {
        None
    } else {
        Some(unquoted)
    }
}

fn detect_env_locale() -> Option<String> {
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                continue;
            }
            let base = trimmed.split(['.', '@']).next().unwrap_or_default().trim();
            if base.is_empty()
                || base.eq_ignore_ascii_case("c")
                || base.eq_ignore_ascii_case("posix")
            {
                continue;
            }
            return Some(trimmed.to_owned());
        }
    }
    None
}

/// Detects the operating system UI locale and maps it strictly to one of the 10 canonical
/// languages. Any unsupported, `C`, `POSIX`, or empty locale strictly falls back to `Lang::En`.
pub fn detect_os_locale() -> Lang {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLanguages"])
            .output()
            && out.status.success()
            && let Ok(text) = String::from_utf8(out.stdout)
            && let Some(first) = parse_apple_languages_first(&text)
        {
            return Lang::from_tag(Some(first));
        }
        if let Ok(out) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLocale"])
            .output()
            && out.status.success()
            && let Ok(text) = String::from_utf8(out.stdout)
        {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return Lang::from_tag(Some(trimmed));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        // Do NOT add `#[link(name = "kernel32")]`: root-crate `#[link]` attrs precede
        // `build.rs`'s `yy_thunks_win7.lib` on MSVC `link.exe`, causing LNK2005 on Win7.
        unsafe extern "system" {
            fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
        }
        let mut buf = [0u16; 85];
        let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
        if len > 1 {
            let slice_len = (len as usize).min(buf.len());
            let end = buf[..slice_len]
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(slice_len);
            let tag = String::from_utf16_lossy(&buf[..end]);
            if !tag.trim().is_empty() {
                return Lang::from_tag(Some(tag.trim()));
            }
        }
    }

    let env_tag = detect_env_locale();
    Lang::from_tag(env_tag.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn from_tag_maps_all_ten_codes_and_aliases() {
        let cases = [
            (Some("en"), Lang::En, "en"),
            (Some("en-US"), Lang::En, "en"),
            (Some("en_GB.UTF-8"), Lang::En, "en"),
            (Some("zh"), Lang::ZhCn, "zh-CN"),
            (Some("cn"), Lang::ZhCn, "zh-CN"),
            (Some("zh-CN"), Lang::ZhCn, "zh-CN"),
            (Some("zh_CN.UTF-8"), Lang::ZhCn, "zh-CN"),
            (Some("zh-SG"), Lang::ZhCn, "zh-CN"),
            (Some("zh-Hans"), Lang::ZhCn, "zh-CN"),
            (Some("zh-Hans-CN"), Lang::ZhCn, "zh-CN"),
            (Some("ja"), Lang::Ja, "ja"),
            (Some("ja-JP"), Lang::Ja, "ja"),
            (Some("es"), Lang::Es, "es"),
            (Some("es-419"), Lang::Es, "es"),
            (Some("de"), Lang::De, "de"),
            (Some("de_DE@euro"), Lang::De, "de"),
            (Some("pt"), Lang::PtBr, "pt-BR"),
            (Some("pt-BR"), Lang::PtBr, "pt-BR"),
            (Some("pt-PT"), Lang::PtBr, "pt-BR"),
            (Some("ru"), Lang::Ru, "ru"),
            (Some("ru-RU"), Lang::Ru, "ru"),
            (Some("ko"), Lang::Ko, "ko"),
            (Some("ko_KR"), Lang::Ko, "ko"),
            (Some("zh-TW"), Lang::ZhTw, "zh-TW"),
            (Some("zh_HK"), Lang::ZhTw, "zh-TW"),
            (Some("zh-MO"), Lang::ZhTw, "zh-TW"),
            (Some("zh-Hant"), Lang::ZhTw, "zh-TW"),
            (Some("zh-Hant-TW"), Lang::ZhTw, "zh-TW"),
            (Some("fr"), Lang::Fr, "fr"),
            (Some("fr-FR"), Lang::Fr, "fr"),
        ];
        for (raw, expected, code) in cases {
            let lang = Lang::from_tag(raw);
            assert_eq!(lang, expected, "raw={raw:?}");
            assert_eq!(lang.code(), code, "raw={raw:?}");
        }
    }

    #[test]
    fn from_tag_falls_back_strictly_to_en() {
        for raw in [
            None,
            Some(""),
            Some("   "),
            Some("it"),
            Some("it-IT"),
            Some("hi"),
            Some("hi-IN"),
            Some("ar"),
            Some("C"),
            Some("POSIX"),
        ] {
            assert_eq!(Lang::from_tag(raw), Lang::En, "raw={raw:?}");
        }
    }

    #[test]
    fn lookup_falls_back_to_en_when_key_missing() {
        assert_eq!(lookup(Lang::ZhCn, "确定", "OK"), "确定");
        assert_eq!(lookup(Lang::En, "确定", "OK"), "OK");
        for lang in Lang::ALL {
            if lang != Lang::ZhCn {
                assert_eq!(
                    lookup(lang, "不存在的中文键", "__kuku_missing_i18n_key__"),
                    "__kuku_missing_i18n_key__",
                    "lang={lang:?}"
                );
            }
        }
    }

    #[test]
    fn lookup_in_map_handles_hit_empty_and_miss() {
        static TEST_MAP: OnceLock<HashMap<String, String>> = OnceLock::new();
        let map = TEST_MAP.get_or_init(|| {
            let mut m = HashMap::new();
            m.insert("Save".to_owned(), "保存".to_owned());
            m.insert("Empty".to_owned(), String::new());
            m
        });
        assert_eq!(lookup_in_map(map, "Save"), "保存");
        assert_eq!(lookup_in_map(map, "Empty"), "Empty");
        assert_eq!(lookup_in_map(map, "Missing"), "Missing");
    }

    #[test]
    fn parse_apple_languages_extracts_first_entry() {
        let sample = "(\n    \"ja-JP\",\n    \"en-US\",\n    \"zh-Hans-CN\"\n)\n";
        assert_eq!(parse_apple_languages_first(sample), Some("ja-JP"));
        assert_eq!(parse_apple_languages_first("(\n    \"zh-Hant-TW\"\n)"), Some("zh-Hant-TW"));
        assert_eq!(parse_apple_languages_first("()"), None);
    }
}
