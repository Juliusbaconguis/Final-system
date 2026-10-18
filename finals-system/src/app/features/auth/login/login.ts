import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../../services/auth.service';

@Component({
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './login.html',
  styleUrls: ['./login.css']
})
export class Login {

  username = '';
  password = '';

  forgotEmail = '';
  showForgot = false;

  foundAccount: any = null;

  errorUsername = false;
  errorPassword = false;

  showPopup = false;
  message = '';
  type = '';

  constructor(
    private authService: AuthService,
    private router: Router
  ) {}

  login() {

    this.errorUsername = !this.username;
    this.errorPassword = !this.password;

    if (this.errorUsername || this.errorPassword) {

      this.popup(
        'Please fill in all fields',
        'error'
      );

      return;
    }

    this.authService.login(this.username, this.password)

    .then(() => {

      this.popup(
        'Login Successful',
        'success'
      );

      setTimeout(() => {
        this.router.navigate(['/resident-dashboard']);
      }, 1200);

    })

    .catch((error) => {

      console.log(error);

      if (error.message === 'Username not found') {

        this.popup(
          'Username not found',
          'error'
        );

      }

      else {

        this.popup(
          'Wrong username or password',
          'error'
        );

      }

    });

  }

  checkAccount() {

    if (!this.forgotEmail) {

      this.popup(
        'Enter your Gmail first',
        'error'
      );

      return;
    }

    this.authService.findUserByEmail(this.forgotEmail)

    .then((account) => {

      if (!account) {

        this.foundAccount = null;

        this.popup(
          'No account found with this Gmail',
          'error'
        );

        return;
      }

      this.foundAccount = account;

    })

    .catch((error) => {

      console.log(error);

      this.popup(
        'Failed to check account',
        'error'
      );

    });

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

    .then(() => {

      this.showForgot = false;
      this.foundAccount = null;
      this.forgotEmail = '';

      this.popup(
        'Password reset link sent to Gmail',
        'success'
      );

    })

    .catch((error) => {

      console.log(error);

      this.popup(
        'Failed to send reset link',
        'error'
      );

    });

  }

  closeForgot() {
    this.showForgot = false;
    this.foundAccount = null;
    this.forgotEmail = '';
  }

  popup(msg: string, type: string) {

    this.message = msg;
    this.type = type;
    this.showPopup = true;

    setTimeout(() => {
      this.showPopup = false;
    }, 2400);

  }

  closePopup() {
    this.showPopup = false;
  }

  goSignup() {
    this.router.navigate(['/signup']);
  }

}