package com.kukuvm.remote.agent

import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Local agent privacy shield that detects sensitive banking, payment, SMS/OTP, and credential
 * confirmation screens using ONLY `AccessibilityEvent.packageName` and `className` metadata
 * (strictly keeping `canRetrieveWindowContent="false"`).
 *
 * When active during a remote session:
 * - Screen capture dispatch drops frames so banking/OTP/password views are never streamed.
 * - Remote touch, scroll, and navigation injection are paused until the foreground leaves the
 *   sensitive surface.
 */
object SensitiveAppPrivacyShield {
    private val enabled = AtomicBoolean(true)
    private val shieldActive = AtomicBoolean(false)

    @Volatile
    private var activeSensitiveLabel: String = ""

    private val exactSensitivePackages = setOf(
        "com.eg.android.alipaygphone",
        "com.unionpay",
        "cn.gov.pbc.dcep",
        "com.icbc",
        "com.icbc.iphoneclient",
        "com.chinamworld.main",
        "com.android.bankabc",
        "com.boc.bocop.activity",
        "com.chinamworld.bocmbci",
        "com.bankcomm.maidanba",
        "com.bankcomm.bankcomm",
        "cmb.pb",
        "com.cmbchina.ccd.pluto.cmbactivity",
        "com.pingan.paces.ccms",
        "com.pingan.lifeinsurance",
        "com.cib.cibmb",
        "com.spdb.mobilebank.per",
        "com.ecitic.bank.mobile",
        "com.cebbank.ebank",
        "com.psbc.mbank",
        "com.hx.bank",
        "com.hxb.mobile.bank",
        "com.cgbchina.xpt",
        "cn.com.cmbc.newmbank",
        "com.bosc.mobilebank",
        "com.paypal.android.p2pmobile",
        "com.venmo",
        "com.squareup.cash",
        "com.revolut.revolut",
        "com.transferwise.android",
        "com.android.mms",
        "com.google.android.apps.messaging",
        "com.samsung.android.messaging",
        "com.huawei.message",
        "com.hihonor.mms",
        "com.miui.mms",
        "com.oppo.mms",
        "com.coloros.mms",
        "com.vivo.mms",
        "com.google.android.apps.authenticator2",
        "com.azure.authenticator",
        "com.authy.authy",
        "com.agilebits.onepassword",
        "com.x8bit.bitwarden",
        "keepass2android.keepass2android",
        "org.keepassdroid",
    )

    private val bankPackagePrefixes = listOf(
        "com.icbc",
        "com.chinamworld",
        "com.android.bankabc",
        "com.boc",
        "com.bankcomm",
        "cmb.pb",
        "com.pingan",
        "com.cib",
        "com.spdb",
        "com.ecitic",
        "com.cebbank",
        "com.psbc",
        "com.hx",
        "com.hxb",
        "com.cgbchina",
        "com.cmbc",
        "com.bosc",
        "com.bank",
        "com.paypal",
        "com.venmo",
        "com.squareup.cash",
        "com.revolut",
        "com.wise",
        "keepass2android",
    )

    private val wechatPayClassKeywords = listOf(
        "wallet",
        "pay",
        "remit",
        "luckymoney",
        "offline",
        "mall",
        "collect",
        "pwd",
        "fingerprint",
        "bank",
    )

    private val systemCredentialClassKeywords = listOf(
        "confirmdevicecredential",
        "biometricprompt",
        "keyguardconfirm",
        "grantpermissionsactivity",
    )

    fun isEnabled(): Boolean = enabled.get()

    fun isShieldActive(): Boolean = enabled.get() && shieldActive.get()

    fun currentLabel(): String = activeSensitiveLabel.ifBlank { "敏感应用" }

    fun setEnabled(value: Boolean): Boolean {
        val prevEnabled = enabled.getAndSet(value)
        if (!value) {
            val wasActive = shieldActive.getAndSet(false)
            activeSensitiveLabel = ""
            return wasActive
        }
        return prevEnabled != value
    }

    fun reset(): Boolean {
        val wasActive = shieldActive.getAndSet(false)
        activeSensitiveLabel = ""
        return wasActive
    }

    /**
     * Evaluates a foreground `TYPE_WINDOW_STATE_CHANGED` package + class pair and returns
     * `true` if `isShieldActive()` transitioned.
     */
    fun onForegroundWindowChanged(packageName: String?, className: String?): Boolean {
        if (!enabled.get()) {
            val wasActive = shieldActive.getAndSet(false)
            activeSensitiveLabel = ""
            return wasActive
        }
        val pkg = packageName?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (pkg.isEmpty()) {
            return false
        }
        val cls = className?.trim()?.lowercase(Locale.ROOT).orEmpty()
        val matchedLabel = classifySensitiveSurface(pkg, cls)
        val nextActive = matchedLabel != null
        activeSensitiveLabel = matchedLabel ?: ""
        val prevActive = shieldActive.getAndSet(nextActive)
        return prevActive != nextActive
    }

    private fun classifySensitiveSurface(pkg: String, cls: String): String? {
        if (pkg == "com.eg.android.alipaygphone") return "支付宝"
        if (pkg == "com.unionpay") return "云闪付"
        if (pkg == "cn.gov.pbc.dcep") return "数字人民币"
        if (pkg == "com.tencent.mm") {
            return if (wechatPayClassKeywords.any { cls.contains(it) }) {
                "微信支付"
            } else {
                null
            }
        }
        if (systemCredentialClassKeywords.any { cls.contains(it) }) {
            return "系统密码/生物验证"
        }
        if (pkg.contains("mms") || pkg.contains("messaging") || pkg == "com.huawei.message") {
            return "短信/验证码"
        }
        if (pkg.contains("authenticator") ||
            pkg.contains("authy") ||
            pkg.contains("onepassword") ||
            pkg.contains("bitwarden") ||
            pkg.contains("keepass")
        ) {
            return "身份令牌/密码库"
        }
        if (exactSensitivePackages.contains(pkg) ||
            bankPackagePrefixes.any { pkg.startsWith(it) }
        ) {
            return "手机银行/金融应用"
        }
        return null
    }
}
