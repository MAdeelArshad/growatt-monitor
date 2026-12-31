import Foundation

// React Native forwards authenticated fetches through this URL loading protocol.
// Its own ephemeral session uses the system TLS policy and never follows redirects.
final class GrowattCloudProtocol: URLProtocol, URLSessionDataDelegate, @unchecked Sendable {
  private var transport: URLSession?
  private var received = 0
  private var exceededLimit = false
  private let limit = 1024 * 1024

  override class func canInit(with request: URLRequest) -> Bool {
    request.value(forHTTPHeaderField: "token") != nil
  }

  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    guard request.url?.scheme == "https" else {
      client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
      return
    }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    transport = session
    session.dataTask(with: request).resume()
  }

  override func stopLoading() {
    transport?.invalidateAndCancel()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                  didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if exceededLimit { return }
    guard data.count <= limit - received else {
      exceededLimit = true
      dataTask.cancel()
      return
    }
    received += data.count
    client?.urlProtocol(self, didLoad: data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if exceededLimit {
      client?.urlProtocol(self, didFailWithError: URLError(.dataLengthExceedsMaximum))
    } else if let error {
      client?.urlProtocol(self, didFailWithError: error)
    } else {
      client?.urlProtocolDidFinishLoading(self)
    }
    session.finishTasksAndInvalidate()
  }
}
