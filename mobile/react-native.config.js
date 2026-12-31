module.exports = {
  dependencies: {
    // Android uses LoggerWifi to bind each read-only socket to the chosen Wi-Fi network.
    'react-native-tcp-socket': {platforms: {android: null}},
  },
};
