//! Mobile controlled-side 9-step anti-fraud confirmation state machine.
//!
//! Sequence (15s per step, total minimum >= 132s / >2 minutes):
//! - Step 1: Warning 1 (impersonation / telecom scam alert)
//! - Step 2: Quiz 1 (paired with Warning 1, click-to-submit, no Next button)
//! - Step 3: Warning 2 (privacy / OTP / payment screen control warning)
//! - Step 4: Quiz 2 (paired with Warning 2, click-to-submit, no Next button)
//! - Step 5: Warning 3 (self-account-only rule, never sign into stranger accounts)
//! - Step 6: Quiz 3 (paired with Warning 3, click-to-submit, no Next button)
//! - Step 7: Warning 4 (independent uncoached environment & personal liability)
//! - Step 8: Quiz 4 (paired with Warning 4, click-to-submit, no Next button)
//! - Step 9: One-shot manual >30-char punctuated declaration

use std::sync::{OnceLock, RwLock};

use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

pub const MOBILE_ANTIFRAUD_TOTAL_STEPS: u8 = 9;
pub const MOBILE_ANTIFRAUD_STAGE_SECONDS: u32 = 15;
pub const MOBILE_ANTIFRAUD_MIN_STEP_ELAPSED_SECS: u64 = 14;
pub const MOBILE_ANTIFRAUD_MIN_TOTAL_ELAPSED_SECS: u64 = 132;

static OBSERVED_CLIENT_COUNTRY: OnceLock<RwLock<Option<String>>> = OnceLock::new();

fn observed_country_slot() -> &'static RwLock<Option<String>> {
    OBSERVED_CLIENT_COUNTRY.get_or_init(|| RwLock::new(None))
}

/// Normalizes an ISO 3166-1 alpha-2 country code, rejecting placeholders (`XX`, `ZZ`, `T1`).
pub fn normalize_iso_country_code(raw: &str) -> Option<String> {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.len() != 2 || !upper.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    if matches!(upper.as_str(), "XX" | "ZZ" | "T1") {
        return None;
    }
    Some(upper)
}

/// Records the latest valid cloud-observed ISO country code for this client process.
pub fn record_observed_client_country(code: Option<&str>) {
    let Some(valid) = code.and_then(normalize_iso_country_code) else {
        return;
    };
    if let Ok(mut guard) = observed_country_slot().write() {
        *guard = Some(valid);
    }
}

/// Returns the latest cloud-observed ISO country code, if any.
pub fn observed_client_country() -> Option<String> {
    observed_country_slot()
        .read()
        .ok()
        .and_then(|guard| guard.clone())
}

/// Clears the cached cloud-observed ISO country code.
pub fn clear_observed_client_country() {
    if let Ok(mut guard) = observed_country_slot().write() {
        *guard = None;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AntiFraudLanguage {
    SimplifiedChinese,
    TraditionalChinese,
    English,
}

fn normalize_locale_tag(locale: Option<&str>) -> String {
    locale
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .replace('_', "-")
}

/// Returns `true` for any Simplified or Traditional Chinese locale tag (`zh`, `zh-*`).
pub fn is_chinese_locale(locale: Option<&str>) -> bool {
    let norm = normalize_locale_tag(locale);
    norm == "zh" || norm.starts_with("zh-")
}

/// Returns `true` for Traditional Chinese locale tags (`zh-tw`, `zh-hk`, `zh-mo`, `zh-hant*`).
pub fn is_traditional_chinese_locale(locale: Option<&str>) -> bool {
    let norm = normalize_locale_tag(locale);
    matches!(norm.as_str(), "zh-tw" | "zh-hk" | "zh-mo" | "zh-hant")
        || norm.starts_with("zh-hant-")
}

/// Returns `true` when the cloud-observed ISO country code belongs to China (`CN`, `HK`, `MO`, `TW`).
pub fn is_china_country_code(country_code: Option<&str>) -> bool {
    let Some(norm) = country_code.and_then(normalize_iso_country_code) else {
        return false;
    };
    matches!(norm.as_str(), "CN" | "HK" | "MO" | "TW")
}

/// Evaluates whether the 9-step mobile anti-fraud quiz applies:
/// Simplified/Traditional Chinese locale OR cloud-observed China IP (`CN`/`HK`/`MO`/`TW`).
pub fn requires_mobile_antifraud_quiz(
    locale: Option<&str>,
    observed_country_code: Option<&str>,
) -> bool {
    is_chinese_locale(locale) || is_china_country_code(observed_country_code)
}

/// Fail-closed variant for backend enforcement: an omitted/empty locale still requires the quiz
/// so legacy or tampered IPC callers cannot bypass the gate by omitting `locale`.
pub fn requires_mobile_antifraud_quiz_enforced(
    locale: Option<&str>,
    observed_country_code: Option<&str>,
) -> bool {
    let clean = locale.map(str::trim).unwrap_or("");
    if clean.is_empty() {
        return true;
    }
    requires_mobile_antifraud_quiz(Some(clean), observed_country_code)
}

fn resolve_antifraud_language(locale: Option<&str>) -> AntiFraudLanguage {
    let norm = normalize_locale_tag(locale);
    if is_traditional_chinese_locale(Some(&norm)) {
        AntiFraudLanguage::TraditionalChinese
    } else if norm.is_empty() || norm == "zh" || norm.starts_with("zh-") {
        AntiFraudLanguage::SimplifiedChinese
    } else {
        AntiFraudLanguage::English
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAntiFraudWarningView {
    pub step: u8,
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAntiFraudQuizOptionView {
    pub option_id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAntiFraudQuizView {
    pub step: u8,
    pub paired_warning_step: u8,
    pub question: String,
    pub options: Vec<MobileAntiFraudQuizOptionView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileHostAntiFraudChallengeView {
    pub challenge_id: String,
    pub stage_seconds: u32,
    pub total_stages: u32,
    pub required_phrase: String,
    pub mobile_self_account_only: bool,
    pub warnings: Vec<MobileAntiFraudWarningView>,
    pub quizzes: Vec<MobileAntiFraudQuizView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAntiFraudStepAdvanceView {
    pub current_step: u8,
    pub total_stages: u32,
    pub stage_seconds: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAntiFraudQuizSubmitView {
    pub passed: bool,
    pub advanced: bool,
    pub next_step: u8,
    pub remaining_seconds: u32,
}

#[derive(Debug, Clone)]
pub struct MobileAntiFraudQuizSecret {
    pub step: u8,
    pub correct_option_id: String,
}

#[derive(Debug, Clone)]
pub struct MobileHostAntiFraudChallengeState {
    pub challenge_id: String,
    pub required_phrase: String,
    pub current_step: u8,
    pub quiz_passed_step: Option<u8>,
    pub quizzes: Vec<MobileAntiFraudQuizSecret>,
    pub step_started_at: std::time::Instant,
    pub issued_at: std::time::Instant,
}

pub fn canonical_mobile_antifraud_declaration(os_label: &str, locale: Option<&str>) -> String {
    let lang = resolve_antifraud_language(locale);
    let norm_os = os_label.trim().to_ascii_lowercase();
    match lang {
        AntiFraudLanguage::SimplifiedChinese => match norm_os.as_str() {
            "ios" => {
                "我确认本次开启苹果被控完全由本人独立操作，绝非他人诱导，绝不登录陌生账号，谨防诈骗！"
                    .to_owned()
            }
            "ohos" | "harmonyos" => {
                "我确认本次开启鸿蒙被控完全由本人独立操作，绝非他人诱导，绝不登录陌生账号，谨防诈骗！"
                    .to_owned()
            }
            _ => {
                "我确认本次开启安卓被控完全由本人独立操作，绝非他人诱导，绝不登录陌生账号，谨防诈骗！"
                    .to_owned()
            }
        },
        AntiFraudLanguage::TraditionalChinese => match norm_os.as_str() {
            "ios" => {
                "我確認本次開啟蘋果被控完全由本人獨立操作，絕非他人誘導，絕不登入陌生帳號，謹防詐騙！"
                    .to_owned()
            }
            "ohos" | "harmonyos" => {
                "我確認本次開啟鴻蒙被控完全由本人獨立操作，絕非他人誘導，絕不登入陌生帳號，謹防詐騙！"
                    .to_owned()
            }
            _ => {
                "我確認本次開啟安卓被控完全由本人獨立操作，絕非他人誘導，絕不登入陌生帳號，謹防詐騙！"
                    .to_owned()
            }
        },
        AntiFraudLanguage::English => match norm_os.as_str() {
            "ios" => "I confirm I am enabling iPhone remote control myself, with no caller coaching, and I will never sign into another account!".to_owned(),
            "ohos" | "harmonyos" => "I confirm I am enabling HarmonyOS remote control myself, with no caller coaching, and I will never sign into another account!".to_owned(),
            _ => "I confirm I am enabling Android remote control myself, with no caller coaching, and I will never sign into another account!".to_owned(),
        },
    }
}

fn normalize_ascii_antifraud_declaration(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_ws = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

pub fn mobile_antifraud_declaration_matches(typed: &str, expected: &str) -> bool {
    let expected_trimmed = expected.trim();
    if expected_trimmed.is_empty() {
        return false;
    }
    if expected_trimmed.is_ascii() {
        let act = normalize_ascii_antifraud_declaration(typed);
        let exp = normalize_ascii_antifraud_declaration(expected_trimmed);
        return act.eq_ignore_ascii_case(&exp);
    }
    // Non-ASCII (e.g. zh-CN): strict exact match including full-width punctuation (no half-width fallback).
    typed.trim() == expected_trimmed
}

fn make_option_id() -> String {
    format!("opt_{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
}

struct QuizTemplate {
    step: u8,
    paired_warning_step: u8,
    question: &'static str,
    correct: &'static str,
    distractors: [&'static str; 3],
}

fn build_warnings_and_quiz_templates(
    lang: AntiFraudLanguage,
) -> (Vec<MobileAntiFraudWarningView>, Vec<QuizTemplate>) {
    match lang {
        AntiFraudLanguage::SimplifiedChinese => {
            let warnings = vec![
                MobileAntiFraudWarningView {
                    step: 1,
                    title: "防诈骗警钟 1/4：冒充官方与公检法必是诈骗".to_owned(),
                    body: "任何自称公检法、电商/航空/物流客服退赔、关闭“百万保障”或免密扣费、贷款征信修复、或领导亲友，诱导您安装远控软件、开启屏幕共享或手机被控的行为，100% 属于电信网络诈骗！官方机构与正规客服绝不会索要手机屏幕控制权。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 3,
                    title: "隐私与资金警示 2/4：验证码与支付画面完全暴露".to_owned(),
                    body: "开启手机被控后，远端不仅会实时看到您屏幕上的全部内容（包括短信验证码、微信/支付宝聊天、银行卡号与支付界面），还能直接代您点击、滑动、输入并操作手机内的任何应用，存在极高的资金被盗刷与隐私泄露风险。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 5,
                    title: "账号归属铁律 3/4：严禁登录他人账号或扫码代登".to_owned(),
                    body: "KuKu 官方手机端被控仅限登录您本人的 KuKu 账号自控名下设备，严禁跨账号协助！切勿在手机上登录陌生人提供的任何 KuKu 账号、扫描他人发来的登录二维码，或将您的账号密码/验证码告知他人——一旦登录对方账号，对方将立刻接管您的手机。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 7,
                    title: "独立环境与责任警示 4/4：严禁在语音指导下开启".to_owned(),
                    body: "开启前请立即核对周围与通话状态：您必须完全处于本人独立操作状态，未接通任何陌生电话、语音连麦、会议通话或聊天指导。凡通过语音一步步教您点击确认的行为均属诈骗操控；若执意在他人诱导下开启被控，相关隐私与财产损失后果须自行承担。".to_owned(),
                },
            ];
            let quizzes = vec![
                QuizTemplate {
                    step: 2,
                    paired_warning_step: 1,
                    question: "若有自称“官方客服”或“公检法人员”联系您，称需开启手机被控协助退款、取消百万保障或核查资金，正确做法是？",
                    correct: "这是 100% 电信网络诈骗，立即拒绝、挂断电话并取消开启被控",
                    distractors: [
                        "只要对方能报出我的姓名和订单号，就可以先开启被控配合处理",
                        "开启被控只是让对方看屏幕，不告诉密码就不会有资金损失",
                        "为避免被自动扣费，先按对方要求开启被控关闭服务再说",
                    ],
                },
                QuizTemplate {
                    step: 4,
                    paired_warning_step: 3,
                    question: "根据刚才的警示，开启手机端被控后，远端控制者实际上能够做什么？",
                    correct: "可实时看到短信验证码、聊天和支付页面，并可直接代为点击和操作手机应用",
                    distractors: [
                        "只能查看桌面，系统会自动屏蔽所有短信验证码和聊天内容",
                        "只能远程观看画面，绝不可能替我点击屏幕或操作手机里的软件",
                        "无法看到银行、微信或支付宝等涉及资金的界面",
                    ],
                },
                QuizTemplate {
                    step: 6,
                    paired_warning_step: 5,
                    question: "关于手机端被控的账号使用规则，以下哪种行为是安全的？",
                    correct: "只登录我本人专属的 KuKu 账号自控，绝不登录他人提供的账号或扫码",
                    distractors: [
                        "为方便“技术人员”远程排查，先临时登录对方发来的 KuKu 账号",
                        "把自己的 KuKu 账号密码发给对方，等对方远程操作完后再修改密码",
                        "只要对方说只是帮我办业务或领补贴，借用对方账号登录几分钟没关系",
                    ],
                },
                QuizTemplate {
                    step: 8,
                    paired_warning_step: 7,
                    question: "如果此刻正有人通过电话、微信语音或会议软件一步步教您点击本弹窗开启手机被控，您应当如何处理？",
                    correct: "立即中止开启流程并挂断通话，绝不在任何人语音指导下开启手机被控",
                    distractors: [
                        "继续按对方语音提示完成所有确认，等业务办完再手动关闭被控",
                        "把语音通话切到免提放在一旁，继续完成确认弹窗即可",
                        "只要对方还没让我直接输入转账密码，听从指导开启被控就是安全的",
                    ],
                },
            ];
            (warnings, quizzes)
        }
        AntiFraudLanguage::TraditionalChinese => {
            let warnings = vec![
                MobileAntiFraudWarningView {
                    step: 1,
                    title: "防詐騙警鐘 1/4：冒充官方與公檢法必是詐騙".to_owned(),
                    body: "任何自稱公檢法、電商/航空/物流客服退賠、取消「百萬保障」或免密扣款、貸款徵信修復、或主管親友，誘導您安裝遠控軟體、開啟螢幕分享或手機被控的行為，100% 屬於電信網路詐騙！官方機構與正規客服絕不會索要手機螢幕控制權。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 3,
                    title: "隱私與資金警示 2/4：驗證碼與支付畫面完全暴露".to_owned(),
                    body: "開啟手機被控後，遠端不僅會即時看到您螢幕上的全部內容（包括簡訊驗證碼、通訊軟體對話、銀行卡號與支付介面），還能直接代您點擊、滑動、輸入並操作手機內的任何應用程式，存在極高的資金遭盜刷與隱私外洩風險。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 5,
                    title: "帳號歸屬鐵律 3/4：嚴禁登入他人帳號或掃碼代登".to_owned(),
                    body: "KuKu 官方手機端被控僅限登入您本人的 KuKu 帳號自控名下裝置，嚴禁跨帳號協助！切勿在手機上登入陌生人提供的任何 KuKu 帳號、掃描他人傳來的登入 QR Code，或將您的帳號密碼/驗證碼告知他人——一旦登入對方帳號，對方將立刻接管您的手機。".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 7,
                    title: "獨立環境與責任警示 4/4：嚴禁在語音指導下開啟".to_owned(),
                    body: "開啟前請立即核對周遭與通話狀態：您必須完全處於本人獨立操作狀態，未接通任何陌生電話、語音通話、視訊會議或訊息指導。凡透過語音一步步教您點擊確認的行為均屬詐騙操控；若執意在他人誘導下開啟被控，相關隱私與財產損失後果須自行承擔。".to_owned(),
                },
            ];
            let quizzes = vec![
                QuizTemplate {
                    step: 2,
                    paired_warning_step: 1,
                    question: "若有自稱「官方客服」或「警檢機關人員」聯繫您，稱需開啟手機被控協助退款、取消保障方案或核查資金，正確做法是？",
                    correct: "這是 100% 電信網路詐騙，立即拒絕、掛斷電話並取消開啟被控",
                    distractors: [
                        "只要對方能報出我的姓名與訂單編號，就可以先開啟被控配合處理",
                        "開啟被控只是讓對方看螢幕，不告訴密碼就不會有資金損失",
                        "為避免被自動扣款，先按對方要求開啟被控關閉服務再說",
                    ],
                },
                QuizTemplate {
                    step: 4,
                    paired_warning_step: 3,
                    question: "根據剛才的警示，開啟手機端被控後，遠端控制者實際上能夠做什麼？",
                    correct: "可即時看到簡訊驗證碼、聊天與支付頁面，並可直接代為點擊與操作手機應用程式",
                    distractors: [
                        "只能查看桌面，系統會自動遮蔽所有簡訊驗證碼與聊天內容",
                        "只能遠端觀看畫面，絕不可能替我點擊螢幕或操作手機裡的軟體",
                        "無法看到銀行、行動支付等涉及資金的介面",
                    ],
                },
                QuizTemplate {
                    step: 6,
                    paired_warning_step: 5,
                    question: "關於手機端被控的帳號使用規則，以下哪種行為是安全的？",
                    correct: "只登入我本人專屬的 KuKu 帳號自控，絕不登入他人提供的帳號或掃碼",
                    distractors: [
                        "為方便「技術人員」遠端排查，先臨時登入對方傳來的 KuKu 帳號",
                        "把自己的 KuKu 帳號密碼發給對方，等對方遠端操作完後再修改密碼",
                        "只要對方說只是幫我辦業務或領補助，借用對方帳號登入幾分鐘沒關係",
                    ],
                },
                QuizTemplate {
                    step: 8,
                    paired_warning_step: 7,
                    question: "如果此刻正有人透過電話、語音通話或會議軟體一步步教您點擊本視窗開啟手機被控，您應當如何處理？",
                    correct: "立即中止開啟流程並掛斷通話，絕不在任何人語音指導下開啟手機被控",
                    distractors: [
                        "繼續按對方語音提示完成所有確認，等業務辦完再手動關閉被控",
                        "把語音通話切到擴音放在一旁，繼續完成確認視窗即可",
                        "只要對方還沒讓我直接輸入轉帳密碼，聽從指導開啟被控就是安全的",
                    ],
                },
            ];
            (warnings, quizzes)
        }
        AntiFraudLanguage::English => {
            let warnings = vec![
                MobileAntiFraudWarningView {
                    step: 1,
                    title: "Scam Alert 1/4: Official & Police Impersonation".to_owned(),
                    body: "Anyone claiming to be police, customer support refunds, insurance cancellation, loan/credit agents, or colleagues asking you to install remote tools, share your screen, or enable mobile remote control is 100% a telecom scam! Legitimate officials never ask for screen control.".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 3,
                    title: "Privacy & Financial Risk 2/4: Full Screen & Input Exposure".to_owned(),
                    body: "Once mobile hosting is active, the remote controller can view everything on your screen in real time—including SMS OTP codes, private chats, card numbers, and payment apps—and can tap, swipe, and operate any app on your behalf.".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 5,
                    title: "Account Ownership Rule 3/4: Never Sign Into Another Account".to_owned(),
                    body: "Official KuKu mobile hosting only permits controlling your own device under your own KuKu account. Cross-account assistance is disabled! Never sign into any KuKu account provided by someone else, scan their login QR code, or share your password or OTP.".to_owned(),
                },
                MobileAntiFraudWarningView {
                    step: 7,
                    title: "Independent Action 4/4: No Voice Coaching & Liability".to_owned(),
                    body: "Check your surroundings and active calls now: you must be acting completely alone with no phone call, voice chat, or online meeting coaching you step-by-step. Anyone guiding you through these prompts is running a scam, and you bear full responsibility if you proceed under coaching.".to_owned(),
                },
            ];
            let quizzes = vec![
                QuizTemplate {
                    step: 2,
                    paired_warning_step: 1,
                    question: "If someone claiming to be 'official support' or 'police' asks you to enable phone remote control for a refund, cancellation, or fund check, what should you do?",
                    correct: "Treat it as a 100% scam, refuse immediately, hang up, and cancel hosting",
                    distractors: [
                        "Enable remote control if they already know my name and order number",
                        "Allow it since they can only watch and cannot cause financial loss without my PIN",
                        "Follow their instructions first so my account won't be auto-charged",
                    ],
                },
                QuizTemplate {
                    step: 4,
                    paired_warning_step: 3,
                    question: "Based on the warning you just read, what can a remote controller actually do once mobile hosting is enabled?",
                    correct: "See SMS OTP codes, chats, and payment screens in real time, and tap or operate apps directly",
                    distractors: [
                        "Only view the home screen because OS automatically blurs SMS OTPs and chats",
                        "Only watch the screen passively without being able to tap or control any app",
                        "Never see banking, payment, or messaging apps on the phone",
                    ],
                },
                QuizTemplate {
                    step: 6,
                    paired_warning_step: 5,
                    question: "Which account practice is safe when using KuKu mobile remote hosting?",
                    correct: "Only sign into my own personal KuKu account and never use anyone else's account or QR code",
                    distractors: [
                        "Sign into a temporary KuKu account sent by 'tech support' for troubleshooting",
                        "Send my KuKu password to someone else and change it after they finish",
                        "Borrow a stranger's KuKu account for a few minutes to claim a subsidy",
                    ],
                },
                QuizTemplate {
                    step: 8,
                    paired_warning_step: 7,
                    question: "If someone is currently on a call, voice chat, or meeting guiding you through tapping these confirmation prompts, what must you do?",
                    correct: "Abort immediately and hang up; never enable mobile hosting under anyone's voice guidance",
                    distractors: [
                        "Keep following their voice steps and turn off hosting once the task finishes",
                        "Put the voice call on speaker and finish the confirmation dialog anyway",
                        "Continue as long as they haven't asked me to type my bank transfer PIN yet",
                    ],
                },
            ];
            (warnings, quizzes)
        }
    }
}

pub fn create_challenge(
    os_label: &str,
    locale: Option<&str>,
    mobile_self_account_only: bool,
) -> (
    MobileHostAntiFraudChallengeState,
    MobileHostAntiFraudChallengeView,
) {
    let lang = resolve_antifraud_language(locale);
    let phrase = canonical_mobile_antifraud_declaration(os_label, locale);
    let challenge_id = format!("mafc_{}", &uuid::Uuid::new_v4().simple().to_string()[..16]);

    let (warnings, quiz_templates) = build_warnings_and_quiz_templates(lang);
    let mut rng = rand::rng();
    let mut quiz_views = Vec::with_capacity(quiz_templates.len());
    let mut quiz_secrets = Vec::with_capacity(quiz_templates.len());

    for tpl in quiz_templates {
        let correct_id = make_option_id();
        let mut options = Vec::with_capacity(4);
        options.push(MobileAntiFraudQuizOptionView {
            option_id: correct_id.clone(),
            label: tpl.correct.to_owned(),
        });
        for distractor in tpl.distractors {
            options.push(MobileAntiFraudQuizOptionView {
                option_id: make_option_id(),
                label: distractor.to_owned(),
            });
        }
        options.shuffle(&mut rng);
        quiz_views.push(MobileAntiFraudQuizView {
            step: tpl.step,
            paired_warning_step: tpl.paired_warning_step,
            question: tpl.question.to_owned(),
            options,
        });
        quiz_secrets.push(MobileAntiFraudQuizSecret {
            step: tpl.step,
            correct_option_id: correct_id,
        });
    }

    let now = std::time::Instant::now();
    let state = MobileHostAntiFraudChallengeState {
        challenge_id: challenge_id.clone(),
        required_phrase: phrase.clone(),
        current_step: 1,
        quiz_passed_step: None,
        quizzes: quiz_secrets,
        step_started_at: now,
        issued_at: now,
    };
    let view = MobileHostAntiFraudChallengeView {
        challenge_id,
        stage_seconds: MOBILE_ANTIFRAUD_STAGE_SECONDS,
        total_stages: u32::from(MOBILE_ANTIFRAUD_TOTAL_STEPS),
        required_phrase: phrase,
        mobile_self_account_only,
        warnings,
        quizzes: quiz_views,
    };
    (state, view)
}

pub fn advance_step(
    slot: &mut Option<MobileHostAntiFraudChallengeState>,
    challenge_id: &str,
    step: u8,
) -> Result<MobileAntiFraudStepAdvanceView, String> {
    let Some(state) = slot.as_mut() else {
        return Err(
            "MOBILE_ANTIFRAUD_CHALLENGE_EXPIRED: 反诈授权状态已失效，请从第 1 步重新开始"
                .into(),
        );
    };
    let given_id = challenge_id.trim();
    if given_id.is_empty() || given_id != state.challenge_id {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_CHALLENGE_EXPIRED: 反诈授权状态已失效，请从第 1 步重新开始"
                .into(),
        );
    }
    if state.current_step != step || step == 0 || step >= MOBILE_ANTIFRAUD_TOTAL_STEPS {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_STEP_INVALID: 反诈确认步骤异常，流程已重置，请从第 1 步重新开始"
                .into(),
        );
    }
    if step.is_multiple_of(2) && state.quiz_passed_step != Some(step) {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_STEP_INVALID: 请先完成当前反诈选择题后再进入下一步".into(),
        );
    }
    if state.step_started_at.elapsed()
        < std::time::Duration::from_secs(MOBILE_ANTIFRAUD_MIN_STEP_ELAPSED_SECS)
    {
        return Err(
            "MOBILE_ANTIFRAUD_TIMER_INCOMPLETE: 当前步骤 15 秒倒计时尚未结束，请继续阅读后再继续"
                .into(),
        );
    }
    state.current_step = step + 1;
    state.quiz_passed_step = None;
    state.step_started_at = std::time::Instant::now();
    Ok(MobileAntiFraudStepAdvanceView {
        current_step: state.current_step,
        total_stages: u32::from(MOBILE_ANTIFRAUD_TOTAL_STEPS),
        stage_seconds: MOBILE_ANTIFRAUD_STAGE_SECONDS,
    })
}

pub fn submit_quiz(
    slot: &mut Option<MobileHostAntiFraudChallengeState>,
    challenge_id: &str,
    step: u8,
    option_id: &str,
) -> Result<MobileAntiFraudQuizSubmitView, String> {
    let Some(state) = slot.as_mut() else {
        return Err(
            "MOBILE_ANTIFRAUD_CHALLENGE_EXPIRED: 反诈授权状态已失效，请从第 1 步重新开始"
                .into(),
        );
    };
    let given_id = challenge_id.trim();
    if given_id.is_empty() || given_id != state.challenge_id {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_CHALLENGE_EXPIRED: 反诈授权状态已失效，请从第 1 步重新开始"
                .into(),
        );
    }
    if state.current_step != step
        || !matches!(step, 2 | 4 | 6 | 8)
        || state.quiz_passed_step.is_some()
    {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_STEP_INVALID: 反诈答题状态异常，流程已终止，请从第 1 步重新开始"
                .into(),
        );
    }
    let Some(secret) = state.quizzes.iter().find(|q| q.step == step) else {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_STEP_INVALID: 反诈题目状态缺失，请从第 1 步重新开始".into(),
        );
    };
    if option_id.trim() != secret.correct_option_id {
        *slot = None;
        return Err(
            "MOBILE_ANTIFRAUD_QUIZ_WRONG: 反诈选择题回答错误！本次手机被控授权已终止，请重读反诈警示后从第 1 步重新开始"
                .into(),
        );
    }

    let elapsed = state.step_started_at.elapsed();
    if elapsed >= std::time::Duration::from_secs(MOBILE_ANTIFRAUD_MIN_STEP_ELAPSED_SECS) {
        state.current_step = step + 1;
        state.quiz_passed_step = None;
        state.step_started_at = std::time::Instant::now();
        return Ok(MobileAntiFraudQuizSubmitView {
            passed: true,
            advanced: true,
            next_step: state.current_step,
            remaining_seconds: 0,
        });
    }

    state.quiz_passed_step = Some(step);
    let remaining_seconds = MOBILE_ANTIFRAUD_STAGE_SECONDS
        .saturating_sub(elapsed.as_secs() as u32)
        .max(1);
    Ok(MobileAntiFraudQuizSubmitView {
        passed: true,
        advanced: false,
        next_step: step,
        remaining_seconds,
    })
}

pub fn verify_and_consume(
    slot: &mut Option<MobileHostAntiFraudChallengeState>,
    challenge_id: Option<&str>,
    declaration: Option<&str>,
) -> Result<(), String> {
    let stored = slot.take().ok_or_else(|| {
        "MOBILE_ANTIFRAUD_CHALLENGE_REQUIRED: 请完整完成 9 步反诈警示、答题并输入确认声明后再开启手机端被控"
            .to_owned()
    })?;
    let given_id = challenge_id.map(str::trim).unwrap_or("");
    if given_id.is_empty() || given_id != stored.challenge_id {
        return Err(
            "MOBILE_ANTIFRAUD_CHALLENGE_EXPIRED: 反诈授权状态已失效，请从第 1 步重新开始"
                .into(),
        );
    }
    if stored.current_step != MOBILE_ANTIFRAUD_TOTAL_STEPS {
        return Err(
            "MOBILE_ANTIFRAUD_STEP_INVALID: 9 步反诈确认流程尚未全部完成，请从第 1 步重新开始"
                .into(),
        );
    }
    if stored.step_started_at.elapsed()
        < std::time::Duration::from_secs(MOBILE_ANTIFRAUD_MIN_STEP_ELAPSED_SECS)
        || stored.issued_at.elapsed()
            < std::time::Duration::from_secs(MOBILE_ANTIFRAUD_MIN_TOTAL_ELAPSED_SECS)
    {
        return Err(
            "MOBILE_ANTIFRAUD_TIMER_INCOMPLETE: 9 步 15 秒反诈阅读倒计时尚未全部完成，请从第 1 步重新开始"
                .into(),
        );
    }
    let given_decl = declaration.map(str::trim).unwrap_or("");
    if !mobile_antifraud_declaration_matches(given_decl, &stored.required_phrase) {
        return Err(
            "MOBILE_ANTIFRAUD_DECLARATION_MISMATCH: 第 9 步确认声明字词或标点符号与要求不一致（仅限一次输入机会），请从第 1 步重新开始"
                .into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn declaration_is_over_30_chars_with_strict_punctuation() {
        for os in ["android", "ios", "ohos"] {
            let zh = canonical_mobile_antifraud_declaration(os, Some("zh-CN"));
            let zh_default = canonical_mobile_antifraud_declaration(os, None);
            let en = canonical_mobile_antifraud_declaration(os, Some("en-US"));
            assert_eq!(zh, zh_default);
            assert!(zh.chars().count() > 30, "zh too short for {os}: {zh}");
            assert!(zh.contains('，') && zh.contains('！'));
            assert!(en.chars().count() > 30, "en too short for {os}: {en}");
            assert!(en.is_ascii());
            assert!(en.contains(',') && en.contains('!'));

            assert!(mobile_antifraud_declaration_matches(&zh, &zh));
            // Half-width punctuation must NOT match Chinese full-width punctuation
            let half_punct = zh.replace('，', ",").replace('！', "!");
            assert!(!mobile_antifraud_declaration_matches(&half_punct, &zh));
            // Missing punctuation must fail
            let no_punct = zh.replace('！', "");
            assert!(!mobile_antifraud_declaration_matches(&no_punct, &zh));
        }

        let en_android = canonical_mobile_antifraud_declaration("android", Some("en-US"));
        assert!(mobile_antifraud_declaration_matches(
            "  i confirm i am enabling android remote control myself, with no caller coaching, and i will never sign into another account! ",
            &en_android
        ));
        assert!(!mobile_antifraud_declaration_matches(
            &en_android.replace('!', ""),
            &en_android
        ));
        assert!(!mobile_antifraud_declaration_matches(
            &en_android.replace(',', ""),
            &en_android
        ));
    }

    #[test]
    fn challenge_creates_4_warnings_and_4_shuffled_quizzes_without_leaking_answers() {
        let (state, view) = create_challenge("android", Some("zh-CN"), true);
        assert_eq!(view.total_stages, 9);
        assert_eq!(view.stage_seconds, 15);
        assert_eq!(view.warnings.len(), 4);
        assert_eq!(view.quizzes.len(), 4);
        assert_eq!(state.quizzes.len(), 4);
        assert_eq!(
            view.warnings.iter().map(|w| w.step).collect::<Vec<_>>(),
            vec![1, 3, 5, 7]
        );
        assert_eq!(
            view.quizzes.iter().map(|q| q.step).collect::<Vec<_>>(),
            vec![2, 4, 6, 8]
        );
        for (q, sec) in view.quizzes.iter().zip(state.quizzes.iter()) {
            assert_eq!(q.options.len(), 4);
            assert!(q.options.iter().any(|o| o.option_id == sec.correct_option_id));
        }
    }

    #[test]
    fn wrong_quiz_answer_destroys_challenge_immediately() {
        let (state, view) = create_challenge("android", Some("zh-CN"), true);
        let cid = view.challenge_id.clone();
        let mut slot = Some(state);

        // Advance step 1 -> 2 after 15s
        slot.as_mut().unwrap().step_started_at = Instant::now() - Duration::from_secs(16);
        let adv = advance_step(&mut slot, &cid, 1).expect("step 1 -> 2");
        assert_eq!(adv.current_step, 2);

        let q1 = &view.quizzes[0];
        let sec1 = slot
            .as_ref()
            .unwrap()
            .quizzes
            .iter()
            .find(|s| s.step == 2)
            .unwrap()
            .correct_option_id
            .clone();
        let wrong_id = q1
            .options
            .iter()
            .find(|o| o.option_id != sec1)
            .unwrap()
            .option_id
            .clone();

        let err = submit_quiz(&mut slot, &cid, 2, &wrong_id).unwrap_err();
        assert!(err.contains("MOBILE_ANTIFRAUD_QUIZ_WRONG"));
        assert!(slot.is_none(), "wrong quiz answer must immediately destroy state");
    }

    #[test]
    fn early_right_quiz_answer_locks_until_timer_then_advances_and_step9_is_one_shot() {
        let (state, view) = create_challenge("ios", Some("zh-CN"), true);
        let cid = view.challenge_id.clone();
        let required_phrase = view.required_phrase.clone();
        let mut slot = Some(state);

        for step in 1..=8u8 {
            if step % 2 == 1 {
                // Early advance fails without destroying
                let early = advance_step(&mut slot, &cid, step).unwrap_err();
                assert!(early.contains("MOBILE_ANTIFRAUD_TIMER_INCOMPLETE"));
                assert!(slot.is_some());

                slot.as_mut().unwrap().step_started_at =
                    Instant::now() - Duration::from_secs(15);
                let adv = advance_step(&mut slot, &cid, step).expect("advance warning");
                assert_eq!(adv.current_step, step + 1);
            } else {
                let correct_id = slot
                    .as_ref()
                    .unwrap()
                    .quizzes
                    .iter()
                    .find(|s| s.step == step)
                    .unwrap()
                    .correct_option_id
                    .clone();
                // Submit immediately (< 14s): passes but does not advance yet
                let res = submit_quiz(&mut slot, &cid, step, &correct_id).expect("right early");
                assert!(res.passed);
                assert!(!res.advanced);
                assert!(res.remaining_seconds >= 1);

                // Second quiz submission on same step fails and destroys if attempted
                assert!(advance_step(&mut slot, &cid, step)
                    .unwrap_err()
                    .contains("MOBILE_ANTIFRAUD_TIMER_INCOMPLETE"));

                // Wait 15s -> advance succeeds
                slot.as_mut().unwrap().step_started_at =
                    Instant::now() - Duration::from_secs(15);
                let adv = advance_step(&mut slot, &cid, step).expect("advance after quiz wait");
                assert_eq!(adv.current_step, step + 1);
            }
        }

        // Now at step 9, backdate step_started_at and issued_at (>132s)
        slot.as_mut().unwrap().step_started_at = Instant::now() - Duration::from_secs(16);
        slot.as_mut().unwrap().issued_at = Instant::now() - Duration::from_secs(136);

        // One-shot failure (missing exclamation mark) destroys state immediately
        let mut wrong_slot = slot.clone();
        let err = verify_and_consume(
            &mut wrong_slot,
            Some(&cid),
            Some(&required_phrase.replace('！', "")),
        )
        .unwrap_err();
        assert!(err.contains("MOBILE_ANTIFRAUD_DECLARATION_MISMATCH"));
        assert!(wrong_slot.is_none());
        // Cannot retry with correct text
        assert!(verify_and_consume(&mut wrong_slot, Some(&cid), Some(&required_phrase))
            .unwrap_err()
            .contains("MOBILE_ANTIFRAUD_CHALLENGE_REQUIRED"));

        // Exact match succeeds once
        assert!(verify_and_consume(&mut slot, Some(&cid), Some(&required_phrase)).is_ok());
        // Replay rejected
        assert!(verify_and_consume(&mut slot, Some(&cid), Some(&required_phrase)).is_err());
    }

    #[test]
    fn locale_and_country_scoping_matrix_works_strictly() {
        for loc in [
            "zh",
            "zh-CN",
            "zh_CN",
            "zh-Hans",
            "zh-SG",
            "zh-TW",
            "zh_TW",
            "zh-HK",
            "zh-MO",
            "zh-Hant",
            "zh-Hant-TW",
        ] {
            assert!(is_chinese_locale(Some(loc)), "expected Chinese locale for {loc}");
            assert!(requires_mobile_antifraud_quiz(Some(loc), Some("US")));
            assert!(requires_mobile_antifraud_quiz_enforced(Some(loc), Some("US")));
        }
        for loc in ["en-US", "ja-JP", "ko-KR", "fr-FR", ""] {
            assert!(!is_chinese_locale(Some(loc)), "unexpected Chinese locale for {loc}");
        }
        assert!(!is_chinese_locale(None));

        for cc in ["CN", "cn", "HK", "hk", "MO", "TW"] {
            assert!(is_china_country_code(Some(cc)), "expected China IP for {cc}");
            assert!(requires_mobile_antifraud_quiz(Some("en-US"), Some(cc)));
            assert!(requires_mobile_antifraud_quiz_enforced(Some("en-US"), Some(cc)));
        }
        for cc in ["US", "JP", "SG", "GB", "XX", "ZZ", "T1", ""] {
            assert!(!is_china_country_code(Some(cc)), "unexpected China IP for {cc}");
        }
        assert!(!is_china_country_code(None));

        // Non-Chinese + non-China IP is exempt
        assert!(!requires_mobile_antifraud_quiz(Some("en-US"), Some("US")));
        assert!(!requires_mobile_antifraud_quiz(Some("ja-JP"), Some("JP")));
        assert!(!requires_mobile_antifraud_quiz(Some("en-US"), None));
        assert!(!requires_mobile_antifraud_quiz_enforced(Some("en-US"), Some("US")));
        assert!(!requires_mobile_antifraud_quiz_enforced(Some("ja-JP"), Some("JP")));
        // Omitted locale fails closed on enforced backend check
        assert!(requires_mobile_antifraud_quiz_enforced(None, Some("US")));
        assert!(requires_mobile_antifraud_quiz_enforced(Some("  "), Some("US")));
    }

    #[test]
    fn traditional_chinese_challenge_uses_traditional_text_and_strict_punctuation() {
        for os in ["android", "ios", "ohos"] {
            let zh_tw = canonical_mobile_antifraud_declaration(os, Some("zh-TW"));
            assert!(zh_tw.chars().count() > 30);
            assert!(zh_tw.contains('，') && zh_tw.contains('！'));
            assert!(zh_tw.contains("確認") && zh_tw.contains("登入") && zh_tw.contains("詐騙"));
            assert!(mobile_antifraud_declaration_matches(&zh_tw, &zh_tw));
            let half = zh_tw.replace('，', ",").replace('！', "!");
            assert!(!mobile_antifraud_declaration_matches(&half, &zh_tw));
        }
        let (_state, view) = create_challenge("android", Some("zh-Hant-HK"), true);
        assert_eq!(view.warnings.len(), 4);
        assert_eq!(view.quizzes.len(), 4);
        assert!(view.warnings[0].title.contains("詐騙"));
        assert!(view.required_phrase.contains("確認"));
    }

    #[test]
    fn observed_country_cache_normalizes_and_rejects_placeholders() {
        static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = TEST_LOCK.lock().unwrap();
        clear_observed_client_country();
        assert_eq!(observed_client_country(), None);

        record_observed_client_country(Some("cn"));
        assert_eq!(observed_client_country().as_deref(), Some("CN"));

        // Invalid or placeholder codes must not overwrite a valid country
        for bad in ["XX", "ZZ", "T1", "USA", "1", ""] {
            record_observed_client_country(Some(bad));
            assert_eq!(observed_client_country().as_deref(), Some("CN"));
        }

        record_observed_client_country(Some("us"));
        assert_eq!(observed_client_country().as_deref(), Some("US"));
        clear_observed_client_country();
    }
}
