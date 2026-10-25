import 'zone.js';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { appConfig } from '../../../app.config';

import { ResidentDashboard } from './resident-dashboard';

describe('Dashboard', () => {
  let component: ResidentDashboard;
  let fixture: ComponentFixture<ResidentDashboard>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ResidentDashboard],
      // Same Firebase, router and zone setup as the running app.
      providers: [...appConfig.providers],
    }).compileComponents();

    fixture = TestBed.createComponent(ResidentDashboard);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
