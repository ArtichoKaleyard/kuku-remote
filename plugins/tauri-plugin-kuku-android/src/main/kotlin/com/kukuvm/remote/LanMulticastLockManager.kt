package com.kukuvm.remote

import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.wifi.WifiManager
import android.os.Bundle
import android.view.View
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Shared process-wide `WifiManager.MulticastLock` manager across Android flavors (`controller`,
 * `agent`, `full`).
 *
 * Ensures LAN UDP multicast/broadcast discovery stays active whenever either:
 * 1. Any `Activity` in the process is started/visible (surviving Activity recreation, PiP,
 *    split-screen, and permission dialogs, without leaking across background cold-starts), OR
 * 2. A background/foreground capture service (e.g. `KukuMediaProjectionService`) explicitly
 *    holds a service lease.
 */
object LanMulticastLockManager {
    private val guard = Any()
    private val startedActivities = HashSet<Int>()
    private val serviceHolders = HashSet<String>()
    private var multicastLock: WifiManager.MulticastLock? = null
    private val lifecycleRegistered = AtomicBoolean(false)

    private var appContextRef: Context? = null

    private val lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityCreated(act: Activity, savedInstanceState: Bundle?) {}

        override fun onActivityStarted(act: Activity) {
            onActivityForegrounded(act)
        }

        override fun onActivityResumed(act: Activity) {
            onActivityForegrounded(act)
        }

        override fun onActivityPaused(act: Activity) {}

        override fun onActivityStopped(act: Activity) {
            onActivityBackgrounded(act)
        }

        override fun onActivitySaveInstanceState(act: Activity, outState: Bundle) {}

        override fun onActivityDestroyed(act: Activity) {
            onActivityBackgrounded(act)
        }
    }

    private fun onActivityForegrounded(act: Activity) {
        val appCtx = act.applicationContext ?: return
        synchronized(guard) {
            appContextRef = appCtx
            if (startedActivities.add(System.identityHashCode(act))) {
                syncLocked(appCtx)
            } else if (multicastLock?.isHeld != true) {
                syncLocked(appCtx)
            }
        }
    }

    private fun onActivityBackgrounded(act: Activity) {
        val appCtx = act.applicationContext ?: appContextRef
        synchronized(guard) {
            if (startedActivities.remove(System.identityHashCode(act)) && appCtx != null) {
                syncLocked(appCtx)
            }
        }
    }

    fun registerActivity(activity: Activity) {
        val app = activity.application
        val appCtx = activity.applicationContext
        if (app != null && lifecycleRegistered.compareAndSet(false, true)) {
            val registered = runCatching {
                app.registerActivityLifecycleCallbacks(lifecycleCallbacks)
                true
            }.getOrDefault(false)
            if (!registered) {
                lifecycleRegistered.set(false)
            }
        }
        val visibleNow = !activity.isFinishing && !activity.isDestroyed && (
            activity.hasWindowFocus() ||
                activity.window?.decorView?.windowVisibility == View.VISIBLE
            )
        synchronized(guard) {
            if (appCtx != null) {
                appContextRef = appCtx
            }
            if (visibleNow && appCtx != null) {
                startedActivities.add(System.identityHashCode(activity))
                syncLocked(appCtx)
            }
        }
    }

    fun acquireForService(context: Context, key: String) {
        val appCtx = context.applicationContext ?: context
        synchronized(guard) {
            appContextRef = appCtx
            serviceHolders.add(key)
            syncLocked(appCtx)
        }
    }

    fun releaseForService(context: Context, key: String) {
        val appCtx = context.applicationContext ?: appContextRef ?: context
        synchronized(guard) {
            serviceHolders.remove(key)
            syncLocked(appCtx)
        }
    }

    private fun syncLocked(appCtx: Context) {
        val shouldHold = startedActivities.isNotEmpty() || serviceHolders.isNotEmpty()
        if (shouldHold) {
            runCatching {
                val lock = multicastLock ?: (
                    appCtx.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                )?.createMulticastLock("kuku-remote-lan")?.apply {
                    setReferenceCounted(false)
                }.also { multicastLock = it }
                if (lock != null && !lock.isHeld) {
                    lock.acquire()
                }
            }
        } else {
            val lock = multicastLock ?: return
            runCatching {
                if (lock.isHeld) {
                    lock.release()
                }
            }
            multicastLock = null
        }
    }
}
