// Creates the `subjects` collection: two subjects per teacher, each with every
// registered student (users where accountType == 'student') enrolled.
// Run AFTER seed-students.mjs and seed-teachers.mjs.
//
// Usage (from the project root):
//   node scripts/seed-subjects.mjs
//
// Each teacher's subjects are written while signed in as that teacher, so the
// Firestore rules in firestore.rules (teacher owns their subjects) allow it.
// Re-running updates the subjects and re-syncs enrollment; attendance is untouched.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  getFirestore, collection, query, where, getDocs, doc, setDoc, serverTimestamp
} from 'firebase/firestore';

const TERM_START = '2026-08-24';

// Teacher logins from seed-teachers.mjs. If a teacher has already changed
// their password, put the new one here before re-running.
const TEACHERS = [
  { username: 'teacher1', password: '123456' },
  { username: 'teacher2', password: '123456' },
  { username: 'teacher3', password: '123456' }
];

// maxAbsences follows the usual 20% rule over an 18-week term
// (3 meetings/week → 10, 2/week → 7, 1/week → 3).
const SUBJECTS = {
  teacher1: [
    { id: 'IT211', code: 'IT 211', name: 'Data Structures & Algorithms', time: '8:00 – 9:30 AM',   room: 'CL-3',   days: [1, 3, 5], maxAbsences: 10, accent: '#3b82f6' },
    { id: 'IT212', code: 'IT 212', name: 'Object-Oriented Programming',  time: '9:30 – 11:00 AM',  room: 'CL-1',   days: [2, 4],    maxAbsences: 7,  accent: '#8b5cf6' }
  ],
  teacher2: [
    { id: 'IT213',   code: 'IT 213',   name: 'Database Systems',     time: '10:00 – 11:30 AM', room: 'CL-2',   days: [1, 3], maxAbsences: 7, accent: '#06b6d4' },
    { id: 'MATH201', code: 'MATH 201', name: 'Discrete Mathematics', time: '1:00 – 2:30 PM',   room: 'Rm 204', days: [2, 4], maxAbsences: 7, accent: '#f59e0b' }
  ],
  teacher3: [
    { id: 'GE105', code: 'GE 105', name: 'Purposive Communication', time: '2:30 – 4:00 PM', room: 'Rm 112', days: [1, 3, 5], maxAbsences: 10, accent: '#10b981' },
    { id: 'PE3',   code: 'PE 3',   name: 'Physical Education 3',    time: '3:00 – 5:00 PM', room: 'Gym',    days: [5],       maxAbsences: 3,  accent: '#ef4444' }
  ]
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

for (const t of TEACHERS) {

  try {

    const teacherSnap = await getDocs(query(collection(db, 'teachers'), where('username', '==', t.username)));

    if (teacherSnap.empty) {
      console.error(`failed   ${t.username}  no teachers/ record — run seed-teachers.mjs first`);
      continue;
    }

    const teacher = teacherSnap.docs[0].data();

    const { user } = await signInWithEmailAndPassword(auth, teacher.email, t.password);

    const studentsSnap = await getDocs(query(collection(db, 'users'), where('accountType', '==', 'student')));
    const studentUids = studentsSnap.docs.map((d) => d.id).sort();

    for (const s of SUBJECTS[t.username]) {
      await setDoc(doc(db, 'subjects', s.id), {
        code: s.code,
        name: s.name,
        time: s.time,
        room: s.room,
        days: s.days,
        maxAbsences: s.maxAbsences,
        accent: s.accent,
        teacherUid: user.uid,
        teacherName: teacher.fullName,
        studentUids,
        termStart: TERM_START,
        updatedAt: serverTimestamp()
      }, { merge: true });

      console.log(`subject  ${s.code.padEnd(9)} → ${teacher.fullName}  (${studentUids.length} students)`);
    }

  } catch (error) {
    console.error(`failed   ${t.username}  ${error.code ?? error.message}`);
  } finally {
    await signOut(auth);
  }

}

process.exit(0);
