package org.number.aml

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Backup path for builds that still deliver NEW_OUTGOING_CALL to privileged apps.
 * Emergency calls often bypass this broadcast; [AmlForegroundService] therefore
 * also registers TelephonyCallback.OutgoingEmergencyCallListener.
 */
class EmergencyCallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_NEW_OUTGOING_CALL) return
        val number = intent.getStringExtra(Intent.EXTRA_PHONE_NUMBER) ?: return
        val telephony = context.getSystemService(android.telephony.TelephonyManager::class.java)
        val emergency = try {
            telephony.isEmergencyNumber(number)
        } catch (_: Exception) {
            false
        }
        if (!emergency) return
        val start = Intent(context, AmlForegroundService::class.java).apply {
            action = AmlForegroundService.ACTION_MAYBE_EMERGENCY
            putExtra(AmlForegroundService.EXTRA_NUMBER, number)
        }
        context.startForegroundService(start)
    }
}
