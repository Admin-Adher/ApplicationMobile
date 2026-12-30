import { Platform } from 'react-native';

export const nativeSyncV2 = process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1' &&
  (Platform.OS === 'android' || Platform.OS === 'ios');
