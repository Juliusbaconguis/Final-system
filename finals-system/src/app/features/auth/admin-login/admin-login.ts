import { Component, NgZone, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { AuthService } from '../../../services/auth.service';

const REMEMBER_KEY = 'adminLoginUsername';

const ADMIN_HOME = '/admin-dashboard';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './admin-login.html',
  styleUrls: ['./admin-login.css']
})
export class AdminLogin implements OnInit {

  private authService = inject(AuthService);
  private router      = inject(Router);
  private zone        = inject(NgZone);

  username     = '';
  password     = '';
  rememberMe   = true;
  showPassword = false;
  isLoading    = false;
  logoFailed   = false;

  errorUsername = '';
  errorPassword = '';

  showPopup    = false;
  popupMessage = '';
  popupType    = '';

  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {

    try {
      const saved = localStorage.getItem(REMEMBER_KEY);
      if (saved) this.username = saved;
    } catch {
      // Storage blocked; nothing to prefill.
    }

    // Sent here by the admin route guard after a non-admin tried an admin page.
    if (history.state?.denied) {
      this.showCustomPopup('Administrator access only. Please sign in with an admin account.', 'error');
    }

  }

  login(): void {

    if (this.isLoading) return;

    const username = this.username.trim().toLowerCase();

    this.errorUsername = !username
      ? 'Username is required.'
      : !/^[a-z0-9._]{3,30}$/.test(username)
        ? 'Usernames use letters, numbers, dots or underscores only.'
        : '';

    this.errorPassword = !this.password ? 'Password is required.' : '';

    if (this.errorUsername || this.errorPassword) {
      this.showCustomPopup('Please complete all fields.', 'error');
      return;
    }

    this.isLoading = true;

    this.authService.loginAdmin(username, this.password, this.rememberMe)

    .then(({ admin }) => this.zone.run(() => {

      try {
        if (this.rememberMe) localStorage.setItem(REMEMBER_KEY, username);
        else localStorage.removeItem(REMEMBER_KEY);
      } catch {
        // Storage blocked; the username just won't be prefilled next time.
      }

      this.router.navigate([ADMIN_HOME], { state: { welcome: admin.fullName || 'Administrator' } });

    }))

    .catch((error) => this.zone.run(() => {

      console.error('ADMIN LOGIN ERROR:', error);

      this.isLoading = false;

      const code = error?.code || '';

      if (error?.message === 'Admin not found') {
        this.errorUsername = 'No administrator account found with this username.';
        this.showCustomPopup('Administrator account not found.', 'error');
      } else if (error?.message === 'Not an admin') {
        this.showCustomPopup('This account is not authorized as an administrator.', 'error');
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        this.errorPassword = 'Incorrect password.';
        this.showCustomPopup('Invalid username or password.', 'error');
      } else if (code === 'auth/too-many-requests') {
        this.showCustomPopup('Too many failed attempts. Please try again later.', 'error');
      } else if (code === 'auth/network-request-failed') {
        this.showCustomPopup('Network error. Check your connection and try again.', 'error');
      } else {
        this.showCustomPopup('Login failed. Please try again.', 'error');
      }

    }));

  }

  showCustomPopup(message: string, type: string): void {
    this.popupMessage = message;
    this.popupType = type;
    this.showPopup = true;
    if (this.popupTimer) clearTimeout(this.popupTimer);
    this.popupTimer = setTimeout(() => { this.showPopup = false; }, 3000);
  }

  closePopup(): void {
    this.showPopup = false;
  }

}
