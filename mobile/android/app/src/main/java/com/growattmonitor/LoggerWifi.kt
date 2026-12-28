package com.growattmonitor

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkAddress
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import java.io.EOFException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class LoggerWifiPackage : ReactPackage {
  @Deprecated("Legacy module supported through React Native interop")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LoggerWifi(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

private class WifiChanged : Exception("Wi-Fi changed. Search again on the logger’s network.")

class LoggerWifi(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  // Keep local I/O independent of the app's cloud requests and React Native's bridge threads.
  private val workers = Executors.newFixedThreadPool(24)
  private val sockets = ConcurrentHashMap<Int, Socket>()

  override fun getName() = "LoggerWifi"

  private fun wifiAddress(network: Network): LinkAddress? {
    val capabilities = manager.getNetworkCapabilities(network) ?: return null
    if (!capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return null
    return manager.getLinkProperties(network)?.linkAddresses?.firstOrNull {
      it.address is Inet4Address && it.address.isSiteLocalAddress
    }
  }

  // The internet's default route may be cellular or a VPN while the logger is reachable on Wi-Fi.
  @Suppress("DEPRECATION")
  @ReactMethod
  fun current(promise: Promise) {
    try {
      val networks = (listOfNotNull(manager.activeNetwork) + manager.allNetworks).distinct()
      for (network in networks) {
        val link = wifiAddress(network) ?: continue
        promise.resolve(Arguments.createMap().apply {
          putString("id", network.networkHandle.toString())
          putString("address", link.address.hostAddress)
          putInt("prefix", link.prefixLength)
        })
        return
      }
      promise.reject("NoWifi", "Connect this phone to the logger’s Wi-Fi with a private IPv4 address.")
    } catch (error: Exception) {
      promise.reject("WifiUnavailable", error)
    }
  }

  private fun localPeer(host: String, link: LinkAddress): InetAddress {
    val octets = host.split('.')
    require(octets.size == 4)
    val peer = InetAddress.getByAddress(octets.map {
      val n = it.toInt()
      require(n in 0..255 && n.toString() == it)
      n.toByte()
    }.toByteArray())
    fun number(ip: InetAddress) = ip.address.fold(0L) { acc, byte ->
      acc * 256 + (byte.toInt() and 255)
    }
    val size = 1L shl (32 - link.prefixLength)
    val value = number(peer)
    require(peer.isSiteLocalAddress && peer != link.address && value / size == number(link.address) / size &&
        (size == 2L || value % size in 1 until size - 1))
    return peer
  }

  private fun runIo(id: Int, promise: Promise, operation: (Socket) -> Any?) {
    val socket = sockets[id]
    if (socket == null) {
      promise.reject("Closed", "Logger connection closed.")
      return
    }
    workers.execute {
      try {
        promise.resolve(operation(socket))
      } catch (error: Exception) {
        close(id)
        promise.reject(if (error is WifiChanged) "WifiChanged" else "LoggerIO", error)
      }
    }
  }

  @ReactMethod
  fun connect(id: Int, networkId: String, local: String, host: String, timeout: Int, promise: Promise) {
    sockets[id] = Socket()
    runIo(id, promise) { socket ->
      val network = Network.fromNetworkHandle(networkId.toLong())
      val link = wifiAddress(network) ?: throw WifiChanged()
      if (link.address.hostAddress != local) throw WifiChanged()
      val peer = localPeer(host, link)
      network.bindSocket(socket)
      socket.bind(InetSocketAddress(link.address, 0))
      socket.connect(InetSocketAddress(peer, 502), timeout.coerceIn(1, 4000))
      socket.soTimeout = 4000
      socket.tcpNoDelay = true
      socket.localAddress.hostAddress
    }
  }

  // Only a unit-1 read request can reach the logger. JS validates the complete response frame.
  @ReactMethod
  fun readChunk(id: Int, request: String?, promise: Promise) {
    runIo(id, promise) { socket ->
      if (request != null) {
        val bytes = Base64.decode(request, Base64.NO_WRAP)
        require(bytes.size == 12 && bytes[2].toInt() == 0 && bytes[3].toInt() == 0 &&
            bytes[4].toInt() == 0 && bytes[5].toInt() == 6 && bytes[6].toInt() == 1 &&
            bytes[7].toInt() in 3..4)
        socket.getOutputStream().write(bytes)
      }
      val bytes = ByteArray(260)
      val count = socket.getInputStream().read(bytes)
      if (count < 1) throw EOFException("The logger closed the connection.")
      Base64.encodeToString(bytes, 0, count, Base64.NO_WRAP)
    }
  }

  @ReactMethod
  fun close(id: Int) {
    sockets.remove(id)?.close()
  }

  override fun invalidate() {
    sockets.keys.toList().forEach(::close)
    workers.shutdownNow()
    super.invalidate()
  }
}
