import { Routes } from '@angular/router';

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

  {
    path: 'signup',
    loadComponent: () =>
      import('./features/auth/signup/signup')
        .then(m => m.Signup)
  },

  {
    path: 'admin-login',
    loadComponent: () =>
      import('./features/auth/admin-login/admin-login')
        .then(m => m.AdminLogin)
  },

  {
    path: 'collector-login',
    loadComponent: () =>
      import('./features/auth/collector-login/collector-login')
        .then(m => m.CollectorLogin)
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

  {
    path: 'report',
    loadComponent: () =>
      import('./features/user/report/report')
        .then(m => m.Report)
  },

  {
    path: 'guide',
    loadComponent: () =>
      import('./features/user/guide/guide')
        .then(m => m.Guide)
  },

  {
    path: 'schedule',
    loadComponent: () =>
      import('./features/user/schedule/schedule')
        .then(m => m.schedule)
  },

  // ================= ADMIN =================

  {
    path: 'admin-dashboard',
    loadComponent: () =>
      import('./features/admin/admin-dashboard/admin-dashboard')
        .then(m => m.AdminDashboard)
  },

  {
    path: 'admin-profile',
    loadComponent: () =>
      import('./features/admin/admin-profile/admin-profile')
        .then(m => m.AdminProfile)
  },

  {
    path: 'admin-residents',
    loadComponent: () =>
      import('./features/admin/admin-residents/admin-residents')
        .then(m => m.AdminResidents)
  },

  {
    path: 'admin-reports',
    loadComponent: () =>
      import('./features/admin/admin-reports/admin-reports')
        .then(m => m.AdminReports)
  },

  {
    path: 'admin-schedule',
    loadComponent: () =>
      import('./features/admin/admin-schedule/admin-schedule')
        .then(m => m.AdminSchedule)
  },

  {
    path: 'admin-announcements',
    loadComponent: () =>
      import('./features/admin/admin-announcements/admin-announcements')
        .then(m => m.AdminAnnouncements)
  },

  {
    path: 'admin-collectors',
    loadComponent: () =>
      import('./features/admin/admin-collectors/admin-collectors')
        .then(m => m.AdminCollectors)
  },

  {
    path: 'admin-settings',
    loadComponent: () =>
      import('./features/admin/admin-settings/admin-settings')
        .then(m => m.AdminSettings)
  },

  // ================= COLLECTOR =================

  {
    path: 'collector-dashboard',
    loadComponent: () =>
      import('./features/collector/dashboard/collector-dashboard')
        .then(m => m.CollectorDashboard)
  },

  {
    path: 'tasks',
    loadComponent: () =>
      import('./features/collector/tasks/tasks')
        .then(m => m.CollectorTasks)
  },


  // ================= 404 =================

  {
    path: '**',
    redirectTo: ''
  }

];