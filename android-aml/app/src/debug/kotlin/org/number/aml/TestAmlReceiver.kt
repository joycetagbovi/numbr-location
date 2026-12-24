package org.number.aml

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Debug-only trigger. Sends one ETSI TS 103 625 test SMS to +27834337276
 * (0834337276) using profile `test`. Release builds do not include this receiver.
 * This path never places or detects a 112 call.
 */
class TestAmlReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION) return
        if (!BuildConfig.AML_ALLOW_TEST_PROFILE) return
        val start = Intent(context, AmlForegroundService::class.java).apply {
            action = AmlForegroundService.ACTION_SEND_TEST_AML
        }
        context.startForegroundService(start)
    }

    companion object {
        const val ACTION = "org.number.aml.action.SEND_TEST_AML"
    }
}
