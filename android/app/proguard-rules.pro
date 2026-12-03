# Release builds keep Kotlin coroutines' internals and AppCompat's reflection.
-keep class kotlinx.coroutines.** { *; }
-keep class androidx.appcompat.** { *; }
-dontwarn org.jetbrains.annotations.**
# The WebView bridge is called from JavaScript by name; renaming it would break
# every call the update panel makes.
-keepclassmembers class com.wishes.audioeditor.web.NativeBridge {
    public *;
}
