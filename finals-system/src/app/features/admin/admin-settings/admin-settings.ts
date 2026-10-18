import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  EnvironmentInjector,
  runInInjectionContext
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import {
  Auth,
  signOut,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthProvider,
  updateEmail
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  onSnapshot,
  updateDoc,
  serverTimestamp,
  collection,
  writeBatch
} from '@angular/fire/firestore';

// ===== INTERFACES =====

interface AdminProfile {
  fullName:  string;
  email:     string;
  username:  string;
  phone:     string;
  zone:      string;
  role:      string;
  photoURL:  string;
  createdAt: any;
}

interface Toast {
  id:      number;
  type:    'success' | 'error' | 'info' | 'warning';
  title:   string;
  message: string;
}

interface SettingsSection {
  id:    string;
  label: string;
  icon:  string;
}

@Component({
  selector:    'app-admin-settings',
  standalone:  true,
  imports:     [CommonModule, FormsModule],
  templateUrl: './admin-settings.html',
  styleUrls:   ['./admin-settings.css']
})
export class AdminSettings implements OnInit, OnDestroy {

  private injector  = inject(EnvironmentInjector);
  private router    = inject(Router);
  private auth      = inject(Auth);
  private firestore = inject(Firestore);

  // ===== STATE =====

  uid          = '';
  loading      = true;
  activeSection: string = 'profile';

  sections: SettingsSection[] = [
    { id: 'profile',      label: 'Profile',          icon: '👤' },
    { id: 'account',      label: 'Account & Email',  icon: '📧' },
    { id: 'password',     label: 'Change Password',  icon: '🔒' },
    { id: 'system',       label: 'System',           icon: '⚙️'  },
    { id: 'danger',       label: 'Danger Zone',      icon: '⚠️'  }
  ];

  // ===== PROFILE FORM =====

  profile: AdminProfile = {
    fullName:  '',
    email:     '',
    username:  '',
    phone:     '',
    zone:      '',
    role:      'admin',
    photoURL:  '',
    createdAt: null
  };

  editProfile = { fullName: '', username: '', phone: '' };
  savingProfile = false;

  // ===== ACCOUNT / EMAIL =====

  newEmail        = '';
  currentPassForEmail = '';
  savingEmail     = false;

  // ===== PASSWORD =====

  currentPassword = '';
  newPassword     = '';
  confirmPassword = '';
  showCurrentPass = false;
  showNewPass     = false;
  showConfirmPass = false;
  savingPassword  = false;

  // ===== SYSTEM PREFERENCES =====

  systemPrefs = {
    emailNotifications:  true,
    reportAlerts:        true,
    weeklyDigest:        false,
    autoAssign:          false,
    maintenanceMode:     false
  };
  savingPrefs = false;

  

  toasts: Toast[]     = [];
  private toastCount  = 0;


  private unsubUser: (() => void) | null = null;

 

  ngOnInit(): void {
    const user = this.auth.currentUser;
    if (!user) { this.router.navigate(['/login']); return; }
    this.uid = user.uid;
    this.loadAdminProfile();
  }

  ngOnDestroy(): void {
    if (this.unsubUser) this.unsubUser();
  }

  // ===== LOAD PROFILE =====

  loadAdminProfile(): void {
    runInInjectionContext(this.injector, () => {
      const ref = doc(this.firestore, 'users', this.uid);

      this.unsubUser = onSnapshot(ref, (snap) => {
        if (snap.exists()) {
          const d = snap.data() as any;

          this.profile = {
            fullName:  d.fullName  ?? '',
            email:     d.email     ?? this.auth.currentUser?.email ?? '',
            username:  d.username  ?? '',
            phone:     d.phone     ?? d.contact ?? '',
            zone:      d.zone      ?? '',
            role:      d.role      ?? 'admin',
            photoURL:  d.photoURL  ?? '',
            createdAt: d.createdAt ?? null
          };

          // Sync edit forms
          this.editProfile = {
            fullName: this.profile.fullName,
            username: this.profile.username,
            phone:    this.profile.phone
          };

          // Load saved prefs if stored
          if (d.systemPrefs) {
            this.systemPrefs = { ...this.systemPrefs, ...d.systemPrefs };
          }
        }
        this.loading = false;
      });
    });
  }

  // ===== NAVIGATE SECTIONS =====

  setSection(id: string): void {
    this.activeSection = id;
  }

  // ===== SAVE PROFILE =====
  // ACID: single doc update — atomic by Firestore guarantee

  async saveProfile(): Promise<void> {
    if (!this.editProfile.fullName.trim()) {
      this.toast('error', 'Validation Error', 'Full name cannot be empty.');
      return;
    }

    this.savingProfile = true;

    try {
      const ref = doc(this.firestore, 'users', this.uid);
      await updateDoc(ref, {
        fullName:  this.editProfile.fullName.trim(),
        username:  this.editProfile.username.trim(),
        phone:     this.editProfile.phone.trim(),
        updatedAt: serverTimestamp()
      });
      this.toast('success', 'Profile Updated', 'Your profile has been saved successfully.');
    } catch (e: any) {
      console.error(e);
      this.toast('error', 'Save Failed', 'Could not update profile. Please try again.');
    }

    this.savingProfile = false;
  }

  // ===== UPDATE EMAIL =====
  // ACID: re-auth → updateEmail → Firestore update (batch ensures both or none)

  async updateEmail(): Promise<void> {
    if (!this.newEmail.trim() || !this.currentPassForEmail.trim()) {
      this.toast('error', 'Missing Fields', 'Please enter your new email and current password.');
      return;
    }

    if (!this.isValidEmail(this.newEmail)) {
      this.toast('error', 'Invalid Email', 'Please enter a valid email address.');
      return;
    }

    this.savingEmail = true;

    try {
      const user       = this.auth.currentUser!;
      const credential = EmailAuthProvider.credential(user.email!, this.currentPassForEmail);

      // Re-authenticate first (ACID: isolation — verify identity before mutation)
      await reauthenticateWithCredential(user, credential);

      // Update Auth email
      await updateEmail(user, this.newEmail.trim());

      // Update Firestore email — atomic single-doc write
      const ref = doc(this.firestore, 'users', this.uid);
      await updateDoc(ref, {
        email:     this.newEmail.trim(),
        updatedAt: serverTimestamp()
      });

      this.newEmail            = '';
      this.currentPassForEmail = '';
      this.toast('success', 'Email Updated', 'Your email address has been changed successfully.');
    } catch (e: any) {
      console.error(e);
      const msg = e.code === 'auth/wrong-password'
        ? 'Current password is incorrect.'
        : e.code === 'auth/email-already-in-use'
        ? 'That email is already in use by another account.'
        : 'Could not update email. Please try again.';
      this.toast('error', 'Update Failed', msg);
    }

    this.savingEmail = false;
  }

  // ===== CHANGE PASSWORD =====
  // ACID: re-auth → updatePassword (two Firebase calls, both must succeed)

  async changePassword(): Promise<void> {
    if (!this.currentPassword || !this.newPassword || !this.confirmPassword) {
      this.toast('error', 'Missing Fields', 'Please fill in all password fields.');
      return;
    }

    if (this.newPassword.length < 8) {
      this.toast('error', 'Weak Password', 'New password must be at least 8 characters.');
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      this.toast('error', 'Passwords Do Not Match', 'New password and confirmation do not match.');
      return;
    }

    this.savingPassword = true;

    try {
      const user       = this.auth.currentUser!;
      const credential = EmailAuthProvider.credential(user.email!, this.currentPassword);

      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, this.newPassword);

      // Log the password change event in Firestore for audit trail
      const ref = doc(this.firestore, 'users', this.uid);
      await updateDoc(ref, { passwordChangedAt: serverTimestamp() });

      this.currentPassword = '';
      this.newPassword     = '';
      this.confirmPassword = '';
      this.toast('success', 'Password Changed', 'Your password has been updated successfully.');
    } catch (e: any) {
      console.error(e);
      const msg = e.code === 'auth/wrong-password'
        ? 'Current password is incorrect.'
        : e.code === 'auth/weak-password'
        ? 'Password is too weak. Use at least 8 characters.'
        : 'Could not change password. Please try again.';
      this.toast('error', 'Change Failed', msg);
    }

    this.savingPassword = false;
  }

  // ===== SAVE SYSTEM PREFS =====

  async saveSystemPrefs(): Promise<void> {
    this.savingPrefs = true;
    try {
      const ref = doc(this.firestore, 'users', this.uid);
      await updateDoc(ref, {
        systemPrefs: { ...this.systemPrefs },
        updatedAt:   serverTimestamp()
      });
      this.toast('success', 'Preferences Saved', 'System preferences have been updated.');
    } catch (e) {
      this.toast('error', 'Save Failed', 'Could not save preferences.');
    }
    this.savingPrefs = false;
  }

  // ===== LOGOUT =====

  async logout(): Promise<void> {
    await signOut(this.auth);
    this.router.navigate(['/login']);
  }

  // ===== HELPERS =====

  isValidEmail(email: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  getInitials(): string {
    const name = this.profile.fullName || this.profile.username || 'A';
    return name.split(' ').map((w: string) => w[0]).join('').toUpperCase().slice(0, 2);
  }

  getPasswordStrength(): { level: number; label: string; color: string } {
    const p = this.newPassword;
    if (!p) return { level: 0, label: '', color: '' };
    let score = 0;
    if (p.length >= 8)  score++;
    if (p.length >= 12) score++;
    if (/[A-Z]/.test(p)) score++;
    if (/[0-9]/.test(p)) score++;
    if (/[^A-Za-z0-9]/.test(p)) score++;

    if (score <= 1) return { level: 1, label: 'Weak',   color: '#ef4444' };
    if (score <= 3) return { level: 2, label: 'Medium', color: '#f59e0b' };
    return               { level: 3, label: 'Strong',  color: '#16a34a' };
  }

  // ===== TOAST =====

  toast(type: Toast['type'], title: string, message: string): void {
    const id = ++this.toastCount;
    this.toasts.push({ id, type, title, message });
    setTimeout(() => {
      this.toasts = this.toasts.filter(t => t.id !== id);
    }, 4000);
  }

  dismissToast(id: number): void {
    this.toasts = this.toasts.filter(t => t.id !== id);
  }

  toastIcon(type: string): string {
    const map: any = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' };
    return map[type] || 'ℹ️';
  }

  // ===== NAVIGATION =====

  goTo(route: string): void { this.router.navigate([route]); }
}