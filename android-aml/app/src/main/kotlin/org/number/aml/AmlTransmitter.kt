package org.number.aml

import android.annotation.SuppressLint
import android.content.Context
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import org.number.aml.core.AmlHttpsClient
import org.number.aml.core.AmlIdentity
import org.number.aml.core.AmlLocationFix
import org.number.aml.core.FallbackRouting
import org.number.aml.core.HttpsAmlPayload
import org.number.aml.core.HttpsClientConfig
import org.number.aml.core.ResolvedCountryProfile
import org.number.aml.core.SmsPayloadEncoder
import java.net.HttpURLConnection
import java.net.URI
import java.time.Duration

/**
 * Sends one AML update over the transports enabled by the country profile.
 * Payloads exist only for the duration of the send call.
 *
 * South Africa (`nationalEndpointResponsive = false`) skips the unresponsive
 * national 112 AML endpoint and sends fallback SMS immediately. Other national
 * profiles try the primary HTTPS endpoint first and fall back to SMS when that
 * attempt fails. Email is relayed only when AML_EMAIL_RELAY_URL is configured,
 * so an offline handset can still send SMS.
 */
class AmlTransmitter(private val context: Context) {
    @SuppressLint("MissingPermission")
    fun send(
        profile: ResolvedCountryProfile,
        location: AmlLocationFix,
        identity: AmlIdentity,
        emergencyNumber: String,
        callStartUtcMillis: Long,
        subscriptionId: Int,
    ) {
        val sms = if ("sms" in profile.transports || "sms" in profile.profile.endpoints.fallbackTransports) {
            SmsPayloadEncoder.encode(
                location = location,
                identity = identity,
                version = profile.amlVersion,
                partialImsi = profile.smsPartialImsi,
                includeAltitude = profile.includeAltitude,
                timeOfCommunicationUtcMillis = if (profile.includeTimeOfCommunication) callStartUtcMillis else null,
                headerName = profile.smsHeader,
            )
        } else {
            null
        }

        if (FallbackRouting.immediateFallback(profile)) {
            if (sms != null && "sms" in profile.profile.endpoints.fallbackTransports) {
                sendSms(FallbackRouting.fallbackSmsDestination(profile), sms, subscriptionId)
            }
            relayFallbackEmail(profile, location, sms)
            return
        }

        if (sms != null && FallbackRouting.attemptPrimarySms(profile)) {
            sendSms(profile.profile.endpoints.smsDestination, sms, subscriptionId)
        }

        var primaryHttpsOk = true
        if (FallbackRouting.attemptPrimaryHttps(profile)) {
            primaryHttpsOk = postHttps(profile, location, identity, emergencyNumber, callStartUtcMillis)
        }

        if (sms != null && FallbackRouting.fallbackAfterPrimaryFailure(profile, primaryHttpsOk)) {
            if ("sms" in profile.profile.endpoints.fallbackTransports) {
                sendSms(FallbackRouting.fallbackSmsDestination(profile), sms, subscriptionId)
            }
            relayFallbackEmail(profile, location, sms)
        }
    }

    @SuppressLint("MissingPermission")
    private fun sendSms(destination: String?, sms: String, subscriptionId: Int) {
        if (destination.isNullOrBlank()) {
            PrivacySafeLog.warn("AML SMS destination is not configured")
            return
        }
        try {
            val smsManager = if (subscriptionId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
                SmsManager.getSmsManagerForSubscriptionId(subscriptionId)
            } else {
                context.getSystemService(SmsManager::class.java)
            }
            smsManager.sendTextMessage(destination, null, sms, null, null)
            PrivacySafeLog.info("AML SMS submitted")
        } catch (_: Exception) {
            PrivacySafeLog.warn("AML SMS submission failed")
        }
    }

    private fun postHttps(
        profile: ResolvedCountryProfile,
        location: AmlLocationFix,
        identity: AmlIdentity,
        emergencyNumber: String,
        callStartUtcMillis: Long,
    ): Boolean {
        val url = profile.profile.endpoints.httpsUrl ?: return false
        val payload = HttpsAmlPayload.from(
            location = location,
            identity = identity,
            emergencyNumber = emergencyNumber,
            callStartUtcMillis = callStartUtcMillis,
            version = profile.amlVersion,
            includeAltitude = profile.includeAltitude,
        )
        return try {
            val uri = URI.create(url)
            val loopback = uri.host == "127.0.0.1" || uri.host == "localhost"
            val client = AmlHttpsClient(
                HttpsClientConfig(
                    endpoint = uri,
                    timeout = Duration.ofMillis(profile.httpsTimeoutMs.toLong()),
                    maxRetries = profile.httpsMaxRetries,
                    bodyFormat = profile.httpsBodyFormat,
                    allowCleartextLoopback = loopback && profile.profile.endpoints.kind == "test",
                ),
            )
            val result = client.post(payload)
            PrivacySafeLog.info("AML HTTPS finished success=${result.success} status=${result.statusCode}")
            result.success
        } catch (_: Exception) {
            PrivacySafeLog.warn("AML HTTPS submission failed")
            false
        }
    }

    /**
     * Optional backend relay. Coordinates are posted only for the duration of
     * this call and are not written to logs. SMS remains available when the
     * relay URL is unset.
     */
    private fun relayFallbackEmail(profile: ResolvedCountryProfile, location: AmlLocationFix, sms: String?) {
        if ("email" !in profile.profile.endpoints.fallbackTransports) return
        val relay = System.getenv("AML_EMAIL_RELAY_URL")?.trim().orEmpty()
        val recipient = FallbackRouting.fallbackEmailDestination(profile) ?: return
        if (relay.isEmpty() || location.latitude == null || location.longitude == null) return
        try {
            val connection = URI.create(relay).toURL().openConnection() as HttpURLConnection
            connection.requestMethod = "POST"
            connection.connectTimeout = profile.httpsTimeoutMs
            connection.readTimeout = profile.httpsTimeoutMs
            connection.doOutput = true
            connection.setRequestProperty("content-type", "application/json")
            val body = """{"to":${jsonString(recipient)},"latitude":${location.latitude},"longitude":${location.longitude},"accuracyMeters":${location.accuracyMeters ?: 0},"timeUtcMillis":${location.timeUtcMillis},"sms":${jsonString(sms ?: "")},"profileId":${jsonString(profile.profile.id)}}"""
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            connection.disconnect()
            PrivacySafeLog.info("AML email relay finished status=$status")
        } catch (_: Exception) {
            PrivacySafeLog.warn("AML email relay failed")
        }
    }

    private fun jsonString(value: String): String =
        "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
}
