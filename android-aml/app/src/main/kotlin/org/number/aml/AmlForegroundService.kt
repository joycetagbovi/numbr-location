package org.number.aml

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.telephony.SubscriptionManager
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import org.number.aml.core.AmlCountryConfig
import org.number.aml.core.AmlSessionState
import org.number.aml.core.CountryProfileRegistry
import org.number.aml.core.EmergencyNumbers
import org.number.aml.core.ResolvedCountryProfile
import org.number.aml.core.TransmissionPolicy
import org.number.aml.core.TransmissionScheduler
import java.util.concurrent.Executors

/**
 * Privileged system service that detects native cellular emergency calls and
 * runs the ETSI TS 103 625 AML window. Location is never persisted.
 */
class AmlForegroundService : Service() {
    private lateinit var config: AmlCountryConfig
    private lateinit var locationGuard: LocationStateGuard
    private lateinit var locationAcquirer: LocationAcquirer
    private lateinit var dualSim: DualSimResolver
    private lateinit var transmitter: AmlTransmitter

    private val telephonyCallbacks = mutableListOf<Pair<TelephonyManager, TelephonyCallback>>()
    private val worker = Executors.newSingleThreadExecutor()

    @Volatile
    private var scheduler: TransmissionScheduler? = null

    @Volatile
    private var activeProfile: ResolvedCountryProfile? = null

    @Volatile
    private var activeNumber: String? = null

    @Volatile
    private var activeSim: ResolvedSim? = null

    @Volatile
    private var callStartUtcMillis: Long = 0L

    @Volatile
    private var pendingEmergencyNumber: String? = null

    @Volatile
    private var sessionEndsWithCall: Boolean = false

    override fun onCreate() {
        super.onCreate()
        config = CountryConfigAssets.load(this)
        locationGuard = LocationStateGuard(this)
        locationAcquirer = LocationAcquirer(this)
        dualSim = DualSimResolver(this)
        transmitter = AmlTransmitter(this)
        createChannel()
        startForeground(
            NOTIFICATION_ID,
            notification(),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
        )
        registerTelephonyCallbacks()
        PrivacySafeLog.info("AML service started")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_MAYBE_EMERGENCY) {
            val number = intent.getStringExtra(EXTRA_NUMBER)
            if (!number.isNullOrBlank()) {
                pendingEmergencyNumber = number
                maybeStartSession(number, SubscriptionManager.INVALID_SUBSCRIPTION_ID)
            }
        } else if (intent?.action == ACTION_SEND_TEST_AML) {
            startTestSession()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        endSession()
        unregisterTelephonyCallbacks()
        worker.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun registerTelephonyCallbacks() {
        val telephony = getSystemService(TelephonyManager::class.java)
        val subscriptions = getSystemService(SubscriptionManager::class.java)
        val ids = subscriptions.activeSubscriptionInfoList?.map { it.subscriptionId }.orEmpty()
            .ifEmpty { listOf(SubscriptionManager.DEFAULT_SUBSCRIPTION_ID) }
        for (subId in ids) {
            val tm = if (subId != SubscriptionManager.DEFAULT_SUBSCRIPTION_ID) {
                telephony.createForSubscriptionId(subId)
            } else {
                telephony
            }
            val callback = EmergencyTelephonyCallback(subId)
            tm.registerTelephonyCallback(mainExecutor, callback)
            telephonyCallbacks += tm to callback
        }
    }

    private fun unregisterTelephonyCallbacks() {
        telephonyCallbacks.forEach { (tm, callback) ->
            tm.unregisterTelephonyCallback(callback)
        }
        telephonyCallbacks.clear()
    }

    private inner class EmergencyTelephonyCallback(
        private val subscriptionId: Int,
    ) : TelephonyCallback(),
        TelephonyCallback.CallStateListener {

        override fun onCallStateChanged(state: Int) {
            when (state) {
                TelephonyManager.CALL_STATE_OFFHOOK -> {
                    val pending = pendingEmergencyNumber
                    if (!pending.isNullOrBlank()) {
                        maybeStartSession(pending, subscriptionId)
                    }
                }
                TelephonyManager.CALL_STATE_IDLE -> if (sessionEndsWithCall) endSession()
            }
        }
    }

    /**
     * Debug-only lab path. Selects profile `test` and sends the ETSI SMS to
     * +27834337276 (0834337276). It never dials 112 and is disabled in release.
     */
    @Synchronized
    private fun startTestSession() {
        if (!BuildConfig.AML_ALLOW_TEST_PROFILE) {
            PrivacySafeLog.warn("Test AML profile is disabled in this build")
            return
        }
        if (scheduler != null) return
        val profile = CountryProfileRegistry.selectById(config, CountryProfileRegistry.TEST_PROFILE_ID) ?: return
        val destination = profile.profile.endpoints.smsDestination
        if (destination != CountryProfileRegistry.TEST_SMS_E164 &&
            destination != CountryProfileRegistry.TEST_SMS_LOCAL
        ) {
            PrivacySafeLog.warn("Test AML profile SMS destination is not the configured test endpoint")
            return
        }
        beginSession(profile, dualSim.resolve(null), "112", endsWithCall = false)
        PrivacySafeLog.info("AML test session started for ${CountryProfileRegistry.TEST_SMS_E164}")
    }

    @Synchronized
    private fun maybeStartSession(rawNumber: String, subscriptionId: Int) {
        if (scheduler != null) return
        val sim = dualSim.resolve(subscriptionId.takeIf { it != SubscriptionManager.INVALID_SUBSCRIPTION_ID })
        val profile = CountryProfileRegistry.select(
            config = config,
            visitedMcc = sim.visitedMcc,
            homeMcc = sim.homeMcc,
            emergencyNumber = rawNumber,
        ) ?: return
        if (!EmergencyNumbers.matches(rawNumber, profile.profile.emergencyNumbers) &&
            profile.profile.id != "eu-112"
        ) {
            return
        }

        beginSession(profile, sim, EmergencyNumbers.normalize(rawNumber), endsWithCall = true)
        PrivacySafeLog.info("AML session started for profile ${profile.profile.id}")
    }

    private fun beginSession(
        profile: ResolvedCountryProfile,
        sim: ResolvedSim,
        emergencyNumber: String,
        endsWithCall: Boolean,
    ) {
        sessionEndsWithCall = endsWithCall
        activeProfile = profile
        activeNumber = emergencyNumber
        activeSim = sim
        callStartUtcMillis = System.currentTimeMillis()
        locationGuard.enableForEmergency()
        locationAcquirer.start()

        val next = TransmissionScheduler(
            TransmissionPolicy(profile.sendOffsetsSeconds, profile.maxWindowSeconds),
        )
        scheduler = next
        next.start(
            onSend = { _, _ -> worker.execute { transmitOnce() } },
            onFinished = { state ->
                if (state == AmlSessionState.COMPLETED) {
                    endSession()
                }
            },
        )
    }

    private fun transmitOnce() {
        val profile = activeProfile ?: return
        val sim = activeSim ?: return
        val number = activeNumber ?: return
        val location = locationAcquirer.currentOrUnavailable(System.currentTimeMillis())
            .copy(confidence = profile.locationConfidence)
        transmitter.send(
            profile = profile,
            location = location,
            identity = sim.identity,
            emergencyNumber = number,
            callStartUtcMillis = callStartUtcMillis,
            subscriptionId = sim.subscriptionId,
        )
    }

    @Synchronized
    private fun endSession() {
        val current = scheduler ?: run {
            cleanupLocation()
            return
        }
        scheduler = null
        current.cancel()
        cleanupLocation()
        activeProfile = null
        activeNumber = null
        activeSim = null
        callStartUtcMillis = 0L
        pendingEmergencyNumber = null
        sessionEndsWithCall = false
        PrivacySafeLog.info("AML session ended and in-memory location cleared")
    }

    private fun cleanupLocation() {
        locationAcquirer.stop()
        locationGuard.restore()
    }

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.aml_channel), NotificationManager.IMPORTANCE_LOW),
        )
    }

    private fun notification(): Notification =
        Notification.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.aml_notification))
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setOngoing(true)
            .build()

    companion object {
        const val ACTION_MAYBE_EMERGENCY = "org.number.aml.MAYBE_EMERGENCY"
        const val ACTION_SEND_TEST_AML = "org.number.aml.action.SEND_TEST_AML"
        const val EXTRA_NUMBER = "number"
        private const val CHANNEL_ID = "aml"
        private const val NOTIFICATION_ID = 112
    }
}
