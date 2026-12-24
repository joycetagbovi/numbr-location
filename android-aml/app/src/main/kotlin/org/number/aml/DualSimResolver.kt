package org.number.aml

import android.annotation.SuppressLint
import android.content.Context
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import org.number.aml.core.AmlIdentity

data class ResolvedSim(
    val subscriptionId: Int,
    val identity: AmlIdentity,
    val visitedMcc: String,
    val homeMcc: String?,
)

/**
 * Resolves the subscription that placed the emergency call and the visited
 * network MCC/MNC, including dual-SIM and roaming.
 */
class DualSimResolver(private val context: Context) {
    @SuppressLint("MissingPermission")
    fun resolve(subscriptionId: Int?): ResolvedSim {
        val telephony = context.getSystemService(TelephonyManager::class.java)
        val subscriptions = context.getSystemService(SubscriptionManager::class.java)
        val active = subscriptions.activeSubscriptionInfoList.orEmpty()
        val chosenId = when {
            subscriptionId != null && subscriptionId != SubscriptionManager.INVALID_SUBSCRIPTION_ID -> subscriptionId
            active.size == 1 -> active.first().subscriptionId
            else -> active.firstOrNull { info ->
                val tm = telephony.createForSubscriptionId(info.subscriptionId)
                tm.callState != TelephonyManager.CALL_STATE_IDLE
            }?.subscriptionId ?: SubscriptionManager.getDefaultVoiceSubscriptionId()
        }

        val tm = if (chosenId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) {
            telephony.createForSubscriptionId(chosenId)
        } else {
            telephony
        }

        val network = splitOperator(tm.networkOperator)
        val sim = splitOperator(tm.simOperator)
        val info = active.firstOrNull { it.subscriptionId == chosenId }
        val homeMcc = sim?.first ?: info?.mccString
        val homeMnc = sim?.second ?: info?.mncString
        val visitedMcc = network?.first ?: homeMcc ?: "001"
        val visitedMnc = network?.second ?: homeMnc ?: "01"

        val imsi = try {
            tm.subscriberId
        } catch (_: SecurityException) {
            null
        }
        val imei = try {
            tm.imei
        } catch (_: SecurityException) {
            null
        }
        val msisdn = try {
            tm.line1Number?.takeIf { it.isNotBlank() }
        } catch (_: SecurityException) {
            null
        }

        val identity = AmlIdentity(
            imsi = imsi,
            imei = imei,
            msisdn = msisdn,
            homeMcc = homeMcc,
            homeMnc = homeMnc,
            networkMcc = visitedMcc,
            networkMnc = visitedMnc,
            deviceModel = android.os.Build.MODEL,
        )
        return ResolvedSim(chosenId, identity, visitedMcc, homeMcc)
    }

    private fun splitOperator(operator: String?): Pair<String, String>? {
        if (operator.isNullOrBlank() || operator.length < 5) return null
        val mcc = operator.substring(0, 3)
        val mnc = operator.substring(3)
        if (!mcc.all { it.isDigit() } || !mnc.all { it.isDigit() }) return null
        return mcc to mnc
    }
}
