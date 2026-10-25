import { inject } from '@angular/core';
import { CanActivateFn, RedirectCommand, Router } from '@angular/router';

import { AuthService } from '../services/auth.service';

// Admin-only routes: the signed-in account must have role 'admin' on its
// users/{uid} record. Teachers, students and signed-out visitors are sent to
// the Admin Login page instead.
export const adminGuard: CanActivateFn = async () => {

  const authService = inject(AuthService);
  const router = inject(Router);

  const toLogin = (denied: boolean) =>
    new RedirectCommand(router.parseUrl('/admin-login'), { state: { denied } });

  const user = await authService.waitForUser();

  if (!user) return toLogin(false);

  try {
    return (await authService.isAdmin(user.uid)) ? true : toLogin(true);
  } catch (error) {
    console.error('ADMIN GUARD ERROR:', error);
    return toLogin(true);
  }

};
