// Creates student accounts in Firebase Auth + the `users` collection, the same
// shape the app reads at login. Each student's initial password is their
// Student ID; they change it later with "Reset Password" on the login page.
//
// Usage (from the project root):
//   node scripts/seed-students.mjs
//
// Re-running is safe: students whose email already exists are skipped.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { initializeApp } from 'firebase/app';
import { getAuth, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, doc, setDoc, serverTimestamp } from 'firebase/firestore';

// Test students. Replace the emails with each student's real Gmail so the
// "Forgot Password" email link can reach them.
const STUDENTS = [
  { studentId: '2024304095', firstName: 'Juan',   lastName: 'Dela Cruz', gender: 'Male',   email: '2024304095@students.ustp.test' },
  { studentId: '2024304096', firstName: 'Maria',  lastName: 'Santos',    gender: 'Female', email: '2024304096@students.ustp.test' },
  { studentId: '2024304097', firstName: 'Paolo',  lastName: 'Reyes',     gender: 'Male',   email: '2024304097@students.ustp.test' },
  { studentId: '2024304098', firstName: 'Angela', lastName: 'Garcia',    gender: 'Female', email: '2024304098@students.ustp.test' },
  { studentId: '2024304099', firstName: 'Miguel', lastName: 'Mendoza',   gender: 'Male',   email: '2024304099@students.ustp.test' }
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

for (const s of STUDENTS) {
  try {
    const { user } = await createUserWithEmailAndPassword(auth, s.email, s.studentId);

    await setDoc(doc(db, 'users', user.uid), {
      uid: user.uid,
      studentId: s.studentId,
      username: s.studentId,
      email: s.email,
      firstName: s.firstName,
      lastName: s.lastName,
      fullName: `${s.firstName} ${s.lastName}`,
      gender: s.gender,
      zone: '',
      role: 'resident',
      accountType: 'student',
      adminId: '',
      photoURL: '',
      passwordChanged: false,
      createdAt: serverTimestamp()
    });

    console.log(`created  ${s.studentId}  ${s.firstName} ${s.lastName}`);
  } catch (error) {
    if (error.code === 'auth/email-already-in-use') {
      console.log(`skipped  ${s.studentId}  (already exists)`);
    } else {
      console.error(`failed   ${s.studentId}  ${error.code ?? error.message}`);
    }
  } finally {
    await signOut(auth);
  }
}

process.exit(0);
