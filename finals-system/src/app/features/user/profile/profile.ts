import { Component, OnInit, OnDestroy, NgZone, inject, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import {
  Auth,
  updateEmail,
  updatePassword
} from '@angular/fire/auth';

import {
  Firestore,
  doc,
  onSnapshot,
  updateDoc
} from '@angular/fire/firestore';

import { AuthService } from '../../../services/auth.service';

// Photos are stored inline on the users/{uid} record, which Firestore caps at 1 MB.
const MAX_PHOTO_BYTES = 700 * 1024;

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './profile.html',
  styleUrls: ['./profile.css']
})
export class Profile implements OnInit, OnDestroy {

  private injector = inject(EnvironmentInjector);
  private zone = inject(NgZone);
  private authService = inject(AuthService);
  private unsubscribeProfile: (() => void) | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  fullName = '';
  username = '';
  studentId = '';
  email = '';
  gender = '';
  photoURL = '';
  uid = '';

  // True while a confirmed action is waiting for Firebase.
  saving = false;

  showProfileViewModal = false;
  showPhotoModal = false;
  showAvatarModal = false;
  showEmailModal = false;
  showPasswordModal = false;
  showConfirmModal = false;

  selectedPhoto: string | null = null;
  selectedAvatar: string | null = null;

  newEmail = '';
  newPassword = '';
  confirmPassword = '';

  confirmTitle = '';
  confirmMessage = '';
  confirmType = '';

  showToast = false;
  toastMessage = '';
  toastType = 'success';

  avatarChoices = [
    '😀', '😎', '😊', '🤓',
    '🙂', '😄', '🧑', '👩',
    '👨', '🧑‍💼', '🧑‍🎓', '🧑‍🔧'
  ];

  constructor(
    private router: Router,
    private auth: Auth,
    private firestore: Firestore
  ) {}

  ngOnInit() {
    this.loadProfile();
  }

  async loadProfile() {
    const user = await this.authService.waitForUser();

    if (!user) {
      this.zone.run(() => this.router.navigate(['/login']));
      return;
    }

    this.uid = user.uid;

    this.unsubscribeProfile = runInInjectionContext(this.injector, () => {
      const userRef = doc(this.firestore, 'users', user.uid);

      return onSnapshot(userRef, (snap) => {
        if (snap.exists()) {
          const data: any = snap.data();

          this.fullName = data.fullName || '';
          this.username = data.username || '';
          this.studentId = data.studentId || data.username || '';
          this.email = data.email || user.email || '';
          this.gender = data.gender || '';
          this.photoURL = data.photoURL || '';
        }
      });
    });
  }

  ngOnDestroy() {
    this.unsubscribeProfile?.();
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }

  isImageProfile() {
    return this.photoURL.startsWith('data:image') ||
           this.photoURL.startsWith('http');
  }

  openProfileView() {
    this.showProfileViewModal = true;
  }

  closeProfileView() {
    this.showProfileViewModal = false;
  }

  openPhotoModal() {
    this.showPhotoModal = true;
  }

  closePhotoModal() {
    this.showPhotoModal = false;
    this.selectedPhoto = null;
  }

  selectPhoto(event: any) {
    const file = event.target.files[0];

    if (!file) return;

    if (!file.type.startsWith('image/')) {
      event.target.value = '';
      this.toast('Please choose an image file (JPG, PNG, etc.)', 'error');
      return;
    }

    if (file.size > MAX_PHOTO_BYTES) {
      event.target.value = '';
      this.toast(`Photo is too large. Please use an image under ${Math.round(MAX_PHOTO_BYTES / 1024)} KB.`, 'error');
      return;
    }

    const reader = new FileReader();

    reader.onload = () => {
      this.selectedPhoto = reader.result as string;
    };

    reader.readAsDataURL(file);
  }

  askUpdatePhoto() {
    if (!this.selectedPhoto) {
      this.toast('Please select a photo first', 'error');
      return;
    }

    this.openConfirm(
      'Update Profile Photo?',
      'This photo will be saved to your account and dashboard.',
      'updatePhoto'
    );
  }

  async updatePhoto() {
    const user = this.auth.currentUser;

    if (!user || !this.selectedPhoto) {
      this.toast('Please select a photo first', 'error');
      return;
    }

    try {
      await this.saveUser(user.uid, {
        photoURL: this.selectedPhoto
      });

      this.closeConfirm();
      this.closePhotoModal();
      this.toast('Profile photo updated successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to update profile photo', 'error');
    }
  }

  openAvatarModal() {
    this.selectedAvatar = null;
    this.showAvatarModal = true;
  }

  closeAvatarModal() {
    this.showAvatarModal = false;
    this.selectedAvatar = null;
  }

  chooseAvatar(avatar: string) {
    this.selectedAvatar = avatar;
  }

  askSaveAvatar() {
    if (!this.selectedAvatar) {
      this.toast('Please choose an avatar first', 'error');
      return;
    }

    this.openConfirm(
      'Save Avatar?',
      'This avatar will be saved to your profile and dashboard.',
      'saveAvatar'
    );
  }

  async saveAvatar() {
    const user = this.auth.currentUser;

    if (!user || !this.selectedAvatar) {
      this.toast('Please choose an avatar first', 'error');
      return;
    }

    try {
      await this.saveUser(user.uid, {
        photoURL: this.selectedAvatar
      });

      this.closeConfirm();
      this.closeAvatarModal();
      this.toast('Avatar saved successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to save avatar', 'error');
    }
  }

  askRemovePhoto() {
    this.openConfirm(
      'Remove Profile Photo?',
      'Your profile photo or avatar will be removed from your account.',
      'removePhoto'
    );
  }

  async removePhoto() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await this.saveUser(user.uid, {
        photoURL: ''
      });

      this.closeConfirm();
      this.closePhotoModal();
      this.closeAvatarModal();
      this.toast('Profile photo removed successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Failed to remove profile photo', 'error');
    }
  }

  openEmailModal() {
    this.newEmail = this.email;
    this.showEmailModal = true;
  }

  closeEmailModal() {
    this.showEmailModal = false;
    this.newEmail = '';
  }

  askChangeEmail() {
    if (!this.newEmail) {
      this.toast('Enter new Gmail', 'error');
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.newEmail.trim())) {
      this.toast('Enter a valid email address', 'error');
      return;
    }

    this.openConfirm(
      'Change Gmail?',
      'Your Gmail will update in Firebase Authentication and Firestore.',
      'changeEmail'
    );
  }

  async changeEmail() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await updateEmail(user, this.newEmail);

      await this.saveUser(user.uid, {
        email: this.newEmail
      });

      this.closeConfirm();
      this.closeEmailModal();
      this.toast('Gmail updated successfully', 'success');

    } catch (error: any) {
      console.log(error);
      this.closeConfirm();

      if (error.code === 'auth/requires-recent-login') {
        this.toast('Please logout and login again before changing Gmail', 'error');
      } else {
        this.toast('Failed to update Gmail', 'error');
      }
    }
  }

  openPasswordModal() {
    this.newPassword = '';
    this.confirmPassword = '';
    this.showPasswordModal = true;
  }

  closePasswordModal() {
    this.showPasswordModal = false;
    this.newPassword = '';
    this.confirmPassword = '';
  }

  askChangePassword() {
    if (!this.newPassword || !this.confirmPassword) {
      this.toast('Fill all password fields', 'error');
      return;
    }

    if (this.newPassword !== this.confirmPassword) {
      this.toast('Password does not match', 'error');
      return;
    }

    if (this.newPassword.length < 6) {
      this.toast('Password must be at least 6 characters', 'error');
      return;
    }

    this.openConfirm(
      'Change Password?',
      'Your password will be changed immediately.',
      'changePassword'
    );
  }

  async changePassword() {
    const user = this.auth.currentUser;

    if (!user) return;

    try {
      await updatePassword(user, this.newPassword);

      this.closeConfirm();
      this.closePasswordModal();
      this.toast('Password updated successfully', 'success');

    } catch (error) {
      console.log(error);
      this.closeConfirm();
      this.toast('Please logout and login again before changing password', 'error');
    }
  }

  private saveUser(uid: string, data: Record<string, any>) {
    return runInInjectionContext(this.injector, () => updateDoc(doc(this.firestore, 'users', uid), data));
  }

  openConfirm(title: string, message: string, type: string) {
    this.confirmTitle = title;
    this.confirmMessage = message;
    this.confirmType = type;
    this.showConfirmModal = true;
  }

  // Runs the confirmed action; the success toast appears only after Firebase confirms it.
  async runConfirm() {
    if (this.saving) return;
    this.saving = true;
    try {
      if (this.confirmType === 'updatePhoto') await this.updatePhoto();
      if (this.confirmType === 'saveAvatar') await this.saveAvatar();
      if (this.confirmType === 'removePhoto') await this.removePhoto();
      if (this.confirmType === 'changeEmail') await this.changeEmail();
      if (this.confirmType === 'changePassword') await this.changePassword();
    } finally {
      this.zone.run(() => (this.saving = false));
    }
  }

  closeConfirm() {
    this.showConfirmModal = false;
    this.confirmTitle = '';
    this.confirmMessage = '';
    this.confirmType = '';
  }

  goHome() {
    this.router.navigate(['/resident-dashboard']);
  }

  // Firebase promises resolve outside Angular's zone; running the update inside
  // it makes the toast (and any modal closed just before) actually render.
  toast(message: string, type: string) {
    this.zone.run(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;

      if (this.toastTimer) clearTimeout(this.toastTimer);

      this.toastTimer = setTimeout(() => {
        this.showToast = false;
      }, 3200);
    });
  }

  closeToast() {
    this.showToast = false;
  }
}