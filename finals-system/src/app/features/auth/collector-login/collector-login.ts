import {
  Component,
  HostListener,
  NgZone,
  OnInit,
  inject
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { AuthService } from '../../../services/auth.service';

const REMEMBER_KEY = 'teacherLoginUsername';

const TEACHER_HOME = '/teacher-dashboard';

type ResetField = 'username' | 'currentPassword' | 'newPassword' | 'confirmPassword';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './collector-login.html',
  styleUrls: ['./collector-login.css']
})
export class TeacherLogin implements OnInit {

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

  // Forgot Password
  showForgot     = false;
  forgotInput    = '';
  forgotError    = '';
  forgotLoading  = false;
  foundTeacher: any = null;

  // Reset Password
  showReset            = false;
  resetUsername        = '';
  resetCurrentPassword = '';
  resetNewPassword     = '';
  resetConfirmPassword = '';
  resetShowCurrent     = false;
  resetShowNew         = false;
  resetSubmitting      = false;
  resetSubmitted       = false;
  resetTouched: Partial<Record<ResetField, boolean>> = {};

  showPopup = false;
  message   = '';
  type      = '';

  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    try {
      const saved = localStorage.getItem(REMEMBER_KEY);
      if (saved) this.username = saved;
    } catch {
      // Storage blocked; nothing to prefill.
    }
  }

  // ================= LOGIN =================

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
      this.popup('Please complete all fields.', 'error');
      return;
    }

    this.isLoading = true;

    this.authService.loginTeacher(username, this.password, this.rememberMe)

    .then(({ teacher }) => this.zone.run(() => {

      this.saveRememberedUsername(username);

      // Go straight to the dashboard; it shows the welcome message with the
      // teacher's name from their teachers/{uid} record.
      this.router.navigate([TEACHER_HOME], { state: { welcome: teacher.fullName || 'Teacher' } });

    }))

    .catch((error) => this.zone.run(() => {

      console.error('TEACHER LOGIN ERROR:', error);

      this.isLoading = false;

      const code = error?.code || '';

      if (error?.message === 'Teacher deactivated') {
        this.popup('This teacher account has been deactivated. Please contact the administrator.', 'error');
      } else if (error?.message === 'Teacher not found') {
        this.errorUsername = 'No teacher account found with this username.';
        this.popup('Teacher account not found.', 'error');
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        this.errorPassword = 'Incorrect password.';
        this.popup('Invalid username or password.', 'error');
      } else if (code === 'auth/too-many-requests') {
        this.popup('Too many failed attempts. Please try again later.', 'error');
      } else if (code === 'auth/network-request-failed') {
        this.popup('Network error. Check your connection and try again.', 'error');
      } else {
        this.popup('Login failed. Please try again.', 'error');
      }

    }));

  }

  private saveRememberedUsername(username: string): void {
    try {
      if (this.rememberMe) localStorage.setItem(REMEMBER_KEY, username);
      else localStorage.removeItem(REMEMBER_KEY);
    } catch {
      // Storage blocked; the username just won't be prefilled next time.
    }
  }

  // ================= FORGOT PASSWORD =================
  // Looks the teacher up by username or email and emails a Firebase reset link.

  openForgot(): void {
    this.forgotInput = this.username.trim();
    this.forgotError = '';
    this.foundTeacher = null;
    this.showForgot = true;
  }

  closeForgot(): void {
    if (this.forgotLoading) return;
    this.showForgot = false;
    this.foundTeacher = null;
  }

  checkTeacher(): void {

    const value = this.forgotInput.trim();

    if (!value) {
      this.forgotError = 'Enter your username or email.';
      return;
    }

    this.forgotError = '';
    this.forgotLoading = true;

    this.authService.findTeacher(value)

    .then((teacher) => this.zone.run(() => {
      this.forgotLoading = false;
      this.foundTeacher = teacher;
      if (!teacher) this.forgotError = 'No teacher account found.';
    }))

    .catch((error) => this.zone.run(() => {
      console.error(error);
      this.forgotLoading = false;
      this.forgotError = 'Could not check the account. Please try again.';
    }));

  }

  sendResetLink(): void {

    if (!this.foundTeacher?.email || this.forgotLoading) return;

    this.forgotLoading = true;

    this.authService.resetPassword(this.foundTeacher.email)

    .then(() => this.zone.run(() => {
      this.forgotLoading = false;
      this.showForgot = false;
      this.popup(`Reset link sent to ${this.maskEmail(this.foundTeacher.email)}.`, 'success');
      this.foundTeacher = null;
    }))

    .catch((error) => this.zone.run(() => {
      console.error(error);
      this.forgotLoading = false;
      this.popup('Failed to send reset link.', 'error');
    }));

  }

  maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return email;
    return `${local.slice(0, 2)}${'•'.repeat(Math.max(local.length - 2, 1))}@${domain}`;
  }

  // ================= RESET PASSWORD =================

  openReset(): void {
    this.resetUsername = this.username.trim();
    this.resetCurrentPassword = '';
    this.resetNewPassword = '';
    this.resetConfirmPassword = '';
    this.resetShowCurrent = false;
    this.resetShowNew = false;
    this.resetSubmitting = false;
    this.resetSubmitted = false;
    this.resetTouched = {};
    this.showReset = true;
  }

  closeReset(): void {
    if (this.resetSubmitting) return;
    this.showReset = false;
  }

  get resetErrors(): Partial<Record<ResetField, string>> {

    const errors: Partial<Record<ResetField, string>> = {};

    if (!this.resetUsername.trim()) errors.username = 'Enter your username.';

    if (!this.resetCurrentPassword) errors.currentPassword = 'Enter your current password.';

    const p = this.resetNewPassword;

    if (!p) {
      errors.newPassword = 'Enter a new password.';
    } else if (p.length < 8) {
      errors.newPassword = 'Password must be at least 8 characters.';
    } else if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) {
      errors.newPassword = 'Password must include at least one letter and one number.';
    } else if (/\s/.test(p)) {
      errors.newPassword = 'Password cannot contain spaces.';
    } else if (p === this.resetCurrentPassword) {
      errors.newPassword = 'New password must be different from your current password.';
    }

    if (!this.resetConfirmPassword) {
      errors.confirmPassword = 'Please confirm your new password.';
    } else if (this.resetConfirmPassword !== p) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    return errors;

  }

  resetError(field: ResetField): string {
    return (this.resetSubmitted || this.resetTouched[field]) ? (this.resetErrors[field] ?? '') : '';
  }

  get passwordStrength(): { score: number; label: string } {

    const p = this.resetNewPassword;

    if (!p) return { score: 0, label: '' };

    let score = 0;
    if (p.length >= 8) score++;
    if (p.length >= 12) score++;
    if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++;
    if (/\d/.test(p)) score++;
    if (/[^A-Za-z0-9]/.test(p)) score++;

    const capped = Math.min(Math.max(score - 1, 1), 4);

    return { score: capped, label: ['', 'Weak', 'Fair', 'Good', 'Strong'][capped] };

  }

  submitReset(): void {

    if (this.resetSubmitting) return;

    this.resetSubmitted = true;

    if (Object.keys(this.resetErrors).length) return;

    this.resetSubmitting = true;

    const username = this.resetUsername.trim().toLowerCase();

    this.authService.changeTeacherPassword(username, this.resetCurrentPassword, this.resetNewPassword)

    .then(() => this.zone.run(() => {
      this.resetSubmitting = false;
      this.showReset = false;
      this.username = username;
      this.password = '';
      this.popup('Password updated. Log in with your new password.', 'success');
    }))

    .catch((error) => this.zone.run(() => {

      console.error(error);

      this.resetSubmitting = false;

      const code = error?.code || '';

      if (error?.message === 'Teacher deactivated') {
        this.popup('This teacher account has been deactivated. Please contact the administrator.', 'error');
      } else if (error?.message === 'Teacher not found') {
        this.popup('No teacher account found with this username.', 'error');
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
        this.popup('Username or current password is incorrect.', 'error');
      } else if (code === 'auth/too-many-requests') {
        this.popup('Too many attempts. Please try again later.', 'error');
      } else if (code === 'auth/weak-password') {
        this.popup('New password is too weak.', 'error');
      } else {
        this.popup('Failed to update password. Please try again.', 'error');
      }

    }));

  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.showReset) this.closeReset();
    else if (this.showForgot) this.closeForgot();
  }

  // ================= POPUP =================

  popup(msg: string, type: string): void {
    this.message   = msg;
    this.type      = type;
    this.showPopup = true;
    if (this.popupTimer) clearTimeout(this.popupTimer);
    this.popupTimer = setTimeout(() => { this.showPopup = false; }, 2800);
  }

  closePopup(): void {
    this.showPopup = false;
  }

}
