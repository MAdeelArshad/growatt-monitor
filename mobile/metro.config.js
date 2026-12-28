const path = require('node:path');
const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

// Both native platforms use the same register definitions and chart math as the Mac.
module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: ['server', 'web'].map(name => path.resolve(__dirname, '..', name)),
  resolver: {nodeModulesPaths: [path.join(__dirname, 'node_modules')]},
});
