import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../../services/auth.service';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './signup.html',
  styleUrls: ['./signup.css']
})
export class Signup {

  fullName = '';
  email = '';
 username = '';
  password = '';
  zone = '';
  gender = '';

  error = false;

  showPopup = false;
  popupMessage = '';
  popupType = '';

  constructor(
    private authService: AuthService,
    private router: Router
  ) {}

  signup() {

    this.error =
      !this.fullName ||
      !this.email ||
      !this.username ||
      !this.password ||
      !this.zone ||
      !this.gender;

    if (this.error) {
      this.showCustomPopup(
        'Please complete all required fields.',
        'error'
      );
      return;
    }

    this.authService.signupResident(this.email, this.password, {
      fullName: this.fullName,
      username: this.username,
      zone: this.zone,
      gender: this.gender
    })

    .then(() => {

      this.showCustomPopup(
        'Account created successfully. You can now login.',
        'success'
      );

      setTimeout(() => {
        this.router.navigate(['/login']);
      }, 1600);

    })

    .catch((error) => {

      console.log(error);

      if (error.code === 'auth/email-already-in-use') {

        this.showCustomPopup(
          'This Gmail is already connected to another account.',
          'error'
        );

      }

      else if (error.code === 'auth/weak-password') {

        this.showCustomPopup(
          'Password must be at least 6 characters.',
          'error'
        );

      }

      else if (error.code === 'auth/invalid-email') {

        this.showCustomPopup(
          'Invalid Gmail format.',
          'error'
        );

      }

      else {

        this.showCustomPopup(
          'Failed to create account.',
          'error'
        );

      }

    });

  }

  showCustomPopup(message: string, type: string) {

    this.popupMessage = message;
    this.popupType = type;
    this.showPopup = true;

    setTimeout(() => {
      this.showPopup = false;
    }, 2600);

  }

  closePopup() {
    this.showPopup = false;
  }

  goLogin() {
    this.router.navigate(['/login']);
  }

}