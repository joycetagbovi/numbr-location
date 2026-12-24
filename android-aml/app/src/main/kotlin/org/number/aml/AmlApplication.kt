package org.number.aml

import android.app.Application
import android.content.Intent

class AmlApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        startForegroundService(Intent(this, AmlForegroundService::class.java))
    }
}
