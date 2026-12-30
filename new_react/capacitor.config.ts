const localBuild = process.env.CHECKCHIT_LOCAL_BUILD === 'true';

export default {
  appId: 'com.checkchit.app',
  appName: 'Checkchit',
  webDir: 'dist',
  server: { androidScheme: localBuild ? 'http' : 'https', cleartext: localBuild },
  android: { allowMixedContent: false },
  plugins: {
    SystemBars: { insetsHandling: 'css', initialViewportFitValueHint: 'cover', style: 'DARK' },
    PushNotifications: { presentationOptions: ['alert', 'sound'] },
  },
};
