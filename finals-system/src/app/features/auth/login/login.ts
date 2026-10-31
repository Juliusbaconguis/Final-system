import { Component, HostListener, NgZone, OnInit, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../../services/auth.service';

const REMEMBER_KEY = 'studentLoginId';

type ResetField = 'studentId' | 'currentPassword' | 'newPassword' | 'confirmPassword';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './login.html',
  styleUrls: ['./login.css']
})
export class Login implements OnInit {

  private zone = inject(NgZone);
  private route = inject(ActivatedRoute);

  username = '';
  password = '';
  rememberMe = true;
  showPassword = false;
  loggingIn = false;

  forgotEmail = '';
  showForgot = false;

  foundAccount: any = null;

  errorUsername = '';
  errorPassword = '';

  logoFailed = false;

  // Reset Password popup. In 'firstLogin' mode the student has just signed in
  // with their initial password, so identity is already verified.
  showReset = false;
  resetMode: 'reset' | 'firstLogin' = 'reset';
  // Accounts created by the administrator must replace the temporary password.
  resetForced = false;
  resetStudentId = '';
  resetCurrentPassword = '';
  resetNewPassword = '';
  resetConfirmPassword = '';
  resetShowCurrent = false;
  resetShowNew = false;
  resetSubmitting = false;
  resetSubmitted = false;
  resetTouched: Partial<Record<ResetField, boolean>> = {};

  showPopup = false;
  message = '';
  type = '';

  private popupTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private authService: AuthService,
    private router: Router
  ) {}

  ngOnInit(): void {
    try {
      const saved = localStorage.getItem(REMEMBER_KEY);
      if (saved) this.username = saved;
    } catch {
      // Storage blocked; nothing to prefill.
    }
    // From an expired reset link: "Request a new link" reopens Forgot Password.
    if (this.route.snapshot.queryParamMap.get('forgot') === '1') this.openForgot();
  }

  // ================= LOGIN =================

  login() {

    if (this.loggingIn) return;

    const loginId = this.username.trim();

    this.errorUsername = !loginId ? 'Enter your Student ID Number.' : '';
    this.errorPassword = !this.password ? 'Enter your password.' : '';

    if (this.errorUsername || this.errorPassword) {

      this.popup(
        'Please fill in all fields',
        'error'
      );

      return;
    }

    this.loggingIn = true;

    const usedInitialPassword = this.password === loginId;

    this.authService.login(loginId, this.password, this.rememberMe)

    .then((result) => this.zone.run(() => {

      this.saveRememberedId(loginId);

      this.loggingIn = false;

      const mustChange = result?.userData?.mustChangePassword === true;

      // Still on the initial password: ask them to set their own (required
      // for accounts the administrator created).
      if (usedInitialPassword || mustChange) {
        this.openReset('firstLogin');
        this.resetForced = mustChange;
        this.resetStudentId = loginId;
        this.resetCurrentPassword = this.password;
        this.popup('Login successful. Please set a new password.', 'success');
        return;
      }

      this.popup(
        'Login Successful',
        'success'
      );

      setTimeout(() => {
        this.router.navigate(['/resident-dashboard']);
      }, 1200);

    }))

    .catch((error) => this.zone.run(() => {

      console.log(error);

      this.loggingIn = false;

      if (error.message === 'Username not found') {

        this.errorUsername = 'No student account found with this ID.';

        this.popup(
          'Student ID not found',
          'error'
        );

      }

      else if (error.code === 'auth/too-many-requests') {

        this.popup(
          'Too many failed attempts. Please try again later.',
          'error'
        );

      }

      else if (error.code === 'auth/network-request-failed') {

        this.popup(
          'Network error. Check your connection and try again.',
          'error'
        );

      }

      else {

        this.errorPassword = 'Incorrect password.';

        this.popup(
          'Wrong Student ID or password',
          'error'
        );

      }

    }));

  }

  private saveRememberedId(loginId: string): void {
    try {
      if (this.rememberMe) localStorage.setItem(REMEMBER_KEY, loginId);
      else localStorage.removeItem(REMEMBER_KEY);
    } catch {
      // Storage blocked; the ID just won't be prefilled next time.
    }
  }

  // ================= FORGOT PASSWORD =================

  checkAccount() {

    const input = this.forgotEmail.trim();

    if (!input) {

      this.popup(
        'Enter your Student ID Number or registered email first',
        'error'
      );

      return;
    }

    if (input.includes('@') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input)) {
      this.popup('Enter a valid email address.', 'error');
      return;
    }

    this.authService.findStudentForReset(input)

    .then((account) => this.zone.run(() => {

      if (!account?.email) {

        this.foundAccount = null;

        this.popup(
          input.includes('@') ? 'No student account is registered with this email' : 'No student account found with this Student ID',
          'error'
        );

        return;
      }

      if (this.authService.isPlaceholderEmail(account.email)) {

        this.foundAccount = null;

        this.popup(
          'This account has no real email registered yet, so a reset link cannot be delivered. Please ask the administrator to register your email.',
          'error'
        );

        return;
      }

      this.foundAccount = account;

    }))

    .catch((error) => this.zone.run(() => {

      console.log(error);

      this.popup(
        'Failed to check account',
        'error'
      );

    }));

  }

  sendResetLink() {

    if (!this.foundAccount?.email) {

      this.popup(
        'No account selected',
        'error'
      );

      return;
    }

    this.authService.resetPassword(this.foundAccount.email)

    .then(() => this.zone.run(() => {

      this.showForgot = false;
      this.foundAccount = null;
      this.forgotEmail = '';

      this.popup(
        'Password reset link sent. Check your email inbox and spam folder.',
        'success'
      );

    }))

    .catch((error) => this.zone.run(() => {

      console.log(error);

      const code = error?.code || '';

      this.popup(
        code === 'auth/too-many-requests' ? 'Too many reset requests. Please wait a while and try again.'
          : code === 'auth/network-request-failed' ? 'Network error. Check your connection and try again.'
          : code === 'auth/invalid-email' ? 'The email on this account is not valid. Please contact the administrator.'
          : 'Failed to send the reset link. Please try again.',
        'error'
      );

    }));

  }

  // Shows only part of the registered email (e.g. ju•••03@gmail.com).
  maskEmail(email: string): string {
    const [name, domain] = (email || '').split('@');
    if (!domain) return email;
    const keep = name.length <= 4 ? 1 : 2;
    return name.slice(0, keep) + '•••' + (name.length > 4 ? name.slice(-2) : '') + '@' + domain;
  }

  openForgot() {
    this.showForgot = true;
  }

  closeForgot() {
    this.showForgot = false;
    this.foundAccount = null;
    this.forgotEmail = '';
  }

  // ================= RESET PASSWORD =================

  openReset(mode: 'reset' | 'firstLogin' = 'reset') {
    this.resetMode = mode;
    this.resetStudentId = mode === 'reset' ? this.username.trim() : '';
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

  closeReset() {

    if (this.resetSubmitting) return;

    if (this.resetMode === 'firstLogin' && this.resetForced) {
      this.popup('Please set a new password to continue. Your temporary password must be changed.', 'error');
      return;
    }

    this.showReset = false;

    // "Later" after a first login: keep the current password and session,
    // and go straight to the dashboard.
    if (this.resetMode === 'firstLogin') {
      this.goToDashboard();
    }

  }

  get resetErrors(): Partial<Record<ResetField, string>> {

    const errors: Partial<Record<ResetField, string>> = {};

    const id = this.resetStudentId.trim();

    if (!id) errors.studentId = 'Enter your Student ID Number.';

    if (!this.resetCurrentPassword) {
      errors.currentPassword = 'Enter your current password (your Student ID if you have not changed it yet).';
    }

    const p = this.resetNewPassword;

    if (!p) {
      errors.newPassword = 'Enter a new password.';
    } else if (p.length < 8) {
      errors.newPassword = 'Password must be at least 8 characters.';
    } else if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) {
      errors.newPassword = 'Password must include at least one letter and one number.';
    } else if (/\s/.test(p)) {
      errors.newPassword = 'Password cannot contain spaces.';
    } else if (id && p === id) {
      errors.newPassword = 'New password cannot be your Student ID.';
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

  submitReset() {

    if (this.resetSubmitting) return;

    this.resetSubmitted = true;

    if (Object.keys(this.resetErrors).length) return;

    this.resetSubmitting = true;

    const id = this.resetStudentId.trim();
    const firstLogin = this.resetMode === 'firstLogin';

    this.authService.changePassword(id, this.resetCurrentPassword, this.resetNewPassword, firstLogin)

    .then(() => this.zone.run(() => {

      this.resetSubmitting = false;
      this.showReset = false;

      if (firstLogin) {
        this.goToDashboard({ passwordUpdated: true });
        return;
      }

      this.username = id;
      this.password = '';

      this.popup('Password updated. Log in with your new password.', 'success');

    }))

    .catch((error) => this.zone.run(() => {

      console.log(error);

      this.resetSubmitting = false;

      if (error.message === 'Username not found') {
        this.popup('No student account found with this ID.', 'error');
      } else if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password') {
        this.popup('Student ID or current password is incorrect.', 'error');
      } else if (error.code === 'auth/too-many-requests') {
        this.popup('Too many attempts. Please try again later.', 'error');
      } else if (error.code === 'auth/weak-password') {
        this.popup('New password is too weak.', 'error');
      } else if (error.code === 'auth/network-request-failed') {
        this.popup('Network error. Check your connection and try again.', 'error');
      } else {
        this.popup('Failed to update password. Please try again.', 'error');
      }

    }));

  }

  // The student is already signed in at this point. Wait for Firebase to
  // confirm the session (it can briefly report no user right after sign-in),
  // then open the dashboard. If the router refuses the navigation, fall back
  // to a full page load; the persisted session survives it.
  private async goToDashboard(state?: Record<string, unknown>) {

    const user = await this.authService.waitForUser();

    if (!user) {
      console.warn('[login] No signed-in user after sign-in; staying on login page.');
      this.zone.run(() => this.popup('Your session expired. Please log in again.', 'error'));
      return;
    }

    const navigated = await this.zone.run(() =>
      this.router.navigate(['/resident-dashboard'], { state })
    ).catch((error) => {
      console.error('[login] Navigation to dashboard failed:', error);
      return false;
    });

    if (!navigated && this.router.url.startsWith('/login')) {
      console.warn('[login] Router did not open the dashboard; reloading into it.');
      window.location.assign('/resident-dashboard');
    }

  }

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.showReset) this.closeReset();
    else if (this.showForgot) this.closeForgot();
  }

  // ================= POPUP =================

  popup(msg: string, type: string) {

    this.message = msg;
    this.type = type;
    this.showPopup = true;

    if (this.popupTimer) clearTimeout(this.popupTimer);

    this.popupTimer = setTimeout(() => {
      this.showPopup = false;
    }, 2600);

  }

  closePopup() {
    this.showPopup = false;
  }

}
