package pl.ekoinfo.goodroad

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class DriveOverlayService : Service(), TextToSpeech.OnInitListener, LocationListener {

    companion object {
        const val ACTION_START_DRIVE = "pl.ekoinfo.goodroad.ACTION_START_DRIVE"
        const val ACTION_UPDATE_ROUTE = "pl.ekoinfo.goodroad.ACTION_UPDATE_ROUTE"
        const val ACTION_STOP_DRIVE = "pl.ekoinfo.goodroad.ACTION_STOP_DRIVE"

        const val EXTRA_ROUTE_JSON = "extra_route_json"
        const val EXTRA_BRIEFING_TEXT = "extra_briefing_text"
        const val EXTRA_BRIEFING_DELAY_MS = "extra_briefing_delay_ms"
        const val EXTRA_SHOW_OVERLAY = "extra_show_overlay"

        private const val CHANNEL_ID = "goodroad_drive_channel"
        private const val NOTIFICATION_ID = 1201
        private const val ANNOUNCE_RADIUS_KM = 25
        private const val WEATHER_REFRESH_INTERVAL_MS = 10 * 60_000L
        private const val OFF_ROUTE_COOLDOWN_MS = 180_000L
        private const val ALERT_CODE_COOLDOWN_MS = 25 * 60_000L

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        private var isAppInForeground: Boolean = false

        @Volatile
        private var activeInstance: DriveOverlayService? = null

        @Volatile
        private var pendingRerouteLatLon: Pair<Double, Double>? = null

        fun consumePendingReroute(): Pair<Double, Double>? {
            val p = pendingRerouteLatLon
            pendingRerouteLatLon = null
            return p
        }

        fun setAppInForeground(inForeground: Boolean) {
            isAppInForeground = inForeground
            activeInstance?.applyOverlayVisibility()
        }

        fun updateRouteLive(routeJson: String) {
            val svc = activeInstance ?: return
            svc.mainHandler.post {
                svc.parseRouteJson(routeJson)
                svc.refreshInitialPillState()
            }
        }
    }

    private data class RoutePathNode(
        val lat: Double,
        val lon: Double,
        val distM: Int
    )

    private data class RouteCheckpoint(
        val index: Int,
        val lat: Double,
        val lon: Double,
        val distanceM: Int,
        val distanceKm: Int,
        val elevationM: Int?,
        val placeName: String,
        val etaText: String,
        val tempC: Int,
        val weatherIcon: String,
        val weatherText: String,
        val precipMm: Double,
        val severity: Int,
        val icon: String,
        val alertCode: String,
        val alertTitle: String,
        val alertShort: String,
        val alertDetail: String
    )

    private data class FuelStation(
        val lat: Double,
        val lon: Double,
        val routeDistM: Int,
        val distanceKm: Int,
        val brand: String,
        val is24h: Boolean,
        val isMotorway: Boolean,
        val sideCode: String // "P", "L", or ""
    )

    private data class RoadworkItem(
        val lat: Double,
        val lon: Double,
        val routeDistM: Int,
        val distanceKm: Int,
        val icon: String,
        val title: String
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private val bgExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private var delayedBriefingRunnable: Runnable? = null
    private var pendingSpeakRunnable: Runnable? = null
    private var abandonFocusRunnable: Runnable? = null

    private var windowManager: WindowManager? = null
    private var overlayView: LinearLayout? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private var pillBackground: GradientDrawable? = null
    private var pillTitleView: TextView? = null
    private var pillFuelView: TextView? = null

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeech: String? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null

    private var locationManager: LocationManager? = null
    private var locationListening = false

    private var routePath: List<RoutePathNode> = emptyList()
    private var totalRouteDistM: Int = 0
    private var checkpoints: List<RouteCheckpoint> = emptyList()
    private var fuelStations: List<FuelStation> = emptyList()
    private var roadworks: List<RoadworkItem> = emptyList()
    private var destinationLat: Double = 0.0
    private var destinationLon: Double = 0.0
    private var destinationLabel: String = ""

    private var lastCarLocation: Location? = null
    private val recentSpeedsKmh = ArrayDeque<Double>()
    private var summaryHeadline: String = "Dobra pogoda na trasie"
    private var voiceEnabled: Boolean = true
    private var currentSpeakSummary: String = "GoodRoad monitoruje pogodę na Twojej trasie."
    private val announcedKeys = HashSet<String>()
    private val announcedCodeTimes = HashMap<String, Long>()
    private var lastSyncedDestKey: String = ""

    // Background live weather refresh & off-route hysteresis state
    private var lastWeatherRefreshMs: Long = 0L
    private var lastOffRouteRerouteMs: Long = 0L
    private var lastGpsFixMs: Long = 0L
    private var offRouteStreak: Int = 0
    private var offRouteStartMs: Long = 0L
    private var offRouteStartLat: Double = 0.0
    private var offRouteStartLon: Double = 0.0
    @Volatile
    private var bgBusy: Boolean = false
    private var baselineTempC: Int? = null
    private var baselineSeverity: Int? = null
    private var baselinePrecipMm: Double? = null

    private fun resetOffRouteTracker() {
        offRouteStreak = 0
        offRouteStartMs = 0L
        offRouteStartLat = 0.0
        offRouteStartLon = 0.0
    }

    // Adaptive voice cadence state (matches map cloud-pill dynamics!)
    private var lastVoiceTempC: Int? = null
    private var lastVoiceIcon: String? = null
    private var lastVoiceSeverity: Int? = null
    private var lastVoicePrecipMm: Double? = null
    private var lastVoiceRouteDistM: Int = -100_000
    private var lastVoiceAtMs: Long = 0L

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        activeInstance = this
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        createNotificationChannel()
        tts = TextToSpeech(this, this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent.action) {
            ACTION_STOP_DRIVE -> {
                stopSelf()
                return START_NOT_STICKY
            }

            ACTION_UPDATE_ROUTE -> {
                val json = intent.getStringExtra(EXTRA_ROUTE_JSON)
                if (!json.isNullOrBlank()) {
                    parseRouteJson(json)
                    refreshInitialPillState()
                }
                return START_NOT_STICKY
            }

            else -> {
                val startedFg = startForegroundCompat("GoodRoad aktywny • monitoruję pogodę przed autem")
                if (!startedFg) {
                    stopSelf()
                    return START_NOT_STICKY
                }

                val json = intent.getStringExtra(EXTRA_ROUTE_JSON)
                if (!json.isNullOrBlank()) {
                    parseRouteJson(json)
                }

                val showOverlay = intent.getBooleanExtra(EXTRA_SHOW_OVERLAY, true)
                if (showOverlay && Settings.canDrawOverlays(this)) {
                    ensureOverlayCreated()
                }
                refreshInitialPillState()
                startLocationUpdates()

                val briefingText = intent.getStringExtra(EXTRA_BRIEFING_TEXT)
                val delayMs = intent.getLongExtra(EXTRA_BRIEFING_DELAY_MS, 30_000L)
                if (!briefingText.isNullOrBlank()) {
                    scheduleBriefing(briefingText, delayMs)
                }
                return START_NOT_STICKY
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) {
            activeInstance = null
        }
        delayedBriefingRunnable?.let { mainHandler.removeCallbacks(it) }
        delayedBriefingRunnable = null
        pendingSpeakRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSpeakRunnable = null
        abandonFocusRunnable?.let { mainHandler.removeCallbacks(it) }
        abandonFocusRunnable = null
        bgExecutor.shutdownNow()
        stopLocationUpdates()
        removeOverlay()
        abandonAudioFocus()
        tts?.stop()
        tts?.shutdown()
        tts = null
        super.onDestroy()
    }

    private fun startForegroundCompat(contentText: String): Boolean {
        val notification = buildNotification(contentText)
        val hasLocationPerm =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (!hasLocationPerm) return false
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "GoodRoad — Asystent trasy",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Pływający alert pogodowy, stacje paliw i komunikaty głosowe GoodRoad podczas nawigacji"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(contentText: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            10,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, DriveOverlayService::class.java).apply {
            action = ACTION_STOP_DRIVE
        }
        val stopPending = PendingIntent.getService(
            this,
            11,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("GoodRoad by eko-info")
            .setContentText(contentText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openPending)
            .addAction(0, "Zakończ", stopPending)
            .build()
    }

    private fun updateNotification(contentText: String) {
        try {
            val manager = getSystemService(NotificationManager::class.java) ?: return
            manager.notify(NOTIFICATION_ID, buildNotification(contentText))
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun normalizeSideCode(raw: String): String {
        val t = raw.trim().uppercase(Locale.ROOT)
        return when {
            t.startsWith("P") || t.startsWith("R") -> "P"
            t.startsWith("L") -> "L"
            else -> ""
        }
    }

    private fun parseRouteJson(jsonStr: String) {
        try {
            val root = JSONObject(jsonStr)
            summaryHeadline = root.optString("summaryHeadline", "Dobra pogoda na trasie")
            voiceEnabled = root.optBoolean("voiceEnabled", true)
            totalRouteDistM = root.optInt("totalDistanceM", 0)
            destinationLat = root.optDouble("destinationLat", 0.0)
            destinationLon = root.optDouble("destinationLon", 0.0)
            destinationLabel = root.optString("destinationLabel", "")

            val pathArr = root.optJSONArray("routePath")
            val parsedPath = ArrayList<RoutePathNode>()
            if (pathArr != null) {
                for (i in 0 until pathArr.length()) {
                    val p = pathArr.optJSONArray(i) ?: continue
                    if (p.length() >= 3) {
                        parsedPath.add(RoutePathNode(p.getDouble(0), p.getDouble(1), p.getInt(2)))
                    }
                }
            }
            routePath = parsedPath

            val arr = root.optJSONArray("checkpoints")
            val parsed = ArrayList<RouteCheckpoint>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    val distKm = item.optInt("distanceKm", 0)
                    val elevVal = if (item.has("elevationM") && !item.isNull("elevationM")) item.optInt("elevationM") else null
                    parsed.add(
                        RouteCheckpoint(
                            index = item.optInt("index", i),
                            lat = item.optDouble("lat", 0.0),
                            lon = item.optDouble("lon", 0.0),
                            distanceM = item.optInt("distanceM", distKm * 1000),
                            distanceKm = distKm,
                            elevationM = elevVal,
                            placeName = item.optString("placeName", "Punkt trasy"),
                            etaText = item.optString("etaText", ""),
                            tempC = item.optInt("temp", 0),
                            weatherIcon = item.optString("weatherIcon", item.optString("icon", "⛅")),
                            weatherText = item.optString("weatherText", "Dobre warunki"),
                            precipMm = item.optDouble("precipMm", 0.0),
                            severity = item.optInt("severity", 0),
                            icon = item.optString("icon", "✅"),
                            alertCode = item.optString("alertCode", ""),
                            alertTitle = item.optString("alertTitle", ""),
                            alertShort = item.optString("alertShort", ""),
                            alertDetail = item.optString("alertDetail", "")
                        )
                    )
                }
            }
            checkpoints = parsed
            if (totalRouteDistM <= 0 && parsed.isNotEmpty()) {
                totalRouteDistM = parsed.last().distanceM
            }
            if (destinationLat == 0.0 && parsed.isNotEmpty()) {
                destinationLat = parsed.last().lat
                destinationLon = parsed.last().lon
            }

            val fuelArr = root.optJSONArray("fuelStations")
            val parsedFuel = ArrayList<FuelStation>()
            if (fuelArr != null) {
                for (i in 0 until fuelArr.length()) {
                    val st = fuelArr.optJSONObject(i) ?: continue
                    val distKm = st.optInt("distanceKm", 0)
                    parsedFuel.add(
                        FuelStation(
                            lat = st.optDouble("lat", 0.0),
                            lon = st.optDouble("lon", 0.0),
                            routeDistM = st.optInt("routeDistM", distKm * 1000),
                            distanceKm = distKm,
                            brand = st.optString("brand", "Stacja"),
                            is24h = st.optBoolean("is24h", false),
                            isMotorway = st.optBoolean("isMotorway", false),
                            sideCode = normalizeSideCode(st.optString("sideShort", ""))
                        )
                    )
                }
            }
            fuelStations = parsedFuel

            val worksArr = root.optJSONArray("roadworks")
            val parsedWorks = ArrayList<RoadworkItem>()
            if (worksArr != null) {
                for (i in 0 until worksArr.length()) {
                    val w = worksArr.optJSONObject(i) ?: continue
                    parsedWorks.add(
                        RoadworkItem(
                            lat = w.optDouble("lat", 0.0),
                            lon = w.optDouble("lon", 0.0),
                            routeDistM = w.optInt("routeDistM", w.optInt("distanceKm", 0) * 1000),
                            distanceKm = w.optInt("distanceKm", 0),
                            icon = w.optString("icon", "🚧"),
                            title = w.optString("title", "Utrudnienie")
                        )
                    )
                }
            }
            roadworks = parsedWorks
            lastWeatherRefreshMs = System.currentTimeMillis()
            resetOffRouteTracker()
            val destKey = String.format(Locale.US, "%.3f,%.3f", destinationLat, destinationLon)
            if (destKey != lastSyncedDestKey) {
                lastSyncedDestKey = destKey
                announcedKeys.clear()
                announcedCodeTimes.clear()
                lastVoiceTempC = null
                lastVoiceIcon = null
                lastVoiceSeverity = null
                lastVoicePrecipMm = null
                lastVoiceRouteDistM = -100_000
                lastVoiceAtMs = System.currentTimeMillis()
            }
        } catch (_: Exception) {
            // ignore malformed JSON
        }
    }

    /**
     * Pick the next upcoming fuel station ahead of carRouteDistM:
     * - On motorways/expressways (isMotorway == true): prefer right-side ("P") when twin MOPs sit within 1.4 km.
     * - On ordinary roads: show BOTH P and L stations in exact driving order (100% consistent with the map!).
     */
    private fun pickNextFuelStation(carRouteDistM: Int): FuelStation? {
        val ahead = fuelStations.filter { it.routeDistM >= carRouteDistM - 150 }
        if (ahead.isEmpty()) return null
        val first = ahead.first()
        if (first.sideCode == "L" && first.isMotorway) {
            val rightTwin = ahead.firstOrNull {
                it.sideCode == "P" && abs(it.routeDistM - first.routeDistM) <= 1400
            }
            if (rightTwin != null) return rightTwin
        }
        return first
    }

    private fun resolveAltitudeMsl(location: Location?, fallbackElevM: Int?): Int? {
        if (location != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && location.hasMslAltitude()) {
                return max(0, location.mslAltitudeMeters.roundToInt())
            }
            if (location.hasAltitude()) {
                // Convert WGS84 ellipsoidal height to approx Poland MSL (-38 m geoid undulation)
                return max(0, (location.altitude - 38.0).roundToInt())
            }
        }
        return fallbackElevM
    }

    private fun formatFuelAndAltLine(station: FuelStation?, roadDistMeters: Int?, altM: Int?): String? {
        val fuelPart = if (station != null) {
            val distTxt = when {
                roadDistMeters != null && roadDistMeters < 850 -> "<1 km"
                roadDistMeters != null -> "${max(1, (roadDistMeters / 1000.0).roundToInt())} km"
                else -> "${max(1, station.distanceKm)} km"
            }
            buildString {
                append("⛽ ")
                append(station.brand)
                if (station.is24h) append(" 24/7")
                append(" • ")
                append(distTxt)
                if (station.sideCode.isNotBlank()) {
                    append(" ")
                    append(station.sideCode)
                }
            }
        } else null

        val altPart = if (altM != null) "⛰️ ${altM}m" else null
        return when {
            fuelPart != null && altPart != null -> "$fuelPart • $altPart"
            fuelPart != null -> fuelPart
            altPart != null -> "⛰️ $altM m n.p.m."
            else -> null
        }
    }

    private fun shortWeatherCondition(text: String): String {
        val clean = text.trim()
        return when {
            clean.length <= 18 -> clean
            clean.contains("bezchmurnie", ignoreCase = true) -> "Pogodnie"
            clean.contains("zachmurzenie", ignoreCase = true) -> "Zachmurzenie"
            clean.contains("mżawk", ignoreCase = true) -> "Mżawka"
            clean.contains("deszcz", ignoreCase = true) -> "Deszcz"
            clean.contains("śnieg", ignoreCase = true) -> "Śnieg"
            clean.contains("burz", ignoreCase = true) -> "Burza"
            clean.contains("mgł", ignoreCase = true) -> "Mgła"
            else -> clean.take(16) + "…"
        }
    }

    private fun refreshInitialPillState() {
        val loc = lastCarLocation
        if (loc != null && checkpoints.isNotEmpty()) {
            onLocationChanged(loc)
            return
        }

        val nextFuel = pickNextFuelStation(0)
        val initElev = checkpoints.firstOrNull()?.elevationM
        val fuelText = formatFuelAndAltLine(nextFuel, nextFuel?.routeDistM, initElev)

        // Always focus on UPCOMING weather AHEAD (~15+ km down the road, never current spot!)
        val aheadHazard = checkpoints.firstOrNull { it.distanceM >= 5_000 && it.severity >= 1 }
            ?: checkpoints.firstOrNull { it.severity >= 1 }
        val aheadCp = checkpoints.firstOrNull { it.distanceM >= 15_000 }
            ?: checkpoints.getOrNull(1)
            ?: checkpoints.lastOrNull()

        if (aheadHazard != null) {
            val distTxt = if (aheadHazard.distanceKm <= 1) "1 km" else "${aheadHazard.distanceKm} km"
            val tag = aheadHazard.alertShort.ifBlank { shortWeatherCondition(aheadHazard.weatherText) }
            val title = "${aheadHazard.icon} $distTxt • ${aheadHazard.tempC}°C • $tag"
            val sub = buildString {
                append(aheadHazard.placeName)
                if (aheadHazard.etaText.isNotBlank()) append(" • ${aheadHazard.etaText}")
            }
            currentSpeakSummary =
                "Przed Tobą za około ${aheadHazard.distanceKm} kilometrów, w okolicach ${aheadHazard.placeName}: ${aheadHazard.alertTitle}, ${aheadHazard.tempC} stopni. ${aheadHazard.alertDetail}"
            updateOverlayUi(title, sub, fuelText, aheadHazard.severity)
            updateNotification("$title ($sub)")
        } else if (aheadCp != null) {
            val distTxt = if (aheadCp.distanceKm <= 1) "1 km" else "${aheadCp.distanceKm} km"
            val cond = shortWeatherCondition(aheadCp.weatherText)
            val title = "${aheadCp.weatherIcon} $distTxt • ${aheadCp.tempC}°C • $cond"
            val sub = buildString {
                append(aheadCp.placeName)
                if (aheadCp.etaText.isNotBlank()) append(" • ${aheadCp.etaText}")
            }
            currentSpeakSummary =
                "Przed Tobą dobra pogoda: za około ${aheadCp.distanceKm} kilometrów ${aheadCp.tempC} stopni, ${aheadCp.weatherText}."
            updateOverlayUi(title, sub, fuelText, 0)
            updateNotification("$title ($sub)")
        } else {
            updateOverlayUi("⛅ GoodRoad aktywny", "Monitoruję pogodę przed autem", fuelText, 0)
        }
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).roundToInt()
    }

    private fun severityBorderColor(severity: Int): Int {
        return when (severity) {
            3 -> Color.parseColor("#EF4444")
            2 -> Color.parseColor("#F97316")
            1 -> Color.parseColor("#EAB308")
            else -> Color.parseColor("#22C55E")
        }
    }

    private var currentSeverity: Int = 0

    private fun ensureOverlayCreated() {
        if (overlayView != null) return
        val wm = windowManager ?: return

        val screenWidthPx = resources.displayMetrics.widthPixels
        val maxTextWidthPx = min(dp(300), max(dp(200), screenWidthPx - dp(36)))

        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(18).toFloat()
            setColor(Color.parseColor("#F00F172A"))
            setStroke(dp(2), severityBorderColor(0))
        }
        pillBackground = bg

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bg
            setPadding(dp(11), dp(7), dp(11), dp(7))
            elevation = dp(8).toFloat()
        }

        // Clean, compact 2-line floating pill (ONLY upcoming weather + fuel station, slightly smaller so text always fits!)
        val titleTv = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            maxWidth = maxTextWidthPx
            ellipsize = TextUtils.TruncateAt.END
            text = "⛅ GoodRoad"
        }

        val fuelTv = TextView(this).apply {
            setTextColor(Color.parseColor("#38BDF8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            maxWidth = maxTextWidthPx
            ellipsize = TextUtils.TruncateAt.END
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(2)
            }
        }

        container.addView(titleTv)
        container.addView(fuelTv)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(10)
            y = dp(126)
        }

        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        val dismissThresholdPx = dp(42)
        var initialX = 0
        var initialY = 0
        var initialTouchX = 0f
        var initialTouchY = 0f
        var isDragging = false
        var inDismissEdge = false
        var downTimeMs = 0L

        container.setOnTouchListener { _, event ->
            val metrics = resources.displayMetrics
            val pillW = max(container.width, dp(160))
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    isDragging = false
                    inDismissEdge = false
                    downTimeMs = System.currentTimeMillis()
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - initialTouchX).roundToInt()
                    val dy = (event.rawY - initialTouchY).roundToInt()
                    if (!isDragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                        isDragging = true
                    }
                    if (isDragging) {
                        val nextX = initialX + dx
                        val nextY = (initialY + dy).coerceIn(dp(24), max(dp(24), metrics.heightPixels - dp(90)))
                        params.x = nextX
                        params.y = nextY

                        val nearLeftEdge = nextX <= -dismissThresholdPx
                        val nearRightEdge = (nextX + pillW) >= (metrics.widthPixels + dismissThresholdPx)
                        inDismissEdge = nearLeftEdge || nearRightEdge

                        container.alpha = if (inDismissEdge) 0.45f else 1.0f
                        pillBackground?.setStroke(
                            dp(2),
                            if (inDismissEdge) Color.parseColor("#EF4444") else severityBorderColor(currentSeverity)
                        )
                        try {
                            wm.updateViewLayout(container, params)
                        } catch (_: Exception) {
                            // view detached
                        }
                    }
                    true
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    if (isDragging) {
                        if (inDismissEdge) {
                            stopSelf()
                        } else {
                            // Snap cleanly inside screen bounds so entire text remains readable
                            container.alpha = 1.0f
                            pillBackground?.setStroke(dp(2), severityBorderColor(currentSeverity))
                            val maxX = max(dp(6), metrics.widthPixels - pillW - dp(6))
                            params.x = params.x.coerceIn(dp(6), maxX)
                            try {
                                wm.updateViewLayout(container, params)
                            } catch (_: Exception) {
                                // ignore
                            }
                        }
                    } else if (event.action == MotionEvent.ACTION_UP) {
                        val pressDuration = System.currentTimeMillis() - downTimeMs
                        if (pressDuration >= 500L) {
                            openGoodRoadActivity()
                        } else {
                            speakPolish(currentSpeakSummary)
                        }
                    }
                    true
                }

                else -> false
            }
        }

        try {
            container.visibility = if (isAppInForeground) View.GONE else View.VISIBLE
            wm.addView(container, params)
            overlayView = container
            overlayParams = params
            pillTitleView = titleTv
            pillFuelView = fuelTv
        } catch (_: Exception) {
            overlayView = null
        }
    }

    private fun openGoodRoadActivity() {
        try {
            val intent = Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            startActivity(intent)
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun applyOverlayVisibility() {
        mainHandler.post {
            overlayView?.visibility = if (isAppInForeground) View.GONE else View.VISIBLE
        }
    }

    private fun updateOverlayUi(title: String, subtitle: String, fuelLine: String?, severity: Int) {
        currentSeverity = severity
        mainHandler.post {
            pillTitleView?.text = title
            if (!fuelLine.isNullOrBlank()) {
                pillFuelView?.text = fuelLine
                pillFuelView?.visibility = View.VISIBLE
            } else {
                pillFuelView?.visibility = View.GONE
            }
            pillBackground?.setStroke(dp(2), severityBorderColor(severity))
            val view = overlayView
            val params = overlayParams
            val wm = windowManager
            if (view != null) {
                view.visibility = if (isAppInForeground) View.GONE else View.VISIBLE
                // Explicitly measure exact required width & height (+6dp safety padding for emoji widths) so text NEVER clips!
                val maxPillW = max(dp(200), resources.displayMetrics.widthPixels - dp(20))
                view.measure(
                    View.MeasureSpec.makeMeasureSpec(maxPillW, View.MeasureSpec.AT_MOST),
                    View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
                )
                if (wm != null && params != null) {
                    val targetW = min(maxPillW, view.measuredWidth + dp(6))
                    params.width = targetW
                    params.height = view.measuredHeight
                    val maxX = max(dp(6), resources.displayMetrics.widthPixels - targetW - dp(6))
                    params.x = params.x.coerceIn(dp(6), maxX)
                    try {
                        wm.updateViewLayout(view, params)
                    } catch (_: Exception) {
                        // ignore
                    }
                }
            }
        }
    }

    private fun removeOverlay() {
        val view = overlayView ?: return
        overlayView = null
        try {
            windowManager?.removeView(view)
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun scheduleBriefing(text: String, delayMs: Long) {
        delayedBriefingRunnable?.let { mainHandler.removeCallbacks(it) }
        val runnable = Runnable {
            if (voiceEnabled) {
                speakPolish(text)
            }
        }
        delayedBriefingRunnable = runnable
        mainHandler.postDelayed(runnable, delayMs.coerceAtLeast(500L))
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts?.language = Locale.forLanguageTag("pl-PL")
            tts?.setSpeechRate(0.98f)
            tts?.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    scheduleAbandonAudioFocus()
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    scheduleAbandonAudioFocus()
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    scheduleAbandonAudioFocus()
                }
            })
            ttsReady = true
            val queued = pendingSpeech
            if (!queued.isNullOrBlank()) {
                pendingSpeech = null
                speakPolish(queued)
            }
        }
    }

    private fun requestAudioFocus() {
        abandonFocusRunnable?.let { mainHandler.removeCallbacks(it) }
        abandonFocusRunnable = null
        val am = audioManager ?: return
        try {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            // AUDIOFOCUS_GAIN_TRANSIENT cleanly ducks/pauses music and yields competing nav voice prompts
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attrs)
                .setAcceptsDelayedFocusGain(false)
                .setOnAudioFocusChangeListener { /* handled via utterance lifecycle */ }
                .build()
            audioFocusRequest = req
            am.requestAudioFocus(req)
        } catch (_: Throwable) {
            // Never crash on audio focus edge cases
        }
    }

    private fun scheduleAbandonAudioFocus() {
        abandonFocusRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable { abandonAudioFocus() }
        abandonFocusRunnable = r
        mainHandler.postDelayed(r, 260L)
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        val req = audioFocusRequest ?: return
        audioFocusRequest = null
        try {
            am.abandonAudioFocusRequest(req)
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun speakPolish(text: String) {
        if (text.isBlank()) return
        if (!ttsReady) {
            pendingSpeech = text
            return
        }
        pendingSpeakRunnable?.let { mainHandler.removeCallbacks(it) }
        requestAudioFocus()
        // Wait 200 ms after grabbing transient focus so car Bluetooth / music ducks BEFORE the first word
        val speakTask = Runnable {
            try {
                val params = Bundle().apply {
                    putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                }
                val utteranceId = "goodroad_${UUID.randomUUID()}"
                tts?.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
            } catch (_: Throwable) {
                abandonAudioFocus()
            }
        }
        pendingSpeakRunnable = speakTask
        mainHandler.postDelayed(speakTask, 200L)
    }

    private fun startLocationUpdates() {
        if (locationListening) return
        val lm = locationManager ?: return
        val hasFine =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val hasCoarse =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!hasFine && !hasCoarse) return

        try {
            if (hasFine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 4000L, 25f, this, Looper.getMainLooper())
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 8000L, 60f, this, Looper.getMainLooper())
            }
            locationListening = true
        } catch (_: Exception) {
            locationListening = false
        }
    }

    private fun stopLocationUpdates() {
        if (!locationListening) return
        try {
            locationManager?.removeUpdates(this)
        } catch (_: Exception) {
            // ignore
        }
        locationListening = false
    }

    private fun isDenseUrbanDriving(location: Location): Boolean {
        val speedKmh = if (location.hasSpeed()) location.speed * 3.6 else null
        if (speedKmh != null && speedKmh >= 0.0) {
            recentSpeedsKmh.addLast(speedKmh)
            if (recentSpeedsKmh.size > 10) recentSpeedsKmh.removeFirst()
        }
        val avgSpeed = if (recentSpeedsKmh.size >= 3) recentSpeedsKmh.average() else speedKmh

        if (speedKmh != null && speedKmh >= 62.0) return false
        if (avgSpeed != null && avgSpeed >= 56.0) return false

        val distBuf = FloatArray(1)
        val first = checkpoints.firstOrNull()
        val last = checkpoints.lastOrNull()
        val nearStart = if (first != null) {
            Location.distanceBetween(location.latitude, location.longitude, first.lat, first.lon, distBuf)
            distBuf[0] < 5500f
        } else false
        val nearEnd = if (last != null) {
            Location.distanceBetween(location.latitude, location.longitude, last.lat, last.lon, distBuf)
            distBuf[0] < 5500f
        } else false

        if ((nearStart || nearEnd) && (speedKmh == null || speedKmh < 55.0)) return true
        if (avgSpeed != null && avgSpeed < 46.0) return true
        return false
    }

    /**
     * Project car onto the dense ~2-3 km routePath polyline (fallback: checkpoints)
     * so carRouteDistM & offRouteM are exact along mountain & highway curves (matching Google Maps km!).
     */
    private fun estimateCarRouteProjection(location: Location, closestCpIdx: Int): Pair<Int, Float> {
        val distBuf = FloatArray(1)
        val nodes = if (routePath.size >= 2) {
            routePath
        } else {
            checkpoints.map { RoutePathNode(it.lat, it.lon, it.distanceM) }
        }
        if (nodes.isEmpty()) return Pair(0, 0f)
        if (nodes.size == 1) {
            Location.distanceBetween(location.latitude, location.longitude, nodes[0].lat, nodes[0].lon, distBuf)
            return Pair(nodes[0].distM, distBuf[0])
        }

        var closestIdx = 0
        var minNodeDist = Float.MAX_VALUE
        for (i in nodes.indices) {
            val n = nodes[i]
            Location.distanceBetween(location.latitude, location.longitude, n.lat, n.lon, distBuf)
            if (distBuf[0] < minNodeDist) {
                minNodeDist = distBuf[0]
                closestIdx = i
            }
        }

        fun projectSegment(a: RoutePathNode, b: RoutePathNode): Pair<Double, Float> {
            val cosLat = cos(Math.toRadians(a.lat))
            val ax = a.lon * cosLat
            val ay = a.lat
            val bx = b.lon * cosLat
            val by = b.lat
            val px = location.longitude * cosLat
            val py = location.latitude
            val dx = bx - ax
            val dy = by - ay
            val lenSq = dx * dx + dy * dy
            if (lenSq <= 1e-12) return Pair(0.0, Float.MAX_VALUE)
            val t = (((px - ax) * dx + (py - ay) * dy) / lenSq).coerceIn(0.0, 1.0)
            val projLat = a.lat + t * (b.lat - a.lat)
            val projLon = a.lon + t * (b.lon - a.lon)
            Location.distanceBetween(location.latitude, location.longitude, projLat, projLon, distBuf)
            return Pair(t, distBuf[0])
        }

        var bestDistM = nodes[closestIdx].distM
        var bestOffRouteM = minNodeDist

        val segStart = max(0, closestIdx - 4)
        val segEnd = min(nodes.size - 2, closestIdx + 3)
        for (i in segStart..segEnd) {
            val a = nodes[i]
            val b = nodes[i + 1]
            val (t, offM) = projectSegment(a, b)
            if (offM < bestOffRouteM) {
                bestOffRouteM = offM
                bestDistM = (a.distM + t * (b.distM - a.distM)).roundToInt()
            }
        }
        return Pair(bestDistM, bestOffRouteM)
    }

    override fun onLocationChanged(location: Location) {
        lastCarLocation = location
        if (checkpoints.isEmpty()) return

        val distBuf = FloatArray(1)
        var closestIdx = 0
        var minDist = Float.MAX_VALUE
        for (i in checkpoints.indices) {
            val cp = checkpoints[i]
            Location.distanceBetween(location.latitude, location.longitude, cp.lat, cp.lon, distBuf)
            if (distBuf[0] < minDist) {
                minDist = distBuf[0]
                closestIdx = i
            }
        }

        val (carRouteDistM, offRouteM) = estimateCarRouteProjection(location, closestIdx)
        val inDenseCity = isDenseUrbanDriving(location)
        val nowMs = System.currentTimeMillis()
        if (location.provider == LocationManager.GPS_PROVIDER) {
            lastGpsFixMs = nowMs
        }

        // 1. Relaxed, hysteresis-confirmed Off-Route Detection (prevents false triggers from cell-tower jumps / bends):
        // - Ignore coarse network fixes when GPS is active, and ignore fixes with accuracy > 120 m.
        // - City: confirm >= 1.5 km off-route across >= 3 fixes (>= 20s, >= 350 m moved) -> SILENT route update (no weather speech).
        // - Intercity: confirm >= 3.5 km off-route across >= 3 fixes (>= 25s, >= 500 m moved) -> route update (speak ONLY if weather changed).
        val isCoarseNetworkWhileGpsActive =
            location.provider == LocationManager.NETWORK_PROVIDER && (nowMs - lastGpsFixMs < 45_000L)
        val isAccurateFix = !isCoarseNetworkWhileGpsActive && (!location.hasAccuracy() || location.accuracy <= 120f)
        val offThresholdM = if (inDenseCity) 1500f else 3500f
        val resetThresholdM = if (inDenseCity) 900f else 2200f
        val requiredDurationMs = if (inDenseCity) 20_000L else 25_000L
        val requiredMovedM = if (inDenseCity) 350f else 500f

        if (isAccurateFix) {
            if (offRouteM > offThresholdM) {
                if (offRouteStreak == 0) {
                    offRouteStartMs = nowMs
                    offRouteStartLat = location.latitude
                    offRouteStartLon = location.longitude
                }
                offRouteStreak += 1
            } else if (offRouteM < resetThresholdM) {
                resetOffRouteTracker()
            }
        }

        val movedSinceOffStartM = if (offRouteStreak > 0) {
            Location.distanceBetween(offRouteStartLat, offRouteStartLon, location.latitude, location.longitude, distBuf)
            distBuf[0]
        } else 0f

        val sustainedOffRoute =
            offRouteStreak >= 3 &&
                (nowMs - offRouteStartMs >= requiredDurationMs) &&
                movedSinceOffStartM >= requiredMovedM
        val cooldownOk =
            (nowMs - lastOffRouteRerouteMs > OFF_ROUTE_COOLDOWN_MS) ||
                (offRouteM > 8000f && nowMs - lastOffRouteRerouteMs > 60_000L)

        val shouldBgReroute =
            !bgBusy &&
                destinationLat != 0.0 &&
                sustainedOffRoute &&
                cooldownOk

        if (shouldBgReroute) {
            lastOffRouteRerouteMs = nowMs
            resetOffRouteTracker()
            pendingRerouteLatLon = Pair(location.latitude, location.longitude)
            triggerBackgroundReroute(location.latitude, location.longitude, speakResult = !inDenseCity)
        } else if (!bgBusy && (nowMs - lastWeatherRefreshMs > WEATHER_REFRESH_INTERVAL_MS)) {
            // 2. Periodic 10-minute live weather refresh for remaining checkpoints ahead
            lastWeatherRefreshMs = nowMs
            triggerPeriodicWeatherRefresh(closestIdx, location)
        }

        // 3. Nearest upcoming roadside fuel station ahead (exact road distance along routePath!) + altitude MSL
        val nextFuel = pickNextFuelStation(carRouteDistM)
        val fuelRoadDistM = if (nextFuel != null) max(0, nextFuel.routeDistM - carRouteDistM) else null
        val currentAltM = resolveAltitudeMsl(location, checkpoints.getOrNull(closestIdx)?.elevationM)
        val fuelLine = formatFuelAndAltLine(nextFuel, fuelRoadDistM, currentAltM)
        val fuelSpeakSuffix = if (nextFuel != null && fuelRoadDistM != null) {
            val kmFuel = max(1, (fuelRoadDistM / 1000.0).roundToInt())
            val sideSpoken = when (nextFuel.sideCode) {
                "P" -> " po prawej"
                "L" -> " po lewej"
                else -> ""
            }
            " Najbliższa stacja: ${nextFuel.brand}$sideSpoken, za $kmFuel kilometrów."
        } else {
            ""
        }

        // 4. Nearest roadwork within 30 km ahead (exact road distance)
        val nextWork = roadworks.firstOrNull { it.routeDistM >= carRouteDistM + 400 && it.routeDistM <= carRouteDistM + 30_000 }
        val workHint = if (nextWork != null) {
            val wKm = max(1, ((nextWork.routeDistM - carRouteDistM) / 1000.0).roundToInt())
            "${nextWork.icon} $wKm km"
        } else {
            ""
        }

        // 5. Look AHEAD of the car (never current spot!) using EXACT road distance (matches Google Maps km!)
        val upcomingHazard = checkpoints.firstOrNull { it.distanceM >= carRouteDistM + 2_500 && it.severity >= 1 }
        val aheadCp = checkpoints.firstOrNull { it.distanceM >= carRouteDistM + 15_000 }
            ?: checkpoints.getOrNull(min(checkpoints.size - 1, closestIdx + 1))
            ?: checkpoints.last()
        val remRoadKm = max(1, ((totalRouteDistM - carRouteDistM) / 1000.0).roundToInt())

        if (upcomingHazard != null) {
            val distKm = max(1, ((upcomingHazard.distanceM - carRouteDistM) / 1000.0).roundToInt())
            val tag = upcomingHazard.alertShort.ifBlank { shortWeatherCondition(upcomingHazard.weatherText) }
            val title = "${upcomingHazard.icon} $distKm km • ${upcomingHazard.tempC}°C • $tag"
            val sub = buildString {
                if (workHint.isNotBlank()) {
                    append(workHint)
                    append(" • ")
                }
                append(upcomingHazard.placeName)
                if (upcomingHazard.etaText.isNotBlank()) append(" • ${upcomingHazard.etaText}")
            }
            currentSpeakSummary =
                "Do celu $remRoadKm kilometrów. Przed Tobą za $distKm kilometrów: ${upcomingHazard.alertTitle}, ${upcomingHazard.tempC} stopni.$fuelSpeakSuffix"

            updateOverlayUi(title, sub, fuelLine, upcomingHazard.severity)
            updateNotification(if (fuelLine != null) "$title | $fuelLine" else "$title ($sub)")

            val key = "${upcomingHazard.index}-${upcomingHazard.alertCode}"
            val lastCodeMs = announcedCodeTimes[upcomingHazard.alertCode] ?: 0L
            if (
                voiceEnabled &&
                distKm <= ANNOUNCE_RADIUS_KM &&
                !announcedKeys.contains(key) &&
                (nowMs - lastCodeMs > ALERT_CODE_COOLDOWN_MS)
            ) {
                announcedKeys.add(key)
                if (upcomingHazard.alertCode.isNotBlank()) {
                    announcedCodeTimes[upcomingHazard.alertCode] = nowMs
                }
                speakPolish(
                    "Uwaga kierowco. Za około $distKm kilometrów, w okolicach ${upcomingHazard.placeName}, ${upcomingHazard.alertTitle}, temperatura ${upcomingHazard.tempC} stopni. ${upcomingHazard.alertDetail}"
                )
            }
        } else {
            val distAheadKm = max(1, ((aheadCp.distanceM - carRouteDistM) / 1000.0).roundToInt())
            val cond = shortWeatherCondition(aheadCp.weatherText)
            val title = "${aheadCp.weatherIcon} $distAheadKm km • ${aheadCp.tempC}°C • $cond"
            val sub = buildString {
                if (workHint.isNotBlank()) {
                    append(workHint)
                    append(" • ")
                }
                append(aheadCp.placeName)
                if (aheadCp.etaText.isNotBlank()) append(" • ${aheadCp.etaText}")
            }
            currentSpeakSummary =
                "Do celu $remRoadKm kilometrów. Przed Tobą za $distAheadKm kilometrów ${aheadCp.tempC} stopni, ${aheadCp.weatherText}. Brak zagrożeń.$fuelSpeakSuffix"

            updateOverlayUi(title, sub, fuelLine, 0)
            updateNotification(if (fuelLine != null) "$title | $fuelLine" else "$title ($sub)")
        }

        // Record weather baseline for future significant-change voice alerts
        if (baselineTempC == null) {
            baselineTempC = aheadCp.tempC
            baselineSeverity = aheadCp.severity
            baselinePrecipMm = aheadCp.precipMm
        }

        // Adaptive voice updates as you drive (frequent if dynamic, rare if mild, silent if steady!)
        maybeSpeakAdaptiveWeatherUpdate(aheadCp, carRouteDistM, location)
    }

    private fun maybeSpeakAdaptiveWeatherUpdate(aheadCp: RouteCheckpoint, carRouteDistM: Int, location: Location) {
        if (!voiceEnabled) return
        val nowMs = System.currentTimeMillis()
        // Initialize baseline silently right after route start so we don't duplicate the 30s briefing
        if (lastVoiceTempC == null) {
            lastVoiceTempC = aheadCp.tempC
            lastVoiceIcon = aheadCp.weatherIcon
            lastVoiceSeverity = aheadCp.severity
            lastVoicePrecipMm = aheadCp.precipMm
            lastVoiceRouteDistM = carRouteDistM
            return
        }

        val prevT = lastVoiceTempC ?: aheadCp.tempC
        val prevIcon = lastVoiceIcon ?: aheadCp.weatherIcon
        val prevSev = lastVoiceSeverity ?: 0
        val prevP = lastVoicePrecipMm ?: 0.0

        val distSinceLastKm = abs(carRouteDistM - lastVoiceRouteDistM) / 1000
        val minSinceLast = (nowMs - lastVoiceAtMs) / 60_000L

        val tempDiff = abs(aheadCp.tempC - prevT)
        val crossedFreeze = (prevT > 1 && aheadCp.tempC <= 1) || (prevT <= 1 && aheadCp.tempC >= 3)
        val precipChanged = (prevP < 0.3 && aheadCp.precipMm >= 0.6) || (prevP >= 0.6 && aheadCp.precipMm < 0.15)
        val iconChanged = aheadCp.weatherIcon != prevIcon
        val sevChanged = aheadCp.severity != prevSev

        val isDynamic = sevChanged || crossedFreeze || precipChanged || iconChanged || tempDiff >= 3
        val isMild = tempDiff >= 2

        val distBuf = FloatArray(1)
        Location.distanceBetween(location.latitude, location.longitude, aheadCp.lat, aheadCp.lon, distBuf)
        val aheadKm = max(5, (distBuf[0] / 1000f).roundToInt())

        var speech: String? = null
        if (isDynamic && distSinceLastKm >= 20 && minSinceLast >= 10) {
            speech = when {
                prevT > 1 && aheadCp.tempC <= 1 ->
                    "Zmiana pogody przed Tobą. Za około $aheadKm kilometrów temperatura spada do ${aheadCp.tempC} stopni, ${aheadCp.weatherText}. Uwaga na śliską nawierzchnię."
                prevP >= 0.6 && aheadCp.precipMm < 0.15 && aheadCp.severity == 0 ->
                    "Poprawa pogody przed Tobą. Za około $aheadKm kilometrów opady ustają, ${aheadCp.tempC} stopni, ${aheadCp.weatherText}."
                aheadCp.alertTitle.isNotBlank() ->
                    "Zmiana pogody przed Tobą. Za około $aheadKm kilometrów: ${aheadCp.alertTitle}, ${aheadCp.tempC} stopni."
                else ->
                    "Zmiana pogody przed Tobą. Za około $aheadKm kilometrów: ${aheadCp.weatherText}, temperatura ${aheadCp.tempC} stopni."
            }
        } else if (isMild && distSinceLastKm >= 70 && minSinceLast >= 35) {
            speech =
                "Aktualizacja pogody przed Tobą. Za około $aheadKm kilometrów ${aheadCp.tempC} stopni, ${aheadCp.weatherText}."
        }
        // Nearly constant weather (<= 1°C, same icon, no new hazard) -> stay peacefully silent!

        if (speech != null) {
            lastVoiceTempC = aheadCp.tempC
            lastVoiceIcon = aheadCp.weatherIcon
            lastVoiceSeverity = aheadCp.severity
            lastVoicePrecipMm = aheadCp.precipMm
            lastVoiceRouteDistM = carRouteDistM
            lastVoiceAtMs = nowMs
            speakPolish(speech)
        }
    }

    private fun httpGetString(urlStr: String, timeoutMs: Int = 9000): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                setRequestProperty("User-Agent", "GoodRoad-Android/1.4")
            }
            if (conn.responseCode in 200..299) {
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
            } else {
                null
            }
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun describeWmoPl(code: Int): Pair<String, String> {
        return when (code) {
            0 -> Pair("☀️", "Bezchmurnie")
            1 -> Pair("🌤️", "Pogodnie")
            2 -> Pair("⛅", "Zachmurzenie")
            3 -> Pair("☁️", "Pochmurno")
            45, 48 -> Pair("🌫️", "Mgła")
            51, 53, 55 -> Pair("🌦️", "Mżawka")
            56, 57, 66, 67 -> Pair("🧊", "Marznący opad")
            61, 63, 80, 81 -> Pair("🌧️", "Deszcz")
            65, 82 -> Pair("⛈️", "Ulewa")
            71, 73, 75, 77, 85, 86 -> Pair("🌨️", "Śnieg")
            95, 96, 99 -> Pair("⛈️", "Burza")
            else -> Pair("🌥️", "Zmiennie")
        }
    }

    private fun classifyHazard(tempC: Double, precipMm: Double, gustsKmh: Double, wmoCode: Int): Triple<Int, String, String> {
        return when {
            wmoCode in setOf(56, 57, 66, 67) || (tempC <= 1.0 && precipMm >= 0.2) ->
                Triple(3, "GOŁOLEDŹ", "Ryzyko gołoledzi")
            wmoCode in setOf(95, 96, 99) ->
                Triple(3, "BURZA", "Burza na trasie")
            precipMm >= 4.0 || wmoCode in setOf(65, 82) ->
                Triple(2, "ULEWA", "Silne opady deszczu")
            wmoCode in setOf(71, 73, 75, 77, 85, 86) ->
                Triple(2, "ŚNIEG", "Opady śniegu")
            wmoCode in setOf(45, 48) ->
                Triple(2, "MGŁA", "Ograniczona widoczność, mgła")
            gustsKmh >= 65.0 ->
                Triple(2, "WIATR", "Silne porywy wiatru")
            precipMm >= 0.8 || wmoCode in setOf(61, 63, 80, 81) ->
                Triple(1, "DESZCZ", "Opady deszczu")
            else -> Triple(0, "", "")
        }
    }

    private fun fetchOpenMeteoForPoints(points: List<Triple<Double, Double, Long>>): List<TupleWeather>? {
        if (points.isEmpty()) return null
        val lats = points.joinToString(",") { String.format(Locale.US, "%.4f", it.first) }
        val lons = points.joinToString(",") { String.format(Locale.US, "%.4f", it.second) }
        val url =
            "https://api.open-meteo.com/v1/forecast?latitude=$lats&longitude=$lons" +
                "&hourly=temperature_2m,soil_temperature_0cm,precipitation,weather_code,wind_gusts_10m" +
                "&wind_speed_unit=kmh&timeformat=unixtime&timezone=UTC&forecast_days=2"
        val raw = httpGetString(url, 9000) ?: return null
        return try {
            val arr = if (raw.trimStart().startsWith("[")) JSONArray(raw) else JSONArray().put(JSONObject(raw))
            val out = ArrayList<TupleWeather>()
            for (i in 0 until min(points.size, arr.length())) {
                val obj = arr.getJSONObject(i)
                val elevM = if (obj.has("elevation")) obj.optDouble("elevation").roundToInt() else null
                val hourly = obj.getJSONObject("hourly")
                val times = hourly.getJSONArray("time")
                val temps = hourly.getJSONArray("temperature_2m")
                val soils = hourly.optJSONArray("soil_temperature_0cm")
                val precips = hourly.getJSONArray("precipitation")
                val codes = hourly.getJSONArray("weather_code")
                val gusts = hourly.getJSONArray("wind_gusts_10m")

                val targetSec = points[i].third / 1000L
                var bestIdx = 0
                var bestDiff = Long.MAX_VALUE
                for (t in 0 until times.length()) {
                    val diff = abs(times.getLong(t) - targetSec)
                    if (diff < bestDiff) {
                        bestDiff = diff
                        bestIdx = t
                    }
                }
                val tAir = temps.optDouble(bestIdx, 0.0)
                val tSoil = soils?.optDouble(bestIdx, tAir) ?: tAir
                out.add(
                    TupleWeather(
                        tempC = tAir,
                        surfaceTempC = tSoil,
                        precipMm = precips.optDouble(bestIdx, 0.0),
                        wmoCode = codes.optInt(bestIdx, 0),
                        gustsKmh = gusts.optDouble(bestIdx, 0.0),
                        elevationM = elevM
                    )
                )
            }
            out
        } catch (_: Exception) {
            null
        }
    }

    private data class TupleWeather(
        val tempC: Double,
        val surfaceTempC: Double,
        val precipMm: Double,
        val wmoCode: Int,
        val gustsKmh: Double,
        val elevationM: Int?
    )

    private fun triggerPeriodicWeatherRefresh(closestIdx: Int, carLoc: Location) {
        val currentCps = checkpoints
        if (currentCps.size < 2 || closestIdx >= currentCps.size - 1) return
        bgBusy = true

        bgExecutor.execute {
            try {
                val nowMs = System.currentTimeMillis()
                val speedMps = if (carLoc.hasSpeed() && carLoc.speed > 5f) carLoc.speed.toDouble() else 25.0 // ~90 km/h
                val remaining = currentCps.subList(closestIdx, currentCps.size)
                val startDistM = remaining.first().distanceM
                val queryPts = remaining.map { cp ->
                    val deltaM = max(0, cp.distanceM - startDistM)
                    val etaMs = nowMs + ((deltaM / speedMps) * 1000.0).toLong()
                    Triple(cp.lat, cp.lon, etaMs)
                }

                val fresh = fetchOpenMeteoForPoints(queryPts) ?: return@execute
                val hhmm = SimpleDateFormat("HH:mm", Locale.getDefault())
                val updated = ArrayList<RouteCheckpoint>(currentCps.size)
                for (i in 0 until closestIdx) updated.add(currentCps[i])

                for (j in remaining.indices) {
                    val old = remaining[j]
                    val fw = fresh.getOrNull(j)
                    if (fw == null) {
                        updated.add(old)
                        continue
                    }
                    val (wIcon, wText) = describeWmoPl(fw.wmoCode)
                    val (sev, shortTag, alertTitle) = classifyHazard(
                        min(fw.tempC, fw.surfaceTempC),
                        fw.precipMm,
                        fw.gustsKmh,
                        fw.wmoCode
                    )
                    updated.add(
                        old.copy(
                            etaText = hhmm.format(Date(queryPts[j].third)),
                            tempC = fw.tempC.roundToInt(),
                            weatherIcon = wIcon,
                            weatherText = wText,
                            precipMm = fw.precipMm,
                            severity = sev,
                            icon = if (sev >= 1) wIcon else wIcon,
                            alertCode = if (sev >= 1) shortTag.lowercase(Locale.ROOT) else "",
                            alertTitle = alertTitle,
                            alertShort = shortTag,
                            alertDetail = if (sev >= 1) "$wText, ${fw.tempC.roundToInt()}°C." else ""
                        )
                    )
                }

                mainHandler.post {
                    checkpoints = updated
                    val ahead = updated.drop(closestIdx).firstOrNull { it.distanceM >= startDistM + 15_000 }
                        ?: updated.lastOrNull()
                    if (ahead != null) {
                        val prevT = baselineTempC
                        val prevSev = baselineSeverity ?: 0
                        val prevP = baselinePrecipMm ?: 0.0
                        val significantChange =
                            (ahead.severity > prevSev && ahead.severity >= 1) ||
                                (prevT != null && (prevT - ahead.tempC >= 3 || (prevT > 2 && ahead.tempC <= 1))) ||
                                (prevP < 0.2 && ahead.precipMm >= 0.8)

                        baselineTempC = ahead.tempC
                        baselineSeverity = ahead.severity
                        baselinePrecipMm = ahead.precipMm

                        if (significantChange && voiceEnabled) {
                            val aheadKm = max(5, (ahead.distanceM - startDistM) / 1000)
                            val desc = if (ahead.alertTitle.isNotBlank()) ahead.alertTitle else ahead.weatherText
                            speakPolish(
                                "Aktualizacja pogody na trasie. Za około $aheadKm kilometrów: $desc, temperatura ${ahead.tempC} stopni."
                            )
                        }
                    }
                    lastCarLocation?.let { onLocationChanged(it) }
                }
            } finally {
                bgBusy = false
            }
        }
    }

    private fun triggerBackgroundReroute(carLat: Double, carLon: Double, speakResult: Boolean) {
        val destLat = destinationLat
        val destLon = destinationLon
        if (destLat == 0.0 && destLon == 0.0) return
        bgBusy = true

        bgExecutor.execute {
            try {
                // 1. Fetch new route from current GPS to destination via OSRM (overview=full for accurate road curves!)
                val osrmUrl = String.format(
                    Locale.US,
                    "https://router.project-osrm.org/route/v1/driving/%.5f,%.5f;%.5f,%.5f?overview=full&geometries=geojson&steps=false",
                    carLon,
                    carLat,
                    destLon,
                    destLat
                )
                val osrmRaw = httpGetString(osrmUrl, 9000) ?: return@execute
                val osrmJson = JSONObject(osrmRaw)
                val routes = osrmJson.optJSONArray("routes") ?: return@execute
                if (routes.length() == 0) return@execute
                val r = routes.getJSONObject(0)
                val totalDistM = r.optDouble("distance", 0.0).roundToInt()
                val totalDurS = r.optDouble("duration", 0.0).roundToInt()
                val coordsArr = r.getJSONObject("geometry").getJSONArray("coordinates")
                if (coordsArr.length() < 2) return@execute

                // Build dense routePath (~240 nodes) along the new OSRM polyline so km, curves & fuel stay exact!
                val newPath = ArrayList<RoutePathNode>()
                val distBuf = FloatArray(1)
                var cumPolyM = 0.0
                var prevLat = 0.0
                var prevLon = 0.0
                val pathStep = max(1, coordsArr.length() / 240)
                for (i in 0 until coordsArr.length()) {
                    val pt = coordsArr.getJSONArray(i)
                    val lon = pt.getDouble(0)
                    val lat = pt.getDouble(1)
                    if (i > 0) {
                        Location.distanceBetween(prevLat, prevLon, lat, lon, distBuf)
                        cumPolyM += distBuf[0]
                    }
                    prevLat = lat
                    prevLon = lon
                    if (i == 0 || i == coordsArr.length() - 1 || i % pathStep == 0) {
                        newPath.add(RoutePathNode(lat, lon, cumPolyM.roundToInt()))
                    }
                }
                val scalePoly = if (cumPolyM > 0.0 && totalDistM > 0) totalDistM / cumPolyM else 1.0
                val scaledPath = newPath.map { it.copy(distM = (it.distM * scalePoly).roundToInt()) }

                // Sample 8 evenly spaced checkpoints along the new route
                val sampleCount = min(8, max(3, totalDistM / 25_000 + 2))
                val nowMs = System.currentTimeMillis()
                val rawPts = ArrayList<Triple<Double, Double, Long>>()
                val sampleDists = ArrayList<Int>()
                for (i in 0 until sampleCount) {
                    val frac = if (sampleCount > 1) i.toDouble() / (sampleCount - 1) else 0.0
                    val cIdx = min(coordsArr.length() - 1, (frac * (coordsArr.length() - 1)).roundToInt())
                    val pt = coordsArr.getJSONArray(cIdx)
                    val lon = pt.getDouble(0)
                    val lat = pt.getDouble(1)
                    val dM = (frac * totalDistM).roundToInt()
                    val etaMs = nowMs + (frac * totalDurS * 1000.0).toLong()
                    rawPts.add(Triple(lat, lon, etaMs))
                    sampleDists.add(dM)
                }

                // 2. Fetch fresh Open-Meteo weather along the NEW route
                val freshWeather = fetchOpenMeteoForPoints(rawPts) ?: return@execute
                val hhmm = SimpleDateFormat("HH:mm", Locale.getDefault())
                val newCheckpoints = ArrayList<RouteCheckpoint>()

                for (i in rawPts.indices) {
                    val fw = freshWeather.getOrNull(i) ?: continue
                    val (wIcon, wText) = describeWmoPl(fw.wmoCode)
                    val (sev, shortTag, alertTitle) = classifyHazard(
                        min(fw.tempC, fw.surfaceTempC),
                        fw.precipMm,
                        fw.gustsKmh,
                        fw.wmoCode
                    )
                    val dM = sampleDists[i]
                    val place = when (i) {
                        0 -> "Nowa trasa"
                        rawPts.size - 1 -> destinationLabel.ifBlank { "Cel podróży" }
                        else -> "${max(1, dM / 1000)} km nowej trasy"
                    }
                    newCheckpoints.add(
                        RouteCheckpoint(
                            index = i,
                            lat = rawPts[i].first,
                            lon = rawPts[i].second,
                            distanceM = dM,
                            distanceKm = dM / 1000,
                            elevationM = fw.elevationM,
                            placeName = place,
                            etaText = hhmm.format(Date(rawPts[i].third)),
                            tempC = fw.tempC.roundToInt(),
                            weatherIcon = wIcon,
                            weatherText = wText,
                            precipMm = fw.precipMm,
                            severity = sev,
                            icon = wIcon,
                            alertCode = if (sev >= 1) shortTag.lowercase(Locale.ROOT) else "",
                            alertTitle = alertTitle,
                            alertShort = shortTag,
                            alertDetail = if (sev >= 1) "$wText, ${fw.tempC.roundToInt()}°C." else ""
                        )
                    )
                }

                if (newCheckpoints.isEmpty()) return@execute

                // 3. Refresh upcoming roadside fuel stations strictly <= 420 m from the actual OSRM road!
                val newFuel = fetchFuelAlongNewRouteBg(scaledPath)

                mainHandler.post {
                    val prevT = lastVoiceTempC ?: baselineTempC
                    val prevIcon = lastVoiceIcon
                    val prevSev = lastVoiceSeverity ?: baselineSeverity ?: 0
                    val prevP = lastVoicePrecipMm ?: baselinePrecipMm ?: 0.0

                    routePath = scaledPath
                    totalRouteDistM = totalDistM
                    checkpoints = newCheckpoints
                    fuelStations = newFuel
                    announcedKeys.clear()
                    resetOffRouteTracker()
                    val nowDoneMs = System.currentTimeMillis()
                    lastWeatherRefreshMs = nowDoneMs
                    val ahead = newCheckpoints.firstOrNull { it.distanceM >= 15_000 } ?: newCheckpoints.last()
                    baselineTempC = ahead.tempC
                    baselineSeverity = ahead.severity
                    baselinePrecipMm = ahead.precipMm

                    // Speak on intercity reroute ONLY if ahead weather genuinely changed (never repeat identical weather!)
                    // In dense cities (speakResult == false): route is updated silently with ZERO voice weather announcement.
                    val weatherChanged =
                        (ahead.severity != prevSev) ||
                            (prevT != null && abs(ahead.tempC - prevT) >= 2) ||
                            (prevT != null && ((prevT > 1 && ahead.tempC <= 1) || (prevT <= 1 && ahead.tempC >= 3))) ||
                            (prevIcon != null && ahead.weatherIcon != prevIcon) ||
                            ((prevP < 0.3 && ahead.precipMm >= 0.6) || (prevP >= 0.6 && ahead.precipMm < 0.15))

                    if (speakResult && voiceEnabled && weatherChanged) {
                        lastVoiceTempC = ahead.tempC
                        lastVoiceIcon = ahead.weatherIcon
                        lastVoiceSeverity = ahead.severity
                        lastVoicePrecipMm = ahead.precipMm
                        lastVoiceRouteDistM = 0
                        lastVoiceAtMs = nowDoneMs

                        val firstHaz = newCheckpoints.firstOrNull { it.severity >= 1 }
                        val distKmTotal = max(1, totalDistM / 1000)
                        if (firstHaz != null) {
                            speakPolish(
                                "Zmieniono trasę, nowy dystans $distKmTotal kilometrów. Przed Tobą za około ${max(1, firstHaz.distanceKm)} kilometrów: ${firstHaz.alertTitle}, ${firstHaz.tempC} stopni."
                            )
                        } else {
                            speakPolish(
                                "Zmieniono trasę, nowy dystans $distKmTotal kilometrów. Przed Tobą ${ahead.tempC} stopni, ${ahead.weatherText}. Brak ostrzeżeń."
                            )
                        }
                    }

                    lastCarLocation?.let { onLocationChanged(it) } ?: refreshInitialPillState()
                }
            } finally {
                bgBusy = false
            }
        }
    }

    private fun fetchFuelAlongNewRouteBg(pathNodes: List<RoutePathNode>): List<FuelStation> {
        if (pathNodes.size < 2) return emptyList()
        val endIdx = pathNodes.indexOfFirst { it.distM >= 55_000 }.let { if (it < 0) pathNodes.size - 1 else it }
        val slice = pathNodes.subList(0, max(2, endIdx + 1))
        val minLat = slice.minOf { it.lat } - 0.008
        val maxLat = slice.maxOf { it.lat } + 0.008
        val minLon = slice.minOf { it.lon } - 0.012
        val maxLon = slice.maxOf { it.lon } + 0.012
        val vb = String.format(Locale.US, "%.4f,%.4f,%.4f,%.4f", minLon, maxLat, maxLon, minLat)
        val url = "https://nominatim.openstreetmap.org/search?format=jsonv2&q=fuel&viewbox=$vb&bounded=1&limit=35&extratags=1"
        val raw = httpGetString(url, 7500) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            val distBuf = FloatArray(1)
            val out = ArrayList<FuelStation>()
            for (i in 0 until arr.length()) {
                val it = arr.getJSONObject(i)
                val lat = it.optString("lat").toDoubleOrNull() ?: continue
                val lon = it.optString("lon").toDoubleOrNull() ?: continue

                // Match strictly against the actual OSRM road polyline (<= 420 m) and compute true P / L side!
                var bestOffM = Float.MAX_VALUE
                var bestIdx = 0
                for (j in slice.indices) {
                    val n = slice[j]
                    if (abs(n.lat - lat) > 0.015 || abs(n.lon - lon) > 0.022) continue
                    Location.distanceBetween(lat, lon, n.lat, n.lon, distBuf)
                    if (distBuf[0] < bestOffM) {
                        bestOffM = distBuf[0]
                        bestIdx = j
                    }
                }
                if (bestOffM > 420f) continue

                val prev = slice[max(0, bestIdx - 1)]
                val cur = slice[bestIdx]
                val nxt = slice[min(slice.size - 1, bestIdx + 1)]
                val cosLat = cos(Math.toRadians(cur.lat))
                val cross = (nxt.lon - prev.lon) * cosLat * (lat - cur.lat) - (nxt.lat - prev.lat) * (lon - cur.lon) * cosLat
                val sideCode = if (bestOffM < 12f) "" else if (cross < 0) "P" else "L"

                val et = it.optJSONObject("extratags")
                val brand = et?.optString("brand")?.takeIf { s -> s.isNotBlank() }
                    ?: it.optString("name").takeIf { s -> s.isNotBlank() }
                    ?: "Stacja"
                val displayName = it.optString("display_name", "")
                val isMotorway = Regex("\\b(A[12468]|A18|S[1-9]\\d?|MOP|Autostrada|Droga ekspresowa)\\b", RegexOption.IGNORE_CASE)
                    .containsMatchIn("$displayName $brand")
                val is24h = et?.optString("opening_hours")?.contains("24/7", ignoreCase = true) == true

                out.add(
                    FuelStation(
                        lat = lat,
                        lon = lon,
                        routeDistM = cur.distM,
                        distanceKm = max(1, cur.distM / 1000),
                        brand = brand.take(18),
                        is24h = is24h,
                        isMotorway = isMotorway,
                        sideCode = sideCode
                    )
                )
            }
            out.sortedBy { it.routeDistM }
        } catch (_: Exception) {
            emptyList()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
}
