// Creates teacher accounts in Firebase Auth + the `teachers` collection
// (document ID = Firebase UID), which the Teacher Login page reads.
//
// Usage (from the project root):
//   node scripts/seed-teachers.mjs
//
// Re-running is safe: teachers whose email already exists are skipped.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { initializeApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';

// Replace the emails with each teacher's real address so the
// "Forgot Password" email link can reach them.
const TEACHERS = [
  { username: 'teacher1', password: '123456', fullName: 'Princess Mapagmahal', email: 'teacher1@teachers.ustp.test' },
  { username: 'teacher2', password: '123456', fullName: 'Andrea Masakitpala',  email: 'teacher2@teachers.ustp.test' },
  { username: 'teacher3', password: '123456', fullName: 'Angel Nagmamahal',    email: 'teacher3@teachers.ustp.test' }
];

// Reuse the app's Firebase config instead of duplicating it here.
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

for (const t of TEACHERS) {
  try {
    const { user } = await createUserWithEmailAndPassword(auth, t.email, t.password);

    await setDoc(doc(db, 'teachers', user.uid), {
      uid: user.uid,
      username: t.username,
      email: t.email,
      fullName: t.fullName,
      role: 'teacher',
      photoURL: '',
      passwordChanged: false,
      createdAt: serverTimestamp()
    });

    console.log(`created  ${t.username}  ${t.fullName}  uid=${user.uid}`);
  } catch (error) {
    if (error.code === 'auth/email-already-in-use') {
      console.log(`skipped  ${t.username}  (already exists)`);
    } else {
      console.error(`failed   ${t.username}  ${error.code ?? error.message}`);
    }
  } finally {
    await signOut(auth);
  }
}

process.exit(0);
