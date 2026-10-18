import { Component } from '@angular/core';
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
  templateUrl: './admin-login.html',
  styleUrls: ['./admin-login.css']
})
export class AdminLogin {

  email = '';
  password = '';
  adminId = '';

  errorEmail = false;
  errorPass = false;
  errorId = false;

  showPopup = false;
  popupMessage = '';
  popupType = '';

  constructor(
    private router: Router,
    private auth: Auth,
    private firestore: Firestore
  ) {}

  async login() {

    this.errorEmail = !this.email;
    this.errorPass = !this.password;
    this.errorId = !this.adminId;

    if (this.errorEmail || this.errorPass || this.errorId) {

      this.showCustomPopup(
        'Complete all fields',
        'error'
      );

      return;
    }

    try {

      await signInWithEmailAndPassword(
        this.auth,
        this.email.trim(),
        this.password
      );

      const usersRef = collection(this.firestore, 'users');

      const q = query(
        usersRef,
        where('email', '==', this.email.trim())
      );

      const snapshot = await getDocs(q);

      if (snapshot.empty) {

        this.showCustomPopup(
          'Admin account not found',
          'error'
        );

        return;
      }

      const data: any = snapshot.docs[0].data();

      if (
        data.role === 'admin' &&
        data.adminId === this.adminId.trim()
      ) {

        /* FIXED SUCCESS POPUP */

        this.popupMessage =
          'Login successful. Redirecting to dashboard...';

        this.popupType = 'success';
        this.showPopup = true;

        setTimeout(() => {
          this.router.navigate(['/admin-dashboard']);
        }, 2200);

      } else {

        this.showCustomPopup(
          'This account is not authorized as admin',
          'error'
        );

      }

    } catch (error) {

      console.log(error);

      this.showCustomPopup(
        'Invalid email or password',
        'error'
      );

    }
  }

  showCustomPopup(message: string, type: string) {

    this.popupMessage = message;
    this.popupType = type;
    this.showPopup = true;

    setTimeout(() => {
      this.showPopup = false;
    }, 2500);

  }

  closePopup() {
    this.showPopup = false;
  }
}