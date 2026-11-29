import { Injectable, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';

import {
  Auth,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  confirmPasswordReset,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  updatePassword,
  signOut,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  User
} from '@angular/fire/auth';

// Password every teacher account starts with (Admin → Add Teacher). Never
// written to Firestore; shown on the Teacher Account page until changed.
export const DEFAULT_TEACHER_PASSWORD = '123456';

import {
  Firestore,
  doc,
  getDoc,
  updateDoc,
  serverTimestamp,
  collection,
  query,
  where,
  getDocs
} from '@angular/fire/firestore';

@Injectable({
  providedIn: 'root'
})
export class AuthService {

  private injector = inject(EnvironmentInjector);

  constructor(
    private auth: Auth,
    private firestore: Firestore
  ) {}

  // Finds the account a student signs in with. Students are matched on their
  // Student ID; older accounts can still sign in with their username.
  private async findLoginAccount(loginId: string): Promise<any | null> {

    const cleanId = loginId.trim();

    const usersRef = collection(this.firestore, 'users');

    const byStudentId = await getDocs(query(
      usersRef,
      where('studentId', '==', cleanId),
      where('role', '==', 'resident')
    ));

    if (!byStudentId.empty) {
      return byStudentId.docs[0].data();
    }

    const byUsername = await getDocs(query(
      usersRef,
      where('username', '==', cleanId),
      where('role', '==', 'resident')
    ));

    return byUsername.empty ? null : byUsername.docs[0].data();

  }

  async login(username: string, password: string, remember = true) {

    return runInInjectionContext(this.injector, async () => {

      const userData = await this.findLoginAccount(username);

      if (!userData) {
        throw new Error('Username not found');
      }

      await setPersistence(
        this.auth,
        remember ? browserLocalPersistence : browserSessionPersistence
      );

      const credential = await signInWithEmailAndPassword(
        this.auth,
        userData.email,
        password
      );

      return { credential, userData };

    });

  }

  // Verifies the student with their Student ID and current password, then
  // sets the new one in Firebase Auth. The old password stops working
  // immediately. Signs out afterwards unless keepSignedIn is set.
  async changePassword(
    loginId: string,
    currentPassword: string,
    newPassword: string,
    keepSignedIn = false
  ) {

    return runInInjectionContext(this.injector, async () => {

      const userData = await this.findLoginAccount(loginId);

      if (!userData) {
        throw new Error('Username not found');
      }

      const credential = await signInWithEmailAndPassword(
        this.auth,
        userData.email,
        currentPassword
      );

      await updatePassword(credential.user, newPassword);

      try {
        await updateDoc(doc(this.firestore, 'users', credential.user.uid), {
          passwordChanged: true,
          passwordUpdatedAt: serverTimestamp(),
          mustChangePassword: false
        });
      } catch (error) {
        // The password itself is already changed; the flag is informational.
        console.error('PASSWORD FLAG UPDATE ERROR:', error);
      }

      if (!keepSignedIn) {
        await signOut(this.auth);
      }

    });

  }

  // ================= TEACHERS =================
  // Teacher accounts live in the 'teachers' collection (doc ID = Firebase UID)
  // and are created by the administrator (see scripts/seed-teachers.mjs).

  private async findTeacherAccount(usernameOrEmail: string): Promise<any | null> {

    const clean = usernameOrEmail.trim().toLowerCase();

    const teachersRef = collection(this.firestore, 'teachers');

    const field = clean.includes('@') ? 'email' : 'username';

    const snap = await getDocs(query(teachersRef, where(field, '==', clean)));

    return snap.empty ? null : snap.docs[0].data();

  }

  async loginTeacher(username: string, password: string, remember = true) {

    return runInInjectionContext(this.injector, async () => {

      const teacher = await this.findTeacherAccount(username);

      if (!teacher || teacher.username !== username.trim().toLowerCase()) {
        throw new Error('Teacher not found');
      }

      if (teacher.active === false) {
        throw new Error('Teacher deactivated');
      }

      await setPersistence(
        this.auth,
        remember ? browserLocalPersistence : browserSessionPersistence
      );

      const credential = await signInWithEmailAndPassword(
        this.auth,
        teacher.email,
        password
      );

      return { credential, teacher };

    });

  }

  // Same flow as the student changePassword: verify with the current password,
  // then update it in Firebase Auth and sign out so the teacher logs in fresh.
  async changeTeacherPassword(username: string, currentPassword: string, newPassword: string) {

    return runInInjectionContext(this.injector, async () => {

      const teacher = await this.findTeacherAccount(username);

      if (!teacher || teacher.username !== username.trim().toLowerCase()) {
        throw new Error('Teacher not found');
      }

      if (teacher.active === false) {
        throw new Error('Teacher deactivated');
      }

      const credential = await signInWithEmailAndPassword(
        this.auth,
        teacher.email,
        currentPassword
      );

      await updatePassword(credential.user, newPassword);

      try {
        await updateDoc(doc(this.firestore, 'teachers', credential.user.uid), {
          passwordChanged: true,
          passwordUpdatedAt: serverTimestamp()
        });
      } catch (error) {
        console.error('PASSWORD FLAG UPDATE ERROR:', error);
      }

      await signOut(this.auth);

    });

  }

  async findTeacher(usernameOrEmail: string) {
    return runInInjectionContext(this.injector, () => this.findTeacherAccount(usernameOrEmail));
  }

  // ================= ADMINISTRATORS =================
  // Admins are users/{uid} records with role 'admin' (see scripts/seed-admin.mjs).

  async isAdmin(uid: string): Promise<boolean> {
    return runInInjectionContext(this.injector, async () => {
      const snap = await getDoc(doc(this.firestore, 'users', uid));
      return snap.exists() && (snap.data() as any).role === 'admin';
    });
  }

  async loginAdmin(username: string, password: string, remember = true) {

    return runInInjectionContext(this.injector, async () => {

      const clean = username.trim().toLowerCase();

      const snap = await getDocs(query(
        collection(this.firestore, 'users'),
        where('username', '==', clean),
        where('role', '==', 'admin')
      ));

      if (snap.empty) {
        throw new Error('Admin not found');
      }

      const admin: any = snap.docs[0].data();

      await setPersistence(
        this.auth,
        remember ? browserLocalPersistence : browserSessionPersistence
      );

      const credential = await signInWithEmailAndPassword(this.auth, admin.email, password);

      // Re-check the role on the signed-in account's own record so a teacher or
      // student can never keep a session opened from the admin login page.
      if (!(await this.isAdmin(credential.user.uid))) {
        await signOut(this.auth);
        throw new Error('Not an admin');
      }

      return { credential, admin };

    });

  }

  // Resolves with the signed-in user once Firebase has settled. Firebase can
  // report "no user" for a moment right after sign-in or on page load, so a
  // null is only trusted after waiting up to `timeoutMs` for a user to appear.
  async waitForUser(timeoutMs = 2500): Promise<User | null> {

    await this.auth.authStateReady();

    if (this.auth.currentUser) return this.auth.currentUser;

    return new Promise((resolve) => {

      const timer = setTimeout(() => {
        unsubscribe();
        resolve(this.auth.currentUser);
      }, timeoutMs);

      // Raw Firebase listener (via the Auth instance) so this works outside
      // an injection context too.
      const unsubscribe = this.auth.onAuthStateChanged((user) => {
        if (user) {
          clearTimeout(timer);
          unsubscribe();
          resolve(user);
        }
      });

    });

  }

  async findUserByEmail(email: string) {

    return runInInjectionContext(this.injector, async () => {

      const cleanEmail = email.trim().toLowerCase();

      const usersRef = collection(this.firestore, 'users');

      const q = query(
        usersRef,
        where('email', '==', cleanEmail),
        where('role', '==', 'resident')
      );

      const snap = await getDocs(q);

      if (snap.empty) {
        return null;
      }

      return snap.docs[0].data();

    });

  }

  // Forgot Password: the student types their Student ID (or username) or the
  // email registered to their account; returns that student's profile.
  // Only student accounts (accountType 'student') match, so an old non-student
  // record that shares an email never appears here.
  async findStudentForReset(idOrEmail: string): Promise<any | null> {
    const clean = idOrEmail.trim();
    return runInInjectionContext(this.injector, async () => {
      if (clean.includes('@')) {
        const snap = await getDocs(query(
          collection(this.firestore, 'users'),
          where('email', '==', clean.toLowerCase()),
          where('accountType', '==', 'student')
        ));
        return snap.empty ? null : snap.docs[0].data();
      }
      const account = await this.findLoginAccount(clean);
      return account?.accountType === 'student' ? account : null;
    });
  }

  // Seeded accounts start with a placeholder address (…@students.ustp.test)
  // that can't receive mail until a real email is registered.
  isPlaceholderEmail(email: string): boolean {
    return /\.test$/i.test((email || '').trim());
  }

  // Reset link from the email: check the one-time code, then save the new
  // password in Firebase Authentication.
  async checkResetCode(code: string): Promise<string> {
    return runInInjectionContext(this.injector, () => verifyPasswordResetCode(this.auth, code));
  }

  async confirmNewPassword(code: string, newPassword: string): Promise<void> {
    return runInInjectionContext(this.injector, () => confirmPasswordReset(this.auth, code, newPassword));
  }

  // New-teacher email (free Firebase "sign-in link" email). The link opens
  // /teacher-account, which signs the teacher in and shows their account
  // details. Only the teacher's UID goes in the link, never the email.
  async sendTeacherAccountLink(email: string, teacherUid: string) {
    return runInInjectionContext(this.injector, () =>
      sendSignInLinkToEmail(this.auth, email.trim().toLowerCase(), {
        url: `${window.location.origin}/teacher-account?t=${encodeURIComponent(teacherUid)}`,
        handleCodeInApp: true
      })
    );
  }

  isTeacherAccountLink(url: string): boolean {
    return runInInjectionContext(this.injector, () => isSignInWithEmailLink(this.auth, url));
  }

  // Signs the teacher in with the emailed link.
  //
  // Firebase removes the password of an account whose email wasn't verified yet
  // when it signs in by email link (anti-hijacking rule), which would break
  // Teacher Login with the default password. So while the teacher still uses
  // the default password (passwordChanged false), it is set again right after.
  async openTeacherAccountLink(teacherUid: string, url: string): Promise<User> {
    return runInInjectionContext(this.injector, async () => {
      const snap = await getDoc(doc(this.firestore, 'teachers', teacherUid));
      const data: any = snap.exists() ? snap.data() : null;
      const email = data?.email || '';
      if (!email) throw new Error('Teacher not found');
      await setPersistence(this.auth, browserLocalPersistence);
      const credential = await signInWithEmailLink(this.auth, email, url);
      if (data.passwordChanged !== true) {
        await updatePassword(credential.user, DEFAULT_TEACHER_PASSWORD);
      }
      return credential.user;
    });
  }

  async resetPassword(email: string) {

    return runInInjectionContext(this.injector, async () => {

      return sendPasswordResetEmail(
        this.auth,
        email.trim().toLowerCase()
      );

    });

  }

}