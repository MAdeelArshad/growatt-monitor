import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';

const artwork = require('../../../web/public/solar-array.png');
const sunRays = 'M37 2v3m0 16v3M26 13h3m16 0h3M29 5l2.2 2.2m11.6 11.6L45 21M29 21l2.2-2.2M42.8 7.2L45 5';

export function SolarArtwork({producing, animate}: {producing: boolean; animate: boolean}) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!producing || !animate) return;
    phase.setValue(0);
    const loop = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration: 3600, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [producing, animate, phase]);

  const color = producing ? '#d2942d' : '#b3a386';
  const opacity = animate ? phase.interpolate({
    inputRange: [0, 0.16, 0.36, 0.5, 0.64, 0.84, 1],
    outputRange: [0.2, 0.33, 0.81, 0.98, 0.81, 0.33, 0.2],
  }) : 0.54;
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Image source={artwork} accessible={false} resizeMode="contain" style={styles.panels} />
      <Svg width="100%" height="100%" viewBox="0 0 160 98">
        <Circle cx="37" cy="13" r="5" fill={producing ? '#ffdb81' : 'none'} stroke={color} strokeWidth="1.7" />
        <Path d={sunRays} fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      </Svg>
      {producing && (
        <Animated.View testID="solar-panel-light" style={[StyleSheet.absoluteFill, {opacity}]}>
          <Svg width="100%" height="100%" viewBox="0 0 160 98">
            <Defs>
              <LinearGradient id="sunbeam" x1="0%" y1="0%" x2="30%" y2="100%">
                <Stop offset="0" stopColor="#efad44" stopOpacity="0.15" />
                <Stop offset="0.5" stopColor="#f4b44c" stopOpacity="0.65" />
                <Stop offset="1" stopColor="#ffdc8a" stopOpacity="0.20" />
              </LinearGradient>
            </Defs>
            <Circle cx="37" cy="13" r="10" fill="#ffcd63" opacity="0.24" />
            <Path d="M35 24L37 47L41 50Z M42 23L60 46L67 47Z M47 18L91 36L100 37Z" fill="url(#sunbeam)" />
          </Svg>
          <View style={styles.panels}>
            <Svg width="100%" height="100%" viewBox="0 0 800 400" preserveAspectRatio="xMidYMid meet">
              <Defs>
                <LinearGradient id="glassReflection" x1="0%" y1="65%" x2="95%" y2="20%">
                  <Stop offset="0" stopColor="#f4b052" stopOpacity="0.08" />
                  <Stop offset="0.26" stopColor="#ffdf9b" stopOpacity="0.76" />
                  <Stop offset="0.49" stopColor="#ffcf79" stopOpacity="0.32" />
                  <Stop offset="1" stopColor="#ffcb72" stopOpacity="0.02" />
                </LinearGradient>
              </Defs>
              {/* The two glass faces in solar-array.png's 800 × 400 image coordinates. */}
              <Path d="M70 94L357 72L476 197L183 228Z" fill="url(#glassReflection)" />
              <Path d="M390 70L618 53L727 165L500 192Z" fill="url(#glassReflection)" />
            </Svg>
          </View>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panels: {position: 'absolute', left: 0, bottom: '5%', width: '100%', height: '71%'},
});
