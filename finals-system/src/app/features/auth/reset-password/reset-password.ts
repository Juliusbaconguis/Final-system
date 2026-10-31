import { Component, NgZone, OnInit, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { AuthService } from '../../../services/auth.service';

type ResetState = 'checking' | 'ready' | 'saving' | 'done' | 'invalid';

// Opened from the password-reset email. Firebase puts mode=resetPassword and a
// one-time oobCode in the link; the new password is saved in Firebase
// Authentication with confirmPasswordReset.
@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './reset-password.html',
  styleUrls: ['../login/login.css', './reset-password.css']
})
export class ResetPassword implements OnInit {

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private zone = inject(NgZone);
  private authService = inject(AuthService);

  state: ResetState = 'checking';
  email = '';
  invalidReason = '';
  errorMessage = '';

  newPassword = '';
  confirmPassword = '';
  showNew = false;
  submitted = false;
  logoFailed = false;

  private code = '';

  ngOnInit(): void {

    const params = this.route.snapshot.queryParamMap;
    this.code = params.get('oobCode') ?? '';

    if (params.get('mode') !== 'resetPassword' || !this.code) {
      this.fail('This link is not a valid password-reset link.');
      return;
    }

    this.authService.checkResetCode(this.code)
      .then((email) => this.zone.run(() => {
        this.email = email;
        this.state = 'ready';
      }))
      .catch((error) => this.zone.run(() => this.fail(this.linkError(error?.code))));

  }

  // Same rules as the Reset Password form on the login page.
  get passwordErrors(): { newPassword?: string; confirmPassword?: string } {
    const errors: { newPassword?: string; confirmPassword?: string } = {};
    const p = this.newPassword;
    if (!p) errors.newPassword = 'Enter a new password.';
    else if (p.length < 8) errors.newPassword = 'Password must be at least 8 characters.';
    else if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) errors.newPassword = 'Password must include at least one letter and one number.';
    else if (/\s/.test(p)) errors.newPassword = 'Password cannot contain spaces.';
    if (!this.confirmPassword) errors.confirmPassword = 'Please confirm your new password.';
    else if (this.confirmPassword !== p) errors.confirmPassword = 'Passwords do not match.';
    return errors;
  }

  save(): void {

    this.submitted = true;
    this.errorMessage = '';
    if (this.state !== 'ready' || Object.keys(this.passwordErrors).length) return;

    this.state = 'saving';

    this.authService.confirmNewPassword(this.code, this.newPassword)
      .then(() => this.zone.run(() => (this.state = 'done')))
      .catch((error) => this.zone.run(() => {
        const code = error?.code || '';
        if (code === 'auth/weak-password') {
          this.state = 'ready';
          this.errorMessage = 'That password is too weak. Choose a stronger one.';
        } else if (code === 'auth/network-request-failed') {
          this.state = 'ready';
          this.errorMessage = 'Network error. Check your connection and try again.';
        } else {
          this.fail(this.linkError(code));
        }
      }));

  }

  requestNewLink(): void {
    this.router.navigate(['/login'], { queryParams: { forgot: 1 } });
  }

  goToLogin(): void {
    this.router.navigate(['/login']);
  }

  private fail(reason: string): void {
    this.state = 'invalid';
    this.invalidReason = reason;
  }

  private linkError(code: string): string {
    if (code === 'auth/expired-action-code') return 'This reset link has expired.';
    if (code === 'auth/invalid-action-code') return 'This reset link is invalid or has already been used.';
    if (code === 'auth/user-disabled') return 'This account has been disabled. Please contact the administrator.';
    if (code === 'auth/user-not-found') return 'No account matches this reset link.';
    return 'This reset link could not be used.';
  }

}
