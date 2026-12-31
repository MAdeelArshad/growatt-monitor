import React
import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    RCTSetCustomNSURLSessionConfigurationProvider {
      let configuration = URLSessionConfiguration.ephemeral
      configuration.protocolClasses = [GrowattCloudProtocol.self] + (configuration.protocolClasses ?? [])
      return configuration
    }
    return true
  }
}
