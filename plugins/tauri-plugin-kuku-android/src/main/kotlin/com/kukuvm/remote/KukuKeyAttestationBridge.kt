package com.kukuvm.remote

import android.content.Context
import android.os.Build
import android.provider.Settings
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
        runCatching { writeInitialHardwareMetadataIfMissing(appCtx) }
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

    private fun resolveCandidateDirs(context: Context): List<File> {
        val candidates = ArrayList<File>(2)
        val dataDir = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            runCatching { context.dataDir }.getOrNull()
        } else {
            runCatching { context.filesDir?.parentFile }.getOrNull()
        }
        if (dataDir != null) {
            candidates.add(dataDir)
        }
        val filesDir = runCatching { context.filesDir }.getOrNull()
        if (filesDir != null && candidates.none { it.absolutePath == filesDir.absolutePath }) {
            candidates.add(filesDir)
        }
        return candidates
    }

    private fun readDeviceModelLabel(): String {
        return listOf(Build.MANUFACTURER.orEmpty(), Build.MODEL.orEmpty())
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .joinToString(" ")
    }

    private fun readAndroidId(context: Context): String {
        return runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID).orEmpty()
        }.getOrDefault("")
    }

    private fun writeAttestPayloadAtomically(dirs: List<File>, payloadStr: String) {
        for (dir in dirs) {
            runCatching {
                if (!dir.exists()) {
                    dir.mkdirs()
                }
                val attestFile = File(dir, ATTEST_FILENAME)
                val tmpFile = File(dir, "$ATTEST_FILENAME.tmp")
                tmpFile.writeText(payloadStr, Charsets.UTF_8)
                if (!tmpFile.renameTo(attestFile)) {
                    attestFile.writeText(payloadStr, Charsets.UTF_8)
                    tmpFile.delete()
                }
            }
        }
    }

    private fun writeInitialHardwareMetadataIfMissing(context: Context) {
        val dirs = resolveCandidateDirs(context)
        if (dirs.isEmpty()) {
            return
        }
        val primaryAttest = File(dirs[0], ATTEST_FILENAME)
        val primaryExisting = runCatching {
            if (primaryAttest.isFile) JSONObject(primaryAttest.readText(Charsets.UTF_8)) else null
        }.getOrNull()
        if (primaryExisting != null && primaryExisting.optString("android_id", "").isNotEmpty()) {
            return
        }
        val existing = dirs.firstNotNullOfOrNull { dir ->
            val f = File(dir, ATTEST_FILENAME)
            runCatching {
                if (f.isFile) JSONObject(f.readText(Charsets.UTF_8)) else null
            }.getOrNull()
        }
        val androidId = readAndroidId(context)
        val deviceModel = readDeviceModelLabel()
        val pkgName = context.packageName.orEmpty()
        val payload = JSONObject().apply {
            put("jkt", existing?.optString("jkt", "") ?: "")
            put("package_name", pkgName)
            put("android_id", androidId)
            put("device_model", deviceModel)
            put("certs_b64", existing?.optJSONArray("certs_b64") ?: JSONArray())
        }
        writeAttestPayloadAtomically(dirs, payload.toString())
    }

    private fun runAttestationSyncLoop(context: Context) {
        val dirs = resolveCandidateDirs(context)
        if (dirs.isEmpty()) {
            Log.w(TAG, "Hardware attestation skipped: no writable app data directory resolved")
            return
        }
        var jkt = ""
        for (attempt in 0 until 96) {
            for (dir in dirs) {
                jkt = runCatching { File(dir, JKT_FILENAME).readText(Charsets.UTF_8).trim() }
                    .getOrDefault("")
                if (jkt.length >= 16) {
                    break
                }
            }
            if (jkt.length >= 16) {
                break
            }
            val sleepMs = when {
                attempt < 8 -> 25L
                attempt < 24 -> 50L
                else -> 150L
            }
            runCatching { Thread.sleep(sleepMs) }
        }
        if (jkt.length < 16) {
            Log.w(TAG, "Hardware attestation deferred: $JKT_FILENAME not ready after cold-start wait")
            return
        }

        val pkgName = context.packageName.orEmpty()
        val androidId = readAndroidId(context)
        val deviceModel = readDeviceModelLabel()
        var existingMatch: JSONObject? = null
        for (dir in dirs) {
            val f = File(dir, ATTEST_FILENAME)
            val obj = runCatching {
                if (f.isFile) JSONObject(f.readText(Charsets.UTF_8)) else null
            }.getOrNull() ?: continue
            val exJkt = obj.optString("jkt", "")
            val exPkg = obj.optString("package_name", "")
            val exAid = obj.optString("android_id", "")
            val exCerts = obj.optJSONArray("certs_b64")
            if (
                exJkt == jkt &&
                exPkg == pkgName &&
                exAid == androidId &&
                exCerts != null &&
                exCerts.length() >= 2
            ) {
                existingMatch = obj
                break
            }
        }
        if (existingMatch != null) {
            val primaryAttest = File(dirs[0], ATTEST_FILENAME)
            val currentPrimaryText = runCatching {
                if (primaryAttest.isFile) primaryAttest.readText(Charsets.UTF_8) else null
            }.getOrNull()
            if (currentPrimaryText != existingMatch.toString()) {
                writeAttestPayloadAtomically(dirs, existingMatch.toString())
            }
            return
        }

        val certsB64 = generateAttestationCertChain(jkt)
        if (certsB64.isEmpty()) {
            Log.w(TAG, "AndroidKeyStore returned empty attestation cert chain (device/emulator may lack hardware attestation)")
        }
        val payload = JSONObject().apply {
            put("jkt", jkt)
            put("package_name", pkgName)
            put("android_id", androidId)
            put("device_model", deviceModel)
            put("certs_b64", JSONArray(certsB64))
        }
        writeAttestPayloadAtomically(dirs, payload.toString())
    }

    private fun generateAttestationCertChain(jkt: String): List<String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return emptyList()
        }
        val challenge = "kuku-ak-v1:$jkt".toByteArray(Charsets.UTF_8)
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

        val generated = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            generateKeyPairWithChallenge(ks, challenge, tryStrongBox = true)
                || generateKeyPairWithChallenge(ks, challenge, tryStrongBox = false)
        } else {
            generateKeyPairWithChallenge(ks, challenge, tryStrongBox = false)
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

    private fun generateKeyPairWithChallenge(
        ks: KeyStore,
        challenge: ByteArray,
        tryStrongBox: Boolean,
    ): Boolean {
        return runCatching {
            runCatching {
                if (ks.containsAlias(KEY_ALIAS)) {
                    ks.deleteEntry(KEY_ALIAS)
                }
            }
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
