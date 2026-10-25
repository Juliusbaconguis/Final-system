// Creates the administrator account in Firebase Auth plus the records the
// existing admin pages read:
//   users/{uid}   role 'admin' — checked by the Admin Login page and admin route guard
//   admins/{uid}  profile shown on the Admin Profile page
//
// Usage (from the project root):
//   node scripts/seed-admin.mjs
//
// Re-running is safe: if the email already exists it is skipped.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { initializeApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';

// Replace the email with a real address if you want password reset emails.
const ADMIN = {
  username: 'admin1',
  password: '123456',
  fullName: 'System Administrator',
  email: 'admin1@admins.ustp.test'
};

function loadFirebaseConfig() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const source = readFileSync(join(root, 'src/environments/environment.ts'), 'utf8');
  const block = source.match(/firebase:\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  const config = {};
  for (const [, key, value] of block.matchAll(/(\w+):\s*["']([^"']*)["']/g)) {
    config[key] = value;
  }
  return config;
}

const app = initializeApp(loadFirebaseConfig());
const auth = getAuth(app);
const db = getFirestore(app);

try {
  const { user } = await createUserWithEmailAndPassword(auth, ADMIN.email, ADMIN.password);

  await setDoc(doc(db, 'users', user.uid), {
    uid: user.uid,
    username: ADMIN.username,
    adminId: ADMIN.username,
    email: ADMIN.email,
    fullName: ADMIN.fullName,
    role: 'admin',
    zone: '',
    gender: '',
    photoURL: '',
    createdAt: serverTimestamp()
  });

  await setDoc(doc(db, 'admins', user.uid), {
    uid: user.uid,
    fullname: ADMIN.fullName,
    username: ADMIN.username,
    email: ADMIN.email,
    role: 'Admin',
    photoURL: '',
    createdAt: serverTimestamp()
  });

  console.log(`created  ${ADMIN.username}  ${ADMIN.fullName}  uid=${user.uid}`);
} catch (error) {
  if (error.code === 'auth/email-already-in-use') {
    console.log(`skipped  ${ADMIN.username}  (already exists)`);
  } else {
    console.error(`failed   ${ADMIN.username}  ${error.code ?? error.message}`);
  }
} finally {
  await signOut(auth);
}

process.exit(0);
