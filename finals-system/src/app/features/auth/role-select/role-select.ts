import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { CommonModule } from '@angular/common';

@Component({
  standalone: true,
  imports: [CommonModule],
  templateUrl: './role-select.html',
  styleUrls: ['./role-select.css']
})
export class RoleSelect {

  constructor(private router: Router) {}

  goAdmin() {
    this.router.navigate(['/admin-login']);
  }

  goCollector() {
    this.router.navigate(['/collector-login']);
  }

  goResident() {
    this.router.navigate(['/login']);
  }
}