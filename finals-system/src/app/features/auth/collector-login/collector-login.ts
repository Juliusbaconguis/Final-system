import {
  Component,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { Auth, signInWithEmailAndPassword } from '@angular/fire/auth';

import {
  Firestore,
  collection,
  query,
  where,
  getDocs
} from '@angular/fire/firestore';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './collector-login.html',
  styleUrls: ['./collector-login.css']
})
export class CollectorLogin {

  private injector  = inject(EnvironmentInjector);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);
  private router    = inject(Router);

  email       = '';
  password    = '';
  collectorId = '';

  errorEmail    = false;
  errorPassword = false;
  errorId       = false;

  showPopup = false;
  message   = '';
  type      = '';

  isLoading = false;

  // ================= LOGIN =================
  // Flow:
  //   1. Validate fields not empty
  //   2. Query 'collectors' collection by email
  //      to verify this email is a registered collector
  //   3. Sign in with Firebase Auth
  //   4. Navigate to collector-dashboard
  //
  // WHY query collectors first:
  //   - Prevents regular residents/admins from
  //     logging in via collector login page
  //   - Collector ID field maps to the Firestore
  //     document ID of the collector (optional extra check)

  async login(): Promise<void> {

    this.errorEmail    = !this.email.trim();
    this.errorPassword = !this.password.trim();
    this.errorId       = !this.collectorId.trim();

    if (this.errorEmail || this.errorPassword || this.errorId) {
      this.popup('Please complete all fields.', 'error');
      return;
    }

    if (this.isLoading) return;

    this.isLoading = true;

    try {

      // Step 1: Check if email exists in collectors collection
      const isCollector = await runInInjectionContext(
        this.injector,
        async () => {

          const collectorsRef = collection(this.firestore, 'collectors');

          // Query by email — confirmed field in Firestore
          const q = query(
            collectorsRef,
            where('email', '==', this.email.trim().toLowerCase())
          );

          const snapshot = await getDocs(q);

          return !snapshot.empty;

        }
      );

      if (!isCollector) {
        this.popup('No collector account found with this email.', 'error');
        this.isLoading = false;
        return;
      }

      // Step 2: Sign in with Firebase Auth
      await signInWithEmailAndPassword(
        this.auth,
        this.email.trim(),
        this.password.trim()
      );

      this.popup('Login successful! Redirecting...', 'success');

      setTimeout(() => {
        this.router.navigate(['/collector-dashboard']);
      }, 1000);

    } catch (error: any) {

      console.error('COLLECTOR LOGIN ERROR:', error);

      // Firebase Auth error codes
      const code = error?.code || '';

      if (
        code === 'auth/user-not-found' ||
        code === 'auth/wrong-password' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/invalid-email'
      ) {
        this.popup('Invalid email or password.', 'error');
      } else {
        this.popup('Login failed. Please try again.', 'error');
      }

    } finally {
      this.isLoading = false;
    }

  }

  popup(msg: string, type: string): void {
    this.message  = msg;
    this.type     = type;
    this.showPopup = true;
    setTimeout(() => { this.showPopup = false; }, 2800);
  }

}