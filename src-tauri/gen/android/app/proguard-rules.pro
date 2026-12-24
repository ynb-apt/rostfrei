# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Rostfrei: Die öffentlichen Methoden dieser Klassen ruft nur der Rust-Teil per
# JNI auf (src-tauri/src: app_icon.rs, network.rs, background.rs,
# app_lock.rs, files.rs, share.rs, theme.rs, voice_android.rs, notify/android.rs; LoginKey: android.rs und
# crates/rostfrei-vault) – R8 darf sie weder entfernen noch umbenennen.
-keepclassmembers class dev.rostfrei.client.MainActivity {
    public <methods>;
}
-keep class dev.rostfrei.client.VoiceAudio {
    public <methods>;
    native <methods>;
}
-keep class dev.rostfrei.client.Notices {
    public <methods>;
    native <methods>;
}
-keep class dev.rostfrei.client.LoginKey {
    public <methods>;
}
