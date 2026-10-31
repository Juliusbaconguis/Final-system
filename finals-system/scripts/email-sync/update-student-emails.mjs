// Sets the registered email of specific student accounts so Forgot Password
// reaches the right inbox. Updates BOTH Firebase Authentication (where the reset
// email is sent) and the Firestore users/{uid} profile (what the login page
// looks up), for the same UID. Passwords, Student IDs, enrollment and
// attendance are not touched; no account is created or deleted.
//
// Needs a Firebase service-account key (admin access). Keep it OUTSIDE the
// project folder and never commit it.
//
//   PowerShell:
//     $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\path\to\service-account.json"
//     node update-student-emails.mjs            # dry run: shows what would change
//     node update-student-emails.mjs --apply    # makes the changes
//
// An email already registered to a different account is reported as a
// CONFLICT and that student is skipped — except the RELEASES below, which are
// verified old accounts whose email is moved to a placeholder first.

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'waste-reporting-user';

const MAPPINGS = [
  { studentId: '2024304095', email: 'juliusbaconguis03@gmail.com' },
  { studentId: '2024304096', email: 'baconguisjulius03@gmail.com' },
  { studentId: '2024304097', email: 'syeah7925@gmail.com' }
];

// Old waste-system accounts holding an email a student needs. Each is only
// changed if it still matches exactly (UID, username, not a student, current
// email); its other data is left as is.
const RELEASES = [
  {
    uid: 'E2eQwiePr5bfd73vhPolls8rYLB2',
    username: 'bacjul',
    email: 'juliusbaconguis03@gmail.com',
    placeholder: 'bacjul.old-waste-account@legacy.ustp.test'
  },
  {
    // Old login with no profile in users, teachers or admins.
    uid: 'M12EuAuSUOVxl5M1bkqOEDa46VS2',
    authOnly: true,
    email: 'baconguisjulius03@gmail.com',
    placeholder: 'old-login-m12e@legacy.ustp.test'
  }
];

const apply = process.argv.includes('--apply');

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error('Set GOOGLE_APPLICATION_CREDENTIALS to the path of your service-account key first (see the top of this file).');
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID });

const auth = getAuth();
const db = getFirestore();

async function authUserByEmail(email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code === 'auth/user-not-found') return null;
    throw error;
  }
}

console.log(apply ? '== APPLYING CHANGES ==' : '== DRY RUN (nothing is changed; add --apply to update) ==');

let problems = 0;

// UIDs whose hold on an email is being released in this run (so the student
// mapping below doesn't count them as a conflict).
const released = new Map();

console.log('\n-- Old accounts to move to a placeholder email --');

for (const r of RELEASES) {

  const email = r.email.toLowerCase();
  console.log(`\n${r.username || 'login without profile'} (${r.uid}): ${email} → ${r.placeholder}`);

  if (r.authOnly) {
    // Must still have no profile anywhere, and hold the email in Authentication.
    const profiles = await Promise.all(['users', 'teachers', 'admins'].map((c) => db.collection(c).doc(r.uid).get()));
    if (profiles.some((p) => p.exists)) {
      console.log('  SKIP: this login now has a profile — not an orphan any more.');
      problems++;
      continue;
    }
    let orphan;
    try {
      orphan = await auth.getUser(r.uid);
    } catch (error) {
      console.log(`  SKIP: Authentication account not found (${error.code}).`);
      problems++;
      continue;
    }
    console.log(`  Auth email:      ${orphan.email}`);
    if (orphan.email !== email) {
      console.log('  Already released.');
      continue;
    }
    if (await authUserByEmail(r.placeholder)) {
      console.log(`  SKIP: placeholder ${r.placeholder} is already in use.`);
      problems++;
      continue;
    }
    if (!apply) {
      console.log('  Would move this login to the placeholder email.');
      released.set(r.uid, email);
      continue;
    }
    await auth.updateUser(r.uid, { email: r.placeholder });
    const ok = (await auth.getUser(r.uid)).email === r.placeholder;
    console.log(ok ? '  RELEASED: now uses the placeholder email.' : '  WARNING: read-back does not match — check this account in the Firebase Console.');
    if (ok) released.set(r.uid, email);
    else problems++;
    continue;
  }

  const ref = db.collection('users').doc(r.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    console.log('  SKIP: Firestore profile not found.');
    problems++;
    continue;
  }
  if (snap.get('username') !== r.username || snap.get('accountType') === 'student') {
    console.log(`  SKIP: profile doesn't match (username "${snap.get('username')}", accountType "${snap.get('accountType') || ''}").`);
    problems++;
    continue;
  }

  let authUser = null;
  try {
    authUser = await auth.getUser(r.uid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }

  // Released on an earlier run (the email may now belong to the student).
  if (authUser?.email !== email && snap.get('email') !== email) {
    console.log(`  Already released (now ${snap.get('email')}).`);
    continue;
  }

  // Whoever holds the email in Authentication must be this same account (or nobody).
  const authOwner = await authUserByEmail(email);
  if (authOwner && authOwner.uid !== r.uid) {
    console.log(`  SKIP: ${email} belongs to a different Authentication account (${authOwner.uid}).`);
    problems++;
    continue;
  }
  const placeholderOwner = await authUserByEmail(r.placeholder);
  if (placeholderOwner && placeholderOwner.uid !== r.uid) {
    console.log(`  SKIP: placeholder ${r.placeholder} is already used by ${placeholderOwner.uid}.`);
    problems++;
    continue;
  }

  const authHolds = authUser?.email === email;
  const profileHolds = snap.get('email') === email;
  console.log(`  Auth email:      ${authUser ? authUser.email : '(no Authentication account)'}`);
  console.log(`  Firestore email: ${snap.get('email')}`);

  if (!authHolds && !profileHolds) {
    console.log('  Already released.');
    continue;
  }

  if (!apply) {
    console.log('  Would move this account to the placeholder email.');
    released.set(r.uid, email);
    continue;
  }

  if (authHolds) await auth.updateUser(r.uid, { email: r.placeholder });
  if (profileHolds) await ref.update({ email: r.placeholder });

  const afterAuth = authUser ? (await auth.getUser(r.uid)).email : null;
  const afterProfile = (await ref.get()).get('email');
  const ok = afterProfile === r.placeholder && (!authUser || afterAuth === r.placeholder);
  console.log(ok ? '  RELEASED: now uses the placeholder email.' : '  WARNING: read-back does not match — check this account in the Firebase Console.');
  if (ok) released.set(r.uid, email);
  else problems++;
}

console.log('\n-- Student accounts --');

for (const { studentId, email: rawEmail } of MAPPINGS) {

  const email = rawEmail.trim().toLowerCase();
  console.log(`\n${studentId} → ${email}`);

  // 1. The student's Firestore profile (exactly one).
  const profiles = await db.collection('users').where('studentId', '==', studentId).get();
  const students = profiles.docs.filter((d) => d.get('accountType') === 'student');
  if (students.length !== 1) {
    console.log(`  SKIP: expected 1 student profile with this Student ID, found ${students.length}.`);
    problems++;
    continue;
  }
  const profile = students[0];
  const uid = profile.id;

  // 2. The Firebase Authentication account with the same UID.
  let authUser;
  try {
    authUser = await auth.getUser(uid);
  } catch (error) {
    console.log(`  SKIP: no Firebase Authentication account for UID ${uid} (${error.code}).`);
    problems++;
    continue;
  }

  console.log(`  UID ${uid}`);
  console.log(`  Auth email:      ${authUser.email}`);
  console.log(`  Firestore email: ${profile.get('email')}`);

  // 3. The new email must not belong to anyone else (Auth, users, teachers).
  // An old account released above (or, in a dry run, about to be) doesn't count.
  const releasedHere = (otherUid) => released.get(otherUid) === email;
  const conflicts = [];
  const authOwner = await authUserByEmail(email);
  if (authOwner && authOwner.uid !== uid && !releasedHere(authOwner.uid)) conflicts.push(`Firebase Authentication account ${authOwner.uid}`);
  const userOwners = await db.collection('users').where('email', '==', email).get();
  userOwners.docs.filter((d) => d.id !== uid && !releasedHere(d.id)).forEach((d) => conflicts.push(`users/${d.id} (${d.get('username') || d.get('fullName') || 'no name'})`));
  const teacherOwners = await db.collection('teachers').where('email', '==', email).get();
  teacherOwners.docs.forEach((d) => conflicts.push(`teachers/${d.id}`));

  if (conflicts.length) {
    console.log(`  CONFLICT: ${email} is already registered to ${conflicts.join(', ')}. Not changed.`);
    problems++;
    continue;
  }

  if (authUser.email === email && profile.get('email') === email) {
    console.log('  Already up to date.');
    continue;
  }

  if (!apply) {
    console.log('  Would update Firebase Authentication and Firestore to the new email.');
    continue;
  }

  // 4. Update both, then read back to confirm they match.
  await auth.updateUser(uid, { email });
  await profile.ref.update({ email });

  const after = await auth.getUser(uid);
  const afterProfile = await profile.ref.get();
  const ok = after.email === email && afterProfile.get('email') === email;
  console.log(ok ? '  UPDATED: Auth and Firestore now both use the new email.' : '  WARNING: read-back does not match — check this account in the Firebase Console.');
  if (!ok) problems++;
}

console.log(problems ? `\nFinished with ${problems} account(s) needing attention.` : '\nFinished with no problems.');
process.exit(problems ? 2 : 0);
