import 'zone.js';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { appConfig } from '../../../app.config';

import { TeacherLogin } from './collector-login';

describe('TeacherLogin', () => {
  let component: TeacherLogin;
  let fixture: ComponentFixture<TeacherLogin>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TeacherLogin],
      // Same Firebase, router and zone setup as the running app.
      providers: [...appConfig.providers],
    }).compileComponents();

    fixture = TestBed.createComponent(TeacherLogin);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
