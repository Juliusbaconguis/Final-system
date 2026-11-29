import { Routes } from '@angular/router';

import { adminGuard } from './guards/admin.guard';

export const routes: Routes = [

  // ================= AUTH =================

  {
    path: '',
    loadComponent: () =>
      import('./features/auth/role-select/role-select')
        .then(m => m.RoleSelect)
  },

  {
    path: 'login',
    loadComponent: () =>
      import('./features/auth/login/login')
        .then(m => m.Login)
  },

  // Opened from the password-reset email (Firebase action link).
  {
    path: 'reset-password',
    loadComponent: () =>
      import('./features/auth/reset-password/reset-password')
        .then(m => m.ResetPassword)
  },

  // Opened from the new-teacher email (Firebase sign-in link): shows the
  // teacher's username, password and assigned subjects.
  {
    path: 'teacher-account',
    loadComponent: () =>
      import('./features/auth/teacher-account/teacher-account')
        .then(m => m.TeacherAccount)
  },

  {
    path: 'admin-login',
    loadComponent: () =>
      import('./features/auth/admin-login/admin-login')
        .then(m => m.AdminLogin)
  },

  {
    path: 'teacher-login',
    loadComponent: () =>
      import('./features/auth/collector-login/collector-login')
        .then(m => m.TeacherLogin)
  },

  // Old URL, still used by the role-select page's Teacher button.
  {
    path: 'collector-login',
    loadComponent: () =>
      import('./features/auth/collector-login/collector-login')
        .then(m => m.TeacherLogin)
  },

  // ================= RESIDENT =================

  {
    path: 'resident-dashboard',
    loadComponent: () =>
      import('./features/user/dashboard/resident-dashboard')
        .then(m => m.ResidentDashboard)
  },

  {
    path: 'profile',
    loadComponent: () =>
      import('./features/user/profile/profile')
        .then(m => m.Profile)
  },

  // ================= ADMIN =================

  {
    path: 'admin-dashboard',
    canActivate: [adminGuard],
    loadComponent: () =>
      import('./features/admin/admin-console/admin-console')
        .then(m => m.AdminConsole)
  },

  // ================= TEACHER =================

  {
    path: 'teacher-dashboard',
    loadComponent: () =>
      import('./features/teacher/dashboard/teacher-dashboard')
        .then(m => m.TeacherDashboard)
  },

  // ================= 404 =================

  {
    path: '**',
    redirectTo: ''
  }

];