package com.kukuvm.remote

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Looper
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Shared zero-permission system clipboard bridge across `controller`, `agent`, and `full` flavors.
 *
 * - Reads `ClipDescription.getTimestamp()` (API 26+) to obtain the OS-maintained copy timestamp
 *   (`updatedAtMs`) without touching `getPrimaryClip()` when unchanged (avoiding repeated Android 12+
 *   paste toasts while accurately detecting copies made before opening KuKu Remote).
 * - Attaches `OnPrimaryClipChangedListener` once on application context to track monotonic changes.
 */
object KukuClipboardBridge {
    data class Snapshot(
        val text: String,
        val seq: Long,
        val updatedAtMs: Long,
    )

    data class ExportDownloadsResult(
        val displayPaths: List<String>,
        val uris: List<String>,
        val savedDir: String,
        val seq: Long,
        val updatedAtMs: Long,
    )

    private val attached = AtomicBoolean(false)
    private val seqCounter = AtomicLong(0L)
    @Volatile private var listenerUpdatedAtMs: Long = 0L
    @Volatile private var cachedKey: Long = -1L
    @Volatile private var cachedText: String = ""

    fun attach(context: Context) {
        if (!attached.compareAndSet(false, true)) return
        val appCtx = context.applicationContext ?: context
        val cm = appCtx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        runCatching {
            cm.addPrimaryClipChangedListener {
                seqCounter.incrementAndGet()
                listenerUpdatedAtMs = System.currentTimeMillis()
            }
        }
    }

    fun readSnapshot(activity: Activity): Snapshot {
        attach(activity)
        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            ?: return Snapshot(text = cachedText, seq = seqCounter.get(), updatedAtMs = listenerUpdatedAtMs)
        val desc = runCatching { cm.primaryClipDescription }.getOrNull()
        val descTs = (desc?.timestamp ?: 0L).coerceAtLeast(0L)
        val updatedAtMs = if (descTs > 0L) descTs else listenerUpdatedAtMs
        val seq = if (descTs > 0L) descTs else seqCounter.get()

        if (seq > 0L && seq == cachedKey) {
            return Snapshot(text = cachedText, seq = seq, updatedAtMs = updatedAtMs)
        }

        val clip = runCatching { cm.primaryClip }.getOrNull()
        if (clip == null) {
            return Snapshot(text = cachedText, seq = seq, updatedAtMs = updatedAtMs)
        }
        val text = runCatching {
            if (clip.itemCount > 0) {
                clip.getItemAt(0)?.coerceToText(activity)?.toString().orEmpty()
            } else {
                ""
            }
        }.getOrDefault("")
        if (seq > 0L) {
            cachedKey = seq
        }
        cachedText = text
        return Snapshot(text = text, seq = seq, updatedAtMs = updatedAtMs)
    }

    fun writeText(activity: Activity, text: String): Snapshot {
        attach(activity)
        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        val nowMs = System.currentTimeMillis()
        runCatching {
            cm?.setPrimaryClip(ClipData.newPlainText("KuKu Remote", text))
        }
        val descTs = runCatching { cm?.primaryClipDescription?.timestamp ?: 0L }
            .getOrDefault(0L)
            .coerceAtLeast(0L)
        val updatedAtMs = if (descTs > 0L) descTs else nowMs
        val seq = if (descTs > 0L) descTs else seqCounter.incrementAndGet()
        listenerUpdatedAtMs = updatedAtMs
        cachedKey = seq
        cachedText = text
        return Snapshot(text = text, seq = seq, updatedAtMs = updatedAtMs)
    }

    fun snapshotToJs(snap: Snapshot, ok: Boolean? = null): JSObject {
        val ret = JSObject()
        ret.put("text", snap.text)
        ret.put("seq", snap.seq)
        ret.put("updatedAtMs", snap.updatedAtMs)
        if (ok != null) {
            ret.put("ok", ok)
        }
        return ret
    }

    private fun parseRelativePath(rawRelative: String, fallbackName: String): Pair<String, String> {
        val segments = rawRelative
            .replace('\\', '/')
            .split('/')
            .map { it.trim() }
            .filter { it.isNotEmpty() && it != "." && it != ".." }
        if (segments.isEmpty()) {
            val cleanFallback = fallbackName.trim().ifEmpty { "kuku_file" }
            return "" to cleanFallback
        }
        val fileName = segments.last().ifEmpty { fallbackName.trim().ifEmpty { "kuku_file" } }
        val subDir = if (segments.size > 1) {
            segments.dropLast(1).joinToString("/")
        } else {
            ""
        }
        return subDir to fileName
    }

    private fun resolveMimeType(fileName: String): String {
        val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
        if (ext.isEmpty()) return "application/octet-stream"
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: "application/octet-stream"
    }

    private fun runOnMainThreadSync(activity: Activity, block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        activity.runOnUiThread {
            try {
                block()
            } finally {
                latch.countDown()
            }
        }
        runCatching { latch.await(3, TimeUnit.SECONDS) }
    }

    private fun allocateUniqueLegacyDest(dir: File, fileName: String): File {
        var candidate = File(dir, fileName)
        if (!candidate.exists()) return candidate
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val ext = if (dot > 0 && dot < fileName.length - 1) fileName.substring(dot + 1) else ""
        var n = 1
        while (true) {
            val nextName = if (ext.isNotEmpty()) "$stem ($n).$ext" else "$stem ($n)"
            candidate = File(dir, nextName)
            if (!candidate.exists()) return candidate
            n++
        }
    }

    private fun exportOneToMediaStore(
        activity: Activity,
        srcFile: File,
        subDir: String,
        fileName: String,
        mimeType: String,
    ): Pair<Uri, String> {
        val resolver = activity.contentResolver
        val relDir = if (subDir.isNotEmpty()) {
            "${Environment.DIRECTORY_DOWNLOADS}/KuKuRemote/$subDir"
        } else {
            "${Environment.DIRECTORY_DOWNLOADS}/KuKuRemote"
        }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, relDir)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }
        val collection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            MediaStore.Downloads.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Files.getContentUri("external")
        }
        val uri = resolver.insert(collection, values)
            ?: throw IllegalStateException("Failed to insert MediaStore entry for $fileName")
        try {
            resolver.openOutputStream(uri)?.use { out ->
                srcFile.inputStream().use { input ->
                    input.copyTo(out)
                }
            } ?: throw IllegalStateException("Failed to open output stream for $uri")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val doneValues = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                resolver.update(uri, doneValues, null, null)
            }
        } catch (t: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            throw t
        }
        val actualName = runCatching {
            resolver.query(
                uri,
                arrayOf(MediaStore.MediaColumns.DISPLAY_NAME),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    cursor.getString(0)?.takeIf { it.isNotBlank() }
                } else {
                    null
                }
            }
        }.getOrNull() ?: fileName
        val displayPath = if (subDir.isNotEmpty()) {
            "Download/KuKuRemote/$subDir/$actualName"
        } else {
            "Download/KuKuRemote/$actualName"
        }
        return uri to displayPath
    }

    private fun exportOneLegacy(
        activity: Activity,
        srcFile: File,
        subDir: String,
        fileName: String,
        mimeType: String,
    ): Pair<Uri?, String> {
        val hasPublicWrite = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.WRITE_EXTERNAL_STORAGE,
        ) == PackageManager.PERMISSION_GRANTED
        @Suppress("DEPRECATION")
        val publicRoot = if (hasPublicWrite) {
            File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "KuKuRemote",
            )
        } else {
            null
        }
        val baseDir = when {
            publicRoot != null && (publicRoot.exists() || publicRoot.mkdirs()) -> publicRoot
            else -> {
                val extDownloads = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                if (extDownloads != null) {
                    File(extDownloads, "KuKuRemote")
                } else {
                    File(activity.filesDir, "KuKuRemote")
                }
            }
        }
        val targetDir = if (subDir.isNotEmpty()) File(baseDir, subDir) else baseDir
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            throw IllegalStateException("Failed to create download directory: ${targetDir.absolutePath}")
        }
        val destFile = allocateUniqueLegacyDest(targetDir, fileName)
        srcFile.inputStream().use { input ->
            destFile.outputStream().use { out ->
                input.copyTo(out)
            }
        }
        if (publicRoot != null && baseDir == publicRoot) {
            runCatching {
                MediaScannerConnection.scanFile(
                    activity,
                    arrayOf(destFile.absolutePath),
                    arrayOf(mimeType),
                    null,
                )
            }
        }
        val authority = "${activity.packageName}.fileprovider"
        val hasFileProvider = runCatching {
            activity.packageManager.resolveContentProvider(authority, 0) != null
        }.getOrDefault(false)
        val uri: Uri? = if (hasFileProvider) {
            runCatching { FileProvider.getUriForFile(activity, authority, destFile) }.getOrNull()
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            runCatching { Uri.fromFile(destFile) }.getOrNull()
        } else {
            null
        }
        val displayPath = if (publicRoot != null && baseDir == publicRoot) {
            if (subDir.isNotEmpty()) {
                "Download/KuKuRemote/$subDir/${destFile.name}"
            } else {
                "Download/KuKuRemote/${destFile.name}"
            }
        } else {
            destFile.absolutePath
        }
        return uri to displayPath
    }

    /**
     * Copies staged files into public `Download/KuKuRemote` (zero-permission MediaStore on Android 10+,
     * safe FileProvider/app-downloads fallback on older APIs) and places their `content://` URIs onto
     * Android's `ClipboardManager` primary clip.
     */
    fun exportFilesToDownloadsAndClipboard(
        activity: Activity,
        files: List<Pair<String, String>>,
    ): ExportDownloadsResult {
        attach(activity)
        val displayPaths = mutableListOf<String>()
        val uriStrings = mutableListOf<String>()
        val androidUris = mutableListOf<Uri>()
        var savedDir = "Download/KuKuRemote"

        for ((stagedPath, rawRelPath) in files) {
            val srcFile = File(stagedPath)
            if (!srcFile.isFile) continue
            val (subDir, fileName) = parseRelativePath(rawRelPath, srcFile.name)
            val mimeType = resolveMimeType(fileName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val (uri, displayPath) = exportOneToMediaStore(activity, srcFile, subDir, fileName, mimeType)
                androidUris.add(uri)
                uriStrings.add(uri.toString())
                displayPaths.add(displayPath)
            } else {
                val (uri, displayPath) = exportOneLegacy(activity, srcFile, subDir, fileName, mimeType)
                if (uri != null) {
                    androidUris.add(uri)
                    uriStrings.add(uri.toString())
                }
                displayPaths.add(displayPath)
                if (!displayPath.startsWith("Download/KuKuRemote")) {
                    savedDir = File(displayPath).parent ?: savedDir
                }
            }
        }

        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        val nowMs = System.currentTimeMillis()
        if (androidUris.isNotEmpty()) {
            val displayLabel = if (displayPaths.size == 1) {
                File(displayPaths[0]).name
            } else {
                "KuKu Remote (${displayPaths.size} files)"
            }
            val clip = ClipData.newUri(activity.contentResolver, displayLabel, androidUris[0])
            for (i in 1 until androidUris.size) {
                clip.addItem(ClipData.Item(androidUris[i]))
            }
            runOnMainThreadSync(activity) {
                runCatching {
                    cm?.setPrimaryClip(clip)
                }
            }
        }
        val descTs = runCatching { cm?.primaryClipDescription?.timestamp ?: 0L }
            .getOrDefault(0L)
            .coerceAtLeast(0L)
        val updatedAtMs = if (descTs > 0L) descTs else nowMs
        val seq = if (androidUris.isEmpty()) {
            seqCounter.get()
        } else if (descTs > 0L) {
            descTs
        } else {
            seqCounter.incrementAndGet()
        }
        if (androidUris.isNotEmpty()) {
            listenerUpdatedAtMs = updatedAtMs
            cachedKey = seq
            cachedText = ""
        }
        return ExportDownloadsResult(
            displayPaths = displayPaths,
            uris = uriStrings,
            savedDir = savedDir,
            seq = seq,
            updatedAtMs = updatedAtMs,
        )
    }

    fun handleExportFilesToDownloadsAndClipboard(activity: Activity, invoke: Invoke) {
        val rawFiles = runCatching { invoke.getArgs().optJSONArray("files") }.getOrNull()
        val pairs = mutableListOf<Pair<String, String>>()
        if (rawFiles != null) {
            for (i in 0 until rawFiles.length()) {
                val obj = rawFiles.optJSONObject(i) ?: continue
                val localPath = obj.optString("localPath", "").trim()
                val relPath = obj.optString("relativePath", "").trim()
                if (localPath.isNotEmpty()) {
                    pairs.add(localPath to relPath)
                }
            }
        }
        if (pairs.isEmpty()) {
            val ret = JSObject()
            ret.put("displayPaths", JSArray())
            ret.put("uris", JSArray())
            ret.put("savedDir", "Download/KuKuRemote")
            ret.put("seq", seqCounter.get())
            ret.put("updatedAtMs", listenerUpdatedAtMs)
            invoke.resolve(ret)
            return
        }
        Thread({
            runCatching {
                exportFilesToDownloadsAndClipboard(activity, pairs)
            }.onSuccess { res ->
                val pathsArr = JSArray()
                for (p in res.displayPaths) {
                    pathsArr.put(p)
                }
                val urisArr = JSArray()
                for (u in res.uris) {
                    urisArr.put(u)
                }
                val ret = JSObject()
                ret.put("displayPaths", pathsArr)
                ret.put("uris", urisArr)
                ret.put("savedDir", res.savedDir)
                ret.put("seq", res.seq)
                ret.put("updatedAtMs", res.updatedAtMs)
                invoke.resolve(ret)
            }.onFailure { err ->
                invoke.reject(err.message ?: "Failed to export files to Downloads and clipboard")
            }
        }, "kuku-export-downloads").apply {
            isDaemon = true
            start()
        }
    }
}
