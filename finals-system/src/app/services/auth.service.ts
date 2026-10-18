import { Injectable, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';

import {
  Auth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  setDoc,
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

  async signupResident(email: string, password: string, data: any) {

    return runInInjectionContext(this.injector, async () => {

      const cleanEmail = email.trim().toLowerCase();
      const cleanUsername = data.username.trim();

      const userCredential = await createUserWithEmailAndPassword(
        this.auth,
        cleanEmail,
        password
      );

      const uid = userCredential.user.uid;

      await setDoc(doc(this.firestore, 'users', uid), {
        uid: uid,
        email: cleanEmail,
        fullName: data.fullName,
        username: cleanUsername,
        zone: data.zone,
        gender: data.gender,
        role: 'resident',
        adminId: '',
        photoURL: ''
      });

      return userCredential;

    });

  }

  async login(username: string, password: string) {

    return runInInjectionContext(this.injector, async () => {

      const cleanUsername = username.trim();

      const usersRef = collection(this.firestore, 'users');

      const q = query(
        usersRef,
        where('username', '==', cleanUsername),
        where('role', '==', 'resident')
      );

      const snap = await getDocs(q);

      if (snap.empty) {
        throw new Error('Username not found');
      }

      const userData: any = snap.docs[0].data();

      return signInWithEmailAndPassword(
        this.auth,
        userData.email,
        password
      );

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

  async resetPassword(email: string) {

    return runInInjectionContext(this.injector, async () => {

      return sendPasswordResetEmail(
        this.auth,
        email.trim().toLowerCase()
      );

    });

  }

}