import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CollectorLogin } from './collector-login';

describe('CollectorLogin', () => {
  let component: CollectorLogin;
  let fixture: ComponentFixture<CollectorLogin>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CollectorLogin],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectorLogin);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
