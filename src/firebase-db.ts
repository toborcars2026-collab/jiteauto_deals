import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, setLogLevel, type Firestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

try {
  setLogLevel('silent');
} catch {
  // Ignore if already set
}

export const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

export const db: Firestore = getFirestore(app, firebaseConfig.firestoreDatabaseId);
