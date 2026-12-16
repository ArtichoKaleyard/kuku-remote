package com.kukuvm.remote

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Generates a hardware-backed (TEE / StrongBox where available) ECDSA P-256 session protection
 * key in `AndroidKeyStore` bound to the local session `jkt` thumbprint, allowing the user's
 * cloud device directory to display hardware session protection status.
 */
object KukuKeyAttestationBridge {
    private const val TAG = "KukuKeyAttestBridge"
    private const val KEY_ALIAS = "kuku_session_ak_v1"
    private const val JKT_FILENAME = "session_pop.jkt"
    private const val ATTEST_FILENAME = "session_hw_attest.json"
    private val started = AtomicBoolean(false)

    @JvmStatic
    fun attach(context: Context) {
        val appCtx = context.applicationContext ?: context
        if (!started.compareAndSet(false, true)) {
            return
        }
        Thread({
            try {
                runAttestationSyncLoop(appCtx)
            } catch (t: Throwable) {
                Log.w(TAG, "Hardware session protection sync skipped: ${t.message}")
            }
        }, "kuku-session-hw-attest").apply {
            isDaemon = true
            start()
        }
    }

    private fun runAttestationSyncLoop(context: Context) {
        val filesDir = context.filesDir ?: return
        val jktFile = File(filesDir, JKT_FILENAME)
        var jkt = ""
        for (_attempt in 0 until 40) {
            jkt = runCatching { jktFile.readText(Charsets.UTF_8).trim() }.getOrDefault("")
            if (jkt.length >= 16) {
                break
            }
            runCatching { Thread.sleep(150L) }
        }
        if (jkt.length < 16) {
            return
        }

        val attestFile = File(filesDir, ATTEST_FILENAME)
        val pkgName = context.packageName.orEmpty()
        val existing = runCatching {
            if (attestFile.isFile) JSONObject(attestFile.readText(Charsets.UTF_8)) else null
        }.getOrNull()
        val existingJkt = existing?.optString("jkt", "") ?: ""
        val existingPkg = existing?.optString("package_name", "") ?: ""
        val existingCerts = existing?.optJSONArray("certs_b64")
        if (existingJkt == jkt && existingPkg == pkgName && existingCerts != null && existingCerts.length() >= 2) {
            return
        }

        val certsB64 = generateAttestationCertChain(jkt)
        val payload = JSONObject().apply {
            put("jkt", jkt)
            put("package_name", pkgName)
            put("certs_b64", JSONArray(certsB64))
        }
        val tmpFile = File(filesDir, "$ATTEST_FILENAME.tmp")
        runCatching {
            tmpFile.writeText(payload.toString(), Charsets.UTF_8)
            if (!tmpFile.renameTo(attestFile)) {
                attestFile.writeText(payload.toString(), Charsets.UTF_8)
                tmpFile.delete()
            }
        }
    }

    private fun generateAttestationCertChain(jkt: String): List<String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return emptyList()
        }
        val challenge = "kuku-ak-v1:$jkt".toByteArray(Charsets.UTF_8)
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        runCatching {
            if (ks.containsAlias(KEY_ALIAS)) {
                ks.deleteEntry(KEY_ALIAS)
            }
        }

        val generated = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            generateKeyPairWithChallenge(challenge, tryStrongBox = true)
                || generateKeyPairWithChallenge(challenge, tryStrongBox = false)
        } else {
            generateKeyPairWithChallenge(challenge, tryStrongBox = false)
        }
        if (!generated) {
            return emptyList()
        }

        val chain = runCatching { ks.getCertificateChain(KEY_ALIAS) }.getOrNull() ?: return emptyList()
        val out = ArrayList<String>(chain.size)
        for (cert in chain) {
            val encoded = runCatching { cert.encoded }.getOrNull() ?: continue
            out.add(Base64.encodeToString(encoded, Base64.NO_WRAP))
        }
        return out
    }

    private fun generateKeyPairWithChallenge(challenge: ByteArray, tryStrongBox: Boolean): Boolean {
        return runCatching {
            val kpg = KeyPairGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_EC,
                "AndroidKeyStore",
            )
            val builder = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setAttestationChallenge(challenge)
            if (tryStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                builder.setIsStrongBoxBacked(true)
            }
            kpg.initialize(builder.build())
            kpg.generateKeyPair()
            true
        }.getOrDefault(false)
    }
}
