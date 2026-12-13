-keep class com.kukuvm.remote.** { *; }
-keepclasseswithmembers class * {
    @app.tauri.annotation.Command <methods>;
    @app.tauri.annotation.PermissionCallback <methods>;
    @app.tauri.annotation.ActivityCallback <methods>;
}
-keepattributes *Annotation*
