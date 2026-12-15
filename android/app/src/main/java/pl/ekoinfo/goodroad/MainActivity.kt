package pl.ekoinfo.goodroad

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.RecognizerIntent
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding

class MainActivity : AppCompatActivity() {

    companion object {
        private const val GOODROAD_URL = "https://tadeuszmederski-ux.github.io/goodroad/"
    }

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private var latestRouteJson: String = ""
    private var pendingGeoOrigin: String? = null
    private var pendingGeoCallback: GeolocationPermissions.Callback? = null
    private var pendingAudioRequest: PermissionRequest? = null
    private var pendingDictationTarget: String? = null

    private val speechDictationLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val target = pendingDictationTarget
            pendingDictationTarget = null
            if (result.resultCode == RESULT_OK && target != null) {
                val matches = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                val spoken = matches?.firstOrNull()?.trim().orEmpty()
                if (spoken.isNotBlank() && ::webView.isInitialized) {
                    val safeTarget = org.json.JSONObject.quote(target)
                    val safeText = org.json.JSONObject.quote(spoken)
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('goodroad-voice-result', { detail: { target: $safeTarget, text: $safeText } }));",
                        null
                    )
                }
            }
        }

    private val runtimePermissionsLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            val locationGranted =
                results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
                    results[Manifest.permission.ACCESS_COARSE_LOCATION] == true
            pendingGeoCallback?.let { cb ->
                cb.invoke(pendingGeoOrigin, locationGranted, false)
            }
            pendingGeoOrigin = null
            pendingGeoCallback = null

            val micGranted = results[Manifest.permission.RECORD_AUDIO] == true
            pendingAudioRequest?.let { req ->
                if (micGranted) {
                    req.grant(req.resources)
                } else {
                    req.deny()
                }
            }
            pendingAudioRequest = null
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.parseColor("#0B1120")
        window.navigationBarColor = Color.parseColor("#0B1120")

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B1120"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.updatePadding(
                left = bars.left,
                top = bars.top,
                right = bars.right,
                bottom = bars.bottom
            )
            insets
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#0B1120"))
        }

        configureWebView(webView)
        rootLayout.addView(webView)
        setContentView(rootLayout)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finish()
                }
            }
        })

        requestInitialPermissions()
        webView.loadUrl(GOODROAD_URL)
    }

    override fun onResume() {
        super.onResume()
        // Hide the floating pill while GoodRoad itself is on screen
        DriveOverlayService.setAppInForeground(true)
        if (::webView.isInitialized) {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('goodroad-android-resume'));",
                null
            )
            // If DriveOverlayService detected an off-route change in background, sync the new route onto GoodRoad's map!
            val reroute = DriveOverlayService.consumePendingReroute()
            if (reroute != null) {
                webView.evaluateJavascript(
                    String.format(
                        java.util.Locale.US,
                        "window.dispatchEvent(new CustomEvent('goodroad-reroute-from', { detail: { lat: %.6f, lon: %.6f } }));",
                        reroute.first,
                        reroute.second
                    ),
                    null
                )
            }
        }
    }

    override fun onPause() {
        // Show the floating pill again as soon as user switches to Google Maps / Waze / another app
        DriveOverlayService.setAppInForeground(false)
        super.onPause()
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface("GoodRoadAndroid")
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun requestInitialPermissions() {
        val needed = ArrayList<String>()
        if (!hasLocationPermission()) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION)
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            runtimePermissionsLauncher.launch(needed.toTypedArray())
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        val settings = wv.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.setGeolocationEnabled(true)
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.addJavascriptInterface(GoodRoadBridge(), "GoodRoadAndroid")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val url = uri.toString()

                // Keep GoodRoad web app itself inside WebView
                if (uri.host == "tadeuszmederski-ux.github.io") {
                    return false
                }

                // External navigation & links open in native apps / browser
                openExternalUrl(url, null)
                return true
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?
            ) {
                if (callback == null) return
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false)
                } else {
                    pendingGeoOrigin = origin
                    pendingGeoCallback = callback
                    runtimePermissionsLauncher.launch(
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        )
                    )
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (wantsAudio) {
                    val granted = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.RECORD_AUDIO
                    ) == PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        request.grant(request.resources)
                    } else {
                        pendingAudioRequest = request
                        runtimePermissionsLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                    }
                } else {
                    request.deny()
                }
            }
        }
    }

    private fun openExternalUrl(url: String, preferredApp: String?) {
        try {
            if (url.startsWith("intent://")) {
                val intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    startActivity(intent)
                    return
                } catch (_: ActivityNotFoundException) {
                    val fallback = intent.getStringExtra("browser_fallback_url")
                    if (!fallback.isNullOrBlank()) {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(fallback)))
                        return
                    }
                }
            }

            val uri = Uri.parse(url)
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }

            val targetPkg = when {
                preferredApp?.contains("Google", ignoreCase = true) == true ||
                    url.contains("google.com/maps", ignoreCase = true) -> "com.google.android.apps.maps"

                preferredApp?.contains("Waze", ignoreCase = true) == true ||
                    url.contains("waze.com", ignoreCase = true) ||
                    url.startsWith("waze://", ignoreCase = true) -> "com.waze"

                else -> null
            }

            if (targetPkg != null) {
                intent.setPackage(targetPkg)
                try {
                    startActivity(intent)
                    return
                } catch (_: ActivityNotFoundException) {
                    // Fallback to generic viewer if app isn't installed
                    intent.setPackage(null)
                }
            }

            startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "Nie udało się otworzyć zewnętrznej nawigacji.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun startOverlayService(
        routeJson: String,
        briefingText: String?,
        delayMs: Long,
        showOverlay: Boolean
    ) {
        if (!hasLocationPermission()) {
            requestInitialPermissions()
            Toast.makeText(
                this,
                "Zezwól GoodRoad na lokalizację, aby uruchomić alerty w tle.",
                Toast.LENGTH_LONG
            ).show()
            return
        }

        val serviceIntent = Intent(this, DriveOverlayService::class.java).apply {
            action = DriveOverlayService.ACTION_START_DRIVE
            putExtra(DriveOverlayService.EXTRA_ROUTE_JSON, routeJson)
            if (!briefingText.isNullOrBlank()) {
                putExtra(DriveOverlayService.EXTRA_BRIEFING_TEXT, briefingText)
                putExtra(DriveOverlayService.EXTRA_BRIEFING_DELAY_MS, delayMs)
            }
            putExtra(DriveOverlayService.EXTRA_SHOW_OVERLAY, showOverlay)
        }
        ContextCompat.startForegroundService(this, serviceIntent)
    }

    private inner class GoodRoadBridge {

        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getAppVersionName(): String {
            return try {
                packageManager.getPackageInfo(packageName, 0).versionName ?: "1.4"
            } catch (_: Exception) {
                "1.4"
            }
        }

        @JavascriptInterface
        fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(this@MainActivity)

        @JavascriptInterface
        fun requestOverlayPermission() {
            runOnUiThread {
                try {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                    startActivity(intent)
                } catch (_: Exception) {
                    Toast.makeText(
                        this@MainActivity,
                        "Włącz w Ustawieniach telefonu: Wyświetlaj nad innymi aplikacjami → GoodRoad.",
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        }

        @JavascriptInterface
        fun syncRoute(routeJson: String?) {
            val safeJson = routeJson ?: ""
            latestRouteJson = safeJson
            if (DriveOverlayService.isRunning && safeJson.isNotBlank()) {
                DriveOverlayService.updateRouteLive(safeJson)
            }
        }

        @JavascriptInterface
        fun launchNavigationWithOverlay(
            appName: String?,
            navUrl: String?,
            briefingText: String?,
            routeJson: String?,
            delaySeconds: Int
        ) {
            val safeRoute = if (!routeJson.isNullOrBlank()) routeJson else latestRouteJson
            latestRouteJson = safeRoute
            val safeDelayMs = (delaySeconds.coerceIn(1, 120)) * 1000L

            runOnUiThread {
                if (!Settings.canDrawOverlays(this@MainActivity)) {
                    Toast.makeText(
                        this@MainActivity,
                        "Włącz 'Wyświetlaj nad innymi aplikacjami' dla GoodRoad, aby widzieć pływającą ikonę nad mapą.",
                        Toast.LENGTH_LONG
                    ).show()
                }

                startOverlayService(
                    routeJson = safeRoute,
                    briefingText = briefingText,
                    delayMs = safeDelayMs,
                    showOverlay = true
                )

                if (!navUrl.isNullOrBlank()) {
                    openExternalUrl(navUrl, appName)
                }
            }
        }

        @JavascriptInterface
        fun startFloatingOverlayOnly(routeJson: String?) {
            val safeRoute = if (!routeJson.isNullOrBlank()) routeJson else latestRouteJson
            latestRouteJson = safeRoute
            runOnUiThread {
                startOverlayService(
                    routeJson = safeRoute,
                    briefingText = null,
                    delayMs = 0L,
                    showOverlay = true
                )
            }
        }

        @JavascriptInterface
        fun stopDriveOverlay() {
            runOnUiThread {
                val intent = Intent(this@MainActivity, DriveOverlayService::class.java).apply {
                    action = DriveOverlayService.ACTION_STOP_DRIVE
                }
                startService(intent)
            }
        }

        @JavascriptInterface
        fun startNativeDictation(targetKey: String?) {
            val safeTarget = targetKey ?: return
            runOnUiThread {
                try {
                    pendingDictationTarget = safeTarget
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(
                            RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                            RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
                        )
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pl-PL")
                        putExtra(RecognizerIntent.EXTRA_PROMPT, "Powiedz miasto, adres lub nazwę firmy")
                    }
                    speechDictationLauncher.launch(intent)
                } catch (_: Exception) {
                    pendingDictationTarget = null
                    Toast.makeText(
                        this@MainActivity,
                        "Dyktowanie głosowe niedostępne na tym urządzeniu.",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        }
    }
}
