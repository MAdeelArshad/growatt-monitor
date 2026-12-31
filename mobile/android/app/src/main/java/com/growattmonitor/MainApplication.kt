package com.growattmonitor

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.modules.network.NetworkingModule
import java.io.IOException

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          add(LoggerWifiPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    NetworkingModule.setCustomClientBuilder { builder ->
      builder.followRedirects(false).followSslRedirects(false)
      builder.addInterceptor { chain ->
        val response = chain.proceed(chain.request())
        if (chain.request().header("token") != null) {
          // Bound the decoded body, including chunked and gzip responses, before RN buffers it.
          val limit = 1024L * 1024
          try {
            if (response.body?.source()?.request(limit + 1) == true) throw IOException("Growatt response too large")
          } catch (error: IOException) {
            response.close()
            throw error
          }
        }
        response
      }
    }
    loadReactNative(this)
  }
}
