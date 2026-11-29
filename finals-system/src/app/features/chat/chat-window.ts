import {
  AfterViewChecked,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  ViewChild
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { ChatDoc, ChatMessage, ChatSender, chatHandler } from '../../shared/chat';

// One conversation thread, shared by the student, teacher and admin dashboards.
@Component({
  selector: 'app-chat-window',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="cw">

      <header class="cw-head" *ngIf="chat">
        <div>
          <span class="cw-eyebrow">💬 Chat Support</span>
          <strong>{{ title }}</strong>
          <small>{{ subtitle }}</small>
        </div>
        <div class="cw-head-right">
          <button type="button" class="cw-tapin-btn" *ngIf="showTapIn && !tapInOpen" (click)="tapInOpen = true" [disabled]="sending"
                  title="Ask an administrator to step in. Messaging pauses until they join.">🚨 Tap-In Admin</button>
          <span class="cw-status" [ngClass]="handler" [class.waiting]="chat.tapIn === 'requested'">{{ statusLabel }}</span>
        </div>
      </header>
      <div class="cw-tapin-form" *ngIf="chat && tapInOpen">
        <strong>Request administrator Tap-In?</strong>
        <small>Use this only when you and the {{ role === 'student' ? 'teacher' : 'student' }} can't resolve the issue. Direct messaging and the assistant pause until an administrator joins. To just notify an administrator without pausing, type &#64;Admin in a message instead.</small>
        <textarea rows="2" maxlength="300" [(ngModel)]="tapInReason" name="tapInReason" placeholder="Reason (optional)"></textarea>
        <div class="cw-tapin-actions">
          <button type="button" class="ghost" (click)="tapInOpen = false; tapInReason = ''">Cancel</button>
          <button type="button" class="primary" (click)="confirmTapIn()" [disabled]="sending">Request Tap-In</button>
        </div>
      </div>
      <div class="cw-banner" *ngIf="chat && chat.tapIn" [class.waiting]="chat.tapIn === 'requested'">
        <ng-container *ngIf="chat.tapIn === 'requested'">🚨 Tap-In requested by {{ chat.tapInByName || 'a participant' }} — waiting for an administrator. Messaging is paused.</ng-container>
        <ng-container *ngIf="chat.tapIn === 'active'">🛡️ Administrator intervention by {{ chat.adminName || 'an administrator' }} ·
          Student {{ chat.mutedStudent ? 'muted' : 'can reply' }} · Teacher {{ chat.mutedTeacher ? 'muted' : 'can reply' }}</ng-container>
      </div>

      <div class="cw-body" #body>
        <div class="cw-empty" *ngIf="!messages.length">{{ emptyNote }}</div>

        <ng-container *ngFor="let m of messages; let last = last; let i = index">
          <div class="cw-day" *ngIf="showDay(i)">{{ m.createdAt ? (m.createdAt | date:'EEEE, MMM d') : 'Today' }}</div>

          <div class="cw-msg" [ngClass]="m.sender" [class.mine]="isMine(m.sender)">
            <span class="cw-name" *ngIf="!isMine(m.sender)">
              {{ m.sender === 'bot' ? '🤖 ' : m.sender === 'teacher' ? '👩‍🏫 ' : m.sender === 'admin' ? '🛡️ ' : '🎓 ' }}{{ m.senderName }}
            </span>
            <div class="cw-bubble">{{ m.text }}</div>
            <span class="cw-time">{{ m.createdAt ? (m.createdAt | date:'h:mm a') : 'Sending…' }}</span>

            <div class="cw-chips" *ngIf="last && m.sender === 'bot' && m.chips.length && role === 'student' && !readonly && handler === 'bot'">
              <button type="button" *ngFor="let c of m.chips" (click)="emit(c)" [disabled]="sending">{{ c }}</button>
            </div>
          </div>
        </ng-container>
      </div>

      <form class="cw-input" *ngIf="!readonly" (ngSubmit)="submit()">
        <textarea name="draft" rows="1" [(ngModel)]="draft" [placeholder]="placeholder" maxlength="1000"
                  (keydown.enter)="onEnter($event)" [disabled]="sending"></textarea>
        <button type="submit" [disabled]="sending || !draft.trim()" aria-label="Send">
          <span class="cw-spin" *ngIf="sending"></span>
          <svg *ngIf="!sending" viewBox="0 0 24 24"><path d="M2 21 23 12 2 3v7l15 2-15 2v7Z"/></svg>
        </button>
      </form>
      <p class="cw-hint" *ngIf="!readonly && mentionHint">Tip: type &#64;Admin to notify an administrator — the conversation continues as normal.</p>
      <p class="cw-readonly" *ngIf="readonly">{{ readonlyNote }}</p>

    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; min-height: 0; }
    .cw { display: flex; flex-direction: column; height: 100%; min-height: 420px; background: #fff; border: 1px solid #e3e8f0; border-radius: 18px; overflow: hidden; font-family: 'Inter', 'Segoe UI', system-ui, sans-serif; }
    .cw-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 14px 18px; border-bottom: 1px solid #e3e8f0; background: #f8fafd; }
    .cw-eyebrow { display: block; font-size: 10.5px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: #2f45c2; margin-bottom: 2px; }
    .cw-head strong { display: block; font-size: 15px; color: #121833; }
    .cw-head small { font-size: 12px; color: #6b7593; }
    .cw-status { flex-shrink: 0; font-size: 11.5px; font-weight: 700; padding: 4px 10px; border-radius: 99px; background: #e9edff; color: #2f45c2; }
    .cw-status.teacher { background: #dcfce7; color: #15803d; }
    .cw-status.admin { background: #f3e8ff; color: #7e22ce; }
    .cw-body { flex: 1; overflow-y: auto; padding: 18px; display: flex; flex-direction: column; gap: 12px; background: #fbfcfe; }
    .cw-empty { margin: auto; color: #8a90ab; font-size: 13px; }
    .cw-day { align-self: center; font-size: 11px; font-weight: 700; color: #8a90ab; background: #eef1f7; padding: 3px 10px; border-radius: 99px; }
    .cw-msg { display: flex; flex-direction: column; align-items: flex-start; max-width: 78%; }
    .cw-msg.mine { align-self: flex-end; align-items: flex-end; }
    .cw-name { font-size: 11.5px; font-weight: 700; color: #4b5375; margin: 0 0 3px 4px; }
    .cw-bubble { padding: 10px 14px; border-radius: 16px 16px 16px 4px; background: #fff; border: 1px solid #e3e8f0; font-size: 14px; line-height: 1.5; color: #121833; white-space: pre-wrap; word-break: break-word; }
    .cw-msg.bot .cw-bubble { background: #f1f4ff; border-color: #dfe5ff; }
    .cw-msg.teacher:not(.mine) .cw-bubble { background: #ecfdf5; border-color: #bbf7d0; }
    .cw-msg.admin:not(.mine) .cw-bubble { background: #faf5ff; border-color: #e9d5ff; }
    .cw-msg.mine .cw-bubble { background: linear-gradient(135deg, #2f45c2, #1f2a6e); border-color: transparent; color: #fff; border-radius: 16px 16px 4px 16px; }
    .cw-time { font-size: 10.5px; color: #9aa1b9; margin: 3px 6px 0; }
    .cw-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .cw-chips button { border: 1.5px solid #c9d2ff; background: #fff; color: #2f45c2; font: inherit; font-size: 12.5px; font-weight: 600; padding: 6px 12px; border-radius: 99px; cursor: pointer; }
    .cw-chips button:hover:not(:disabled) { background: #e9edff; }
    .cw-input { display: flex; align-items: flex-end; gap: 10px; padding: 12px; border-top: 1px solid #e3e8f0; background: #fff; }
    .cw-input textarea { flex: 1; resize: none; max-height: 120px; padding: 11px 14px; border: 1px solid #e3e8f0; border-radius: 14px; font: inherit; font-size: 14px; outline: none; }
    .cw-input textarea:focus { border-color: #2f45c2; box-shadow: 0 0 0 3px rgba(47, 69, 194, 0.12); }
    .cw-input button { width: 44px; height: 44px; flex-shrink: 0; border: none; border-radius: 14px; background: linear-gradient(135deg, #2f45c2, #1f2a6e); color: #fff; display: grid; place-items: center; cursor: pointer; }
    .cw-input button:disabled { opacity: 0.45; cursor: default; }
    .cw-input svg { width: 20px; height: 20px; fill: currentColor; }
    .cw-spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.4); border-top-color: #fff; animation: cwspin 0.7s linear infinite; }
    @keyframes cwspin { to { transform: rotate(360deg); } }
    .cw-head-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .cw-tapin-btn { border: 1.5px solid #fecaca; background: #fff; color: #b91c1c; font: inherit; font-size: 12px; font-weight: 700; padding: 5px 10px; border-radius: 99px; cursor: pointer; }
    .cw-tapin-btn:hover:not(:disabled) { background: #fef2f2; }
    .cw-status.waiting { background: #fef3c7; color: #92400e; }
    .cw-tapin-form { display: flex; flex-direction: column; gap: 6px; padding: 12px 18px; border-bottom: 1px solid #fecaca; background: #fff7f7; }
    .cw-tapin-form strong { font-size: 13.5px; color: #991b1b; }
    .cw-tapin-form small { font-size: 12px; color: #6b7593; line-height: 1.45; }
    .cw-tapin-form textarea { resize: none; padding: 8px 10px; border: 1px solid #e3e8f0; border-radius: 10px; font: inherit; font-size: 13px; }
    .cw-tapin-actions { display: flex; justify-content: flex-end; gap: 8px; }
    .cw-tapin-actions button { font: inherit; font-size: 12.5px; font-weight: 700; padding: 6px 14px; border-radius: 10px; cursor: pointer; border: 1px solid #e3e8f0; background: #fff; color: #4b5375; }
    .cw-tapin-actions button.primary { background: #b91c1c; border-color: #b91c1c; color: #fff; }
    .cw-tapin-actions button:disabled { opacity: 0.5; cursor: default; }
    .cw-banner { padding: 8px 18px; font-size: 12.5px; font-weight: 600; background: #f3e8ff; color: #6b21a8; border-bottom: 1px solid #e9d5ff; }
    .cw-banner.waiting { background: #fef3c7; color: #92400e; border-bottom-color: #fde68a; }
    .cw-hint { margin: 0; padding: 0 14px 10px; font-size: 11.5px; color: #8a90ab; background: #fff; }
    .cw-readonly { margin: 0; padding: 12px 16px; border-top: 1px solid #e3e8f0; font-size: 12.5px; color: #6b7593; background: #f8fafd; }
    @media (max-width: 640px) { .cw-msg { max-width: 92%; } }
  `]
})
export class ChatWindow implements AfterViewChecked {

  @Input() chat: ChatDoc | null = null;
  @Input() messages: ChatMessage[] = [];
  @Input() role: 'student' | 'teacher' | 'admin' = 'student';
  @Input() sending = false;
  @Input() readonly = false;
  @Input() readonlyNote = '';
  @Input() title = '';
  @Input() subtitle = '';
  @Input() placeholder = 'Type a message…';
  @Input() botEnabled = true;
  @Input() emptyNote = 'Loading conversation…';

  // Tap-In button (student/teacher) and the @Admin tip under the input.
  @Input() showTapIn = false;
  @Input() mentionHint = false;
  @Output() send = new EventEmitter<string>();
  // Emits the optional reason when the participant confirms a Tap-In request.
  @Output() tapIn = new EventEmitter<string>();
  tapInOpen = false;
  tapInReason = '';

  @ViewChild('body') body?: ElementRef<HTMLDivElement>;

  draft = '';
  private lastCount = 0;

  get handler() {
    return this.chat ? chatHandler(this.chat, this.botEnabled) : 'bot';
  }

  get statusLabel(): string {
    const chat = this.chat;
    if (!chat) return '';
    if (chat.tapIn === 'requested') return 'Waiting for administrator';
    if (chat.tapIn === 'active') return 'Admin intervention · ' + (chat.adminName || 'Administrator');
    switch (this.handler) {
      case 'admin': return chat.handledBy === 'admin' ? 'With ' + (chat.adminName || 'Administrator') : 'Administrator (manual mode)';
      case 'teacher': return 'With ' + (chat.teacherName || 'teacher');
      default: return 'Automated assistant';
    }
  }

  isMine(sender: ChatSender): boolean {
    return sender === this.role;
  }

  showDay(i: number): boolean {
    const cur = this.messages[i]?.createdAt;
    const prev = this.messages[i - 1]?.createdAt;
    if (i === 0) return true;
    if (!cur || !prev) return false;
    return cur.toDateString() !== prev.toDateString();
  }

  confirmTapIn(): void {
    if (this.sending) return;
    this.tapIn.emit(this.tapInReason.trim());
    this.tapInOpen = false;
    this.tapInReason = '';
  }

  emit(text: string): void {
    if (!text.trim() || this.sending) return;
    this.send.emit(text.trim());
  }

  submit(): void {
    const text = this.draft.trim();
    if (!text || this.sending) return;
    this.draft = '';
    this.send.emit(text);
  }

  onEnter(event: Event): void {
    const e = event as KeyboardEvent;
    if (!e.shiftKey) {
      e.preventDefault();
      this.submit();
    }
  }

  // Keep the newest message in view.
  ngAfterViewChecked(): void {
    if (this.messages.length !== this.lastCount && this.body) {
      this.lastCount = this.messages.length;
      const el = this.body.nativeElement;
      el.scrollTop = el.scrollHeight;
    }
  }

}
