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
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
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

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        private var isAppInForeground: Boolean = false

        @Volatile
        private var activeInstance: DriveOverlayService? = null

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

    private data class RouteCheckpoint(
        val index: Int,
        val lat: Double,
        val lon: Double,
        val distanceM: Int,
        val distanceKm: Int,
        val placeName: String,
        val etaText: String,
        val tempC: Int,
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
        val sideShort: String
    )

    private val mainHandler = Handler(Looper.getMainLooper())
    private var delayedBriefingRunnable: Runnable? = null

    private var windowManager: WindowManager? = null
    private var overlayView: LinearLayout? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private var pillBackground: GradientDrawable? = null
    private var pillTitleView: TextView? = null
    private var pillSubView: TextView? = null
    private var pillFuelView: TextView? = null

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeech: String? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null

    private var locationManager: LocationManager? = null
    private var locationListening = false

    private var checkpoints: List<RouteCheckpoint> = emptyList()
    private var fuelStations: List<FuelStation> = emptyList()
    private var lastCarLocation: Location? = null
    private var summaryHeadline: String = "Dobra pogoda na trasie"
    private var voiceEnabled: Boolean = true
    private var currentSpeakSummary: String = "GoodRoad monitoruje pogodę na Twojej trasie."
    private val announcedKeys = HashSet<String>()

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
        when (intent?.action) {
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
                return START_STICKY
            }

            else -> {
                val startedFg = startForegroundCompat("GoodRoad aktywny • monitoruję pogodę na trasie")
                if (!startedFg) {
                    stopSelf()
                    return START_NOT_STICKY
                }

                val json = intent?.getStringExtra(EXTRA_ROUTE_JSON)
                if (!json.isNullOrBlank()) {
                    parseRouteJson(json)
                }

                val showOverlay = intent?.getBooleanExtra(EXTRA_SHOW_OVERLAY, true) ?: true
                if (showOverlay && Settings.canDrawOverlays(this)) {
                    ensureOverlayCreated()
                }
                refreshInitialPillState()
                startLocationUpdates()

                val briefingText = intent?.getStringExtra(EXTRA_BRIEFING_TEXT)
                val delayMs = intent?.getLongExtra(EXTRA_BRIEFING_DELAY_MS, 30_000L) ?: 30_000L
                if (!briefingText.isNullOrBlank()) {
                    scheduleBriefing(briefingText, delayMs)
                }
                return START_STICKY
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
                if (!hasLocationPerm) {
                    return false
                }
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
        } catch (_: SecurityException) {
            false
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
            description = "Pływający alert pogodowy i komunikaty głosowe GoodRoad podczas nawigacji"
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
            // ignore notification errors if user disabled notifications
        }
    }

    private fun parseRouteJson(jsonStr: String) {
        try {
            val root = JSONObject(jsonStr)
            summaryHeadline = root.optString("summaryHeadline", "Dobra pogoda na trasie")
            voiceEnabled = root.optBoolean("voiceEnabled", true)
            val arr = root.optJSONArray("checkpoints")
            val parsed = ArrayList<RouteCheckpoint>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    parsed.add(
                        RouteCheckpoint(
                            index = item.optInt("index", i),
                            lat = item.optDouble("lat", 0.0),
                            lon = item.optDouble("lon", 0.0),
                            distanceM = item.optInt("distanceM", item.optInt("distanceKm", 0) * 1000),
                            distanceKm = item.optInt("distanceKm", 0),
                            placeName = item.optString("placeName", "Punkt trasy"),
                            etaText = item.optString("etaText", ""),
                            tempC = item.optInt("temp", 0),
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

            val fuelArr = root.optJSONArray("fuelStations")
            val parsedFuel = ArrayList<FuelStation>()
            if (fuelArr != null) {
                for (i in 0 until fuelArr.length()) {
                    val st = fuelArr.optJSONObject(i) ?: continue
                    parsedFuel.add(
                        FuelStation(
                            lat = st.optDouble("lat", 0.0),
                            lon = st.optDouble("lon", 0.0),
                            routeDistM = st.optInt("routeDistM", st.optInt("distanceKm", 0) * 1000),
                            distanceKm = st.optInt("distanceKm", 0),
                            brand = st.optString("brand", "Stacja paliw"),
                            is24h = st.optBoolean("is24h", false),
                            sideShort = st.optString("sideShort", "")
                        )
                    )
                }
            }
            fuelStations = parsedFuel
            announcedKeys.clear()
        } catch (_: Exception) {
            // ignore malformed JSON
        }
    }

    private fun formatFuelLine(station: FuelStation?, distMeters: Float? = null): String? {
        if (station == null) return null
        val distPart = when {
            distMeters != null && distMeters < 850f -> "< 1 km"
            distMeters != null -> "${max(1, (distMeters / 1000f).roundToInt())} km"
            else -> "${max(1, station.distanceKm)} km"
        }
        return buildString {
            append("⛽ ")
            append(station.brand)
            if (station.is24h) append(" 24/7")
            append(" • ")
            append(distPart)
            if (station.sideShort.isNotBlank()) {
                append(" • ")
                append(station.sideShort)
            }
        }
    }

    private fun refreshInitialPillState() {
        val loc = lastCarLocation
        if (loc != null && checkpoints.isNotEmpty()) {
            onLocationChanged(loc)
            return
        }
        val fuelText = formatFuelLine(fuelStations.firstOrNull(), null)
        val firstHazard = checkpoints.firstOrNull { it.severity >= 1 }
        if (firstHazard != null) {
            val distTxt = if (firstHazard.distanceKm <= 2) "Start" else "${firstHazard.distanceKm} km"
            val tag = firstHazard.alertShort.ifBlank { firstHazard.alertTitle }
            val title = "${firstHazard.icon} $distTxt • $tag ${firstHazard.tempC}°C"
            val sub = buildString {
                append(firstHazard.placeName)
                if (firstHazard.etaText.isNotBlank()) append(" • ${firstHazard.etaText}")
            }
            currentSpeakSummary =
                "Najbliższe zagrożenie za około ${firstHazard.distanceKm} kilometrów, w okolicach ${firstHazard.placeName}: ${firstHazard.alertTitle}. ${firstHazard.alertDetail}"
            updateOverlayUi(title, sub, fuelText, firstHazard.severity)
            updateNotification("$title ($sub)")
        } else {
            val lastKm = checkpoints.lastOrNull()?.distanceKm ?: 0
            val title = if (lastKm > 0) "✅ Czysto • $lastKm km" else "✅ GoodRoad aktywny"
            val sub = summaryHeadline.ifBlank { "Brak zagrożeń pogodowych" }
            currentSpeakSummary = "Na całej trasie dobra pogoda bez ostrzeżeń. Szerokiej drogi!"
            updateOverlayUi(title, sub, fuelText, 0)
            updateNotification("$title — $sub")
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

    private fun ensureOverlayCreated() {
        if (overlayView != null) return
        val wm = windowManager ?: return

        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(24).toFloat()
            setColor(Color.parseColor("#EE0F172A"))
            setStroke(dp(2), severityBorderColor(0))
        }
        pillBackground = bg

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = bg
            setPadding(dp(14), dp(8), dp(8), dp(8))
            elevation = dp(8).toFloat()
        }

        val textCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginEnd = dp(10)
            }
        }

        val titleTv = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            maxWidth = dp(240)
            ellipsize = TextUtils.TruncateAt.END
            text = "✅ GoodRoad"
        }

        val subTv = TextView(this).apply {
            setTextColor(Color.parseColor("#CBD5E1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            maxLines = 1
            maxWidth = dp(240)
            ellipsize = TextUtils.TruncateAt.END
            text = "Monitoruję pogodę • dotknij: głos"
        }

        val fuelTv = TextView(this).apply {
            setTextColor(Color.parseColor("#38BDF8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTypeface(null, Typeface.BOLD)
            maxLines = 1
            maxWidth = dp(240)
            ellipsize = TextUtils.TruncateAt.END
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(2)
            }
        }

        textCol.addView(titleTv)
        textCol.addView(subTv)
        textCol.addView(fuelTv)

        val closeBg = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor("#33FFFFFF"))
        }

        val closeBtn = TextView(this).apply {
            text = "✕"
            setTextColor(Color.parseColor("#E2E8F0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(null, Typeface.BOLD)
            gravity = Gravity.CENTER
            background = closeBg
            layoutParams = LinearLayout.LayoutParams(dp(26), dp(26))
            setOnClickListener {
                stopSelf()
            }
        }

        container.addView(textCol)
        container.addView(closeBtn)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(12)
            y = dp(128)
        }

        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        var initialX = 0
        var initialY = 0
        var initialTouchX = 0f
        var initialTouchY = 0f
        var isDragging = false
        var downTimeMs = 0L

        textCol.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initialX = params.x
                    initialY = params.y
                    initialTouchX = event.rawX
                    initialTouchY = event.rawY
                    isDragging = false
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
                        val metrics = resources.displayMetrics
                        params.x = (initialX + dx).coerceIn(0, max(0, metrics.widthPixels - dp(80)))
                        params.y = (initialY + dy).coerceIn(dp(24), max(dp(24), metrics.heightPixels - dp(80)))
                        try {
                            wm.updateViewLayout(container, params)
                        } catch (_: Exception) {
                            // view might be detached
                        }
                    }
                    true
                }

                MotionEvent.ACTION_UP -> {
                    if (!isDragging) {
                        val pressDuration = System.currentTimeMillis() - downTimeMs
                        if (pressDuration >= 500L) {
                            // Long tap brings GoodRoad back to foreground
                            openGoodRoadActivity()
                        } else {
                            // Quick tap speaks the nearest hazard / weather status aloud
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
            pillSubView = subTv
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
        mainHandler.post {
            pillTitleView?.text = title
            pillSubView?.text = subtitle
            if (!fuelLine.isNullOrBlank()) {
                pillFuelView?.text = fuelLine
                pillFuelView?.visibility = View.VISIBLE
            } else {
                pillFuelView?.visibility = View.GONE
            }
            pillBackground?.setStroke(dp(2), severityBorderColor(severity))
            overlayView?.visibility = if (isAppInForeground) View.GONE else View.VISIBLE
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
            val pl = Locale("pl", "PL")
            tts?.language = pl
            tts?.setSpeechRate(1.04f)
            tts?.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    abandonAudioFocus()
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    abandonAudioFocus()
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    abandonAudioFocus()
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
        val am = audioManager ?: return
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attrs)
            .setAcceptsDelayedFocusGain(false)
            .setWillPauseWhenDucked(false)
            .build()
        audioFocusRequest = req
        try {
            am.requestAudioFocus(req)
        } catch (_: Exception) {
            // ignore
        }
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
        requestAudioFocus()
        val params = Bundle()
        val utteranceId = "goodroad_${UUID.randomUUID()}"
        tts?.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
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
        } catch (_: SecurityException) {
            locationListening = false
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

    private fun estimateCarRouteDistM(location: Location, closestIdx: Int): Int {
        val cp = checkpoints[closestIdx]
        if (checkpoints.size < 2) return cp.distanceM

        fun projectSegment(a: RouteCheckpoint, b: RouteCheckpoint): Pair<Double, Double> {
            val cosLat = kotlin.math.cos(Math.toRadians(a.lat))
            val ax = a.lon * cosLat
            val ay = a.lat
            val bx = b.lon * cosLat
            val by = b.lat
            val px = location.longitude * cosLat
            val py = location.latitude
            val dx = bx - ax
            val dy = by - ay
            val lenSq = dx * dx + dy * dy
            if (lenSq <= 1e-12) return Pair(0.0, Double.MAX_VALUE)
            val t = (((px - ax) * dx + (py - ay) * dy) / lenSq).coerceIn(0.0, 1.0)
            val projX = ax + t * dx
            val projY = ay + t * dy
            val errSq = (px - projX) * (px - projX) + (py - projY) * (py - projY)
            return Pair(t, errSq)
        }

        var bestDistM = cp.distanceM
        var bestErr = Double.MAX_VALUE

        if (closestIdx > 0) {
            val a = checkpoints[closestIdx - 1]
            val (t, err) = projectSegment(a, cp)
            if (err < bestErr) {
                bestErr = err
                bestDistM = (a.distanceM + t * (cp.distanceM - a.distanceM)).roundToInt()
            }
        }
        if (closestIdx + 1 < checkpoints.size) {
            val b = checkpoints[closestIdx + 1]
            val (t, err) = projectSegment(cp, b)
            if (err < bestErr) {
                bestDistM = (cp.distanceM + t * (b.distanceM - cp.distanceM)).roundToInt()
            }
        }
        return bestDistM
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

        // Nearest upcoming roadside fuel station ahead of the car
        val carRouteDistM = estimateCarRouteDistM(location, closestIdx)
        val nextFuel = fuelStations.firstOrNull { it.routeDistM >= carRouteDistM - 250 }
        val fuelLine = if (nextFuel != null) {
            Location.distanceBetween(location.latitude, location.longitude, nextFuel.lat, nextFuel.lon, distBuf)
            formatFuelLine(nextFuel, distBuf[0])
        } else {
            null
        }
        val fuelSpeakSuffix = if (nextFuel != null) {
            val kmFuel = max(1, (distBuf[0] / 1000f).roundToInt())
            " Najbliższa stacja paliw: ${nextFuel.brand}, za około $kmFuel kilometrów."
        } else {
            ""
        }

        // Look ahead from current position for the nearest upcoming hazard checkpoint
        var upcomingHazard: RouteCheckpoint? = null
        for (i in closestIdx until checkpoints.size) {
            if (checkpoints[i].severity >= 1) {
                upcomingHazard = checkpoints[i]
                break
            }
        }

        if (upcomingHazard == null) {
            val dest = checkpoints.last()
            Location.distanceBetween(location.latitude, location.longitude, dest.lat, dest.lon, distBuf)
            val remKm = max(1, (distBuf[0] / 1000f).roundToInt())
            val title = "✅ Czysto • $remKm km"
            val sub = "Dobra pogoda do celu"
            currentSpeakSummary =
                "Dobra pogoda do celu, pozostało około $remKm kilometrów. Brak ostrzeżeń.$fuelSpeakSuffix"
            updateOverlayUi(title, sub, fuelLine, 0)
            updateNotification(if (fuelLine != null) "$title | $fuelLine" else "$title — $sub")
            return
        }

        Location.distanceBetween(location.latitude, location.longitude, upcomingHazard.lat, upcomingHazard.lon, distBuf)
        val distKm = max(1, (distBuf[0] / 1000f).roundToInt())
        val tag = upcomingHazard.alertShort.ifBlank { upcomingHazard.alertTitle }
        val title = "${upcomingHazard.icon} $distKm km • $tag ${upcomingHazard.tempC}°C"
        val sub = buildString {
            append(upcomingHazard.placeName)
            if (upcomingHazard.etaText.isNotBlank()) append(" • ${upcomingHazard.etaText}")
        }
        currentSpeakSummary =
            "Za około $distKm kilometrów, w okolicach ${upcomingHazard.placeName}, ${upcomingHazard.alertTitle}. ${upcomingHazard.alertDetail}$fuelSpeakSuffix"

        updateOverlayUi(title, sub, fuelLine, upcomingHazard.severity)
        updateNotification(if (fuelLine != null) "$title | $fuelLine" else "$title ($sub)")

        val key = "${upcomingHazard.index}-${upcomingHazard.alertCode}"
        if (voiceEnabled && distKm <= ANNOUNCE_RADIUS_KM && !announcedKeys.contains(key)) {
            announcedKeys.add(key)
            speakPolish(
                "Uwaga kierowco. Za około $distKm kilometrów, w okolicach ${upcomingHazard.placeName}, ${upcomingHazard.alertTitle}. ${upcomingHazard.alertDetail}"
            )
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}
}
