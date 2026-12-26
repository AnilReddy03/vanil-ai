
import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { ChatService } from './services/chat.service';
import { ChatMessage } from './models/chat-message.model';
import { ChatConversation } from './models/conversation.model';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule
  ],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss'
})
export class AppComponent {

  messages: ChatMessage[] = [];

  conversations: ChatConversation[] = [];

  activeConversationId: string | null = null;

  draftMessage = '';

  isLoading = false;

  errorMessage = '';

  private lastFailedMessage = '';

  private chatSubscription?: Subscription;

  private readonly STORAGE_KEY = 'vanil-ai-conversations';

  constructor(
    private readonly chatService: ChatService
  ) {
    this.loadConversations();
  }

  // Load saved conversations from browser storage
  private loadConversations(): void {

    try {

      const saved = localStorage.getItem(this.STORAGE_KEY);

      if (saved) {
        this.conversations = JSON.parse(saved) as ChatConversation[];
      }

    } catch (error) {

      console.error('Unable to load conversations:', error);

      this.conversations = [];

    }

  }

  // Save conversations to browser storage
  private saveConversations(): void {

    try {

      localStorage.setItem(
        this.STORAGE_KEY,
        JSON.stringify(this.conversations)
      );

    } catch (error) {

      console.error('Unable to save conversations:', error);

      this.errorMessage = 'Unable to save chat history in this browser.';

    }

  }

  // Create a new conversation
  private createConversation(): void {

    const conversation: ChatConversation = {
      id: crypto.randomUUID(),
      title: 'New conversation',
      messages: [],
      updatedAt: Date.now()
    };

    this.conversations.unshift(conversation);

    this.activeConversationId = conversation.id;

    this.messages = conversation.messages;

    this.saveConversations();

  }

  // Update active conversation
  private updateConversation(): void {

    if (!this.activeConversationId) {
      return;
    }

    const conversation = this.conversations.find(
      item => item.id === this.activeConversationId
    );

    if (!conversation) {
      return;
    }

    conversation.messages = [...this.messages];

    const firstUserMessage = this.messages.find(
      message => message.role === 'user'
    );

    if (firstUserMessage) {

      const title = firstUserMessage.content.trim();

      conversation.title =
        title.length > 35
          ? title.substring(0, 35) + '...'
          : title;

    }

    conversation.updatedAt = Date.now();

    this.conversations.sort(
      (a, b) => b.updatedAt - a.updatedAt
    );

    this.saveConversations();

  }

  // Send message to VANIL AI
  sendMessage(
    prompt?: string,
    addUserMessage = true
  ): void {

    const message = (prompt ?? this.draftMessage).trim();

    if (!message || this.isLoading) {
      return;
    }

    if (!this.activeConversationId) {
      this.createConversation();
    }

    if (addUserMessage) {

      this.messages.push({
        role: 'user',
        content: message
      });

    }

    this.draftMessage = '';

    this.errorMessage = '';

    this.lastFailedMessage = message;

    this.isLoading = true;

    this.updateConversation();

    this.chatSubscription = this.chatService
      .sendMessage(message)
      .subscribe({

        next: (response) => {

          this.messages.push({
            role: 'assistant',
            content: response.response
          });

          this.lastFailedMessage = '';

          this.isLoading = false;

          this.errorMessage = '';

          this.updateConversation();

        },

        error: (error) => {

          console.error('VANIL AI chat error:', error);

          this.errorMessage =
            'Unable to connect to VANIL AI. Please check that Spring Boot and Ollama are running.';

          this.isLoading = false;

          this.updateConversation();

        }

      });

  }

  // Retry last failed message
  retryLastMessage(): void {

    if (!this.lastFailedMessage || this.isLoading) {
      return;
    }

    this.sendMessage(
      this.lastFailedMessage,
      false
    );

  }

  // Use suggestion cards
  useSuggestion(prompt: string): void {

    if (this.isLoading) {
      return;
    }

    this.draftMessage = prompt;

  }

  // Start new conversation
  newChat(): void {

    this.chatSubscription?.unsubscribe();

    this.messages = [];

    this.draftMessage = '';

    this.errorMessage = '';

    this.lastFailedMessage = '';

    this.isLoading = false;

    this.activeConversationId = null;

  }

  // Open saved conversation
  openConversation(conversation: ChatConversation): void {

    if (this.isLoading) {
      return;
    }

    this.activeConversationId = conversation.id;

    this.messages = [...conversation.messages];

    this.draftMessage = '';

    this.errorMessage = '';

    this.lastFailedMessage = '';

  }

  // Delete conversation
  deleteConversation(id: string): void {

    if (this.isLoading && this.activeConversationId === id) {
      return;
    }

    this.conversations = this.conversations.filter(
      conversation => conversation.id !== id
    );

    if (this.activeConversationId === id) {

      this.messages = [];

      this.activeConversationId = null;

      this.draftMessage = '';

      this.errorMessage = '';

      this.lastFailedMessage = '';

    }

    this.saveConversations();

  }

  // Handle Enter and Shift + Enter
  onEnter(event: Event): void {

    const keyboardEvent = event as KeyboardEvent;

    if (!keyboardEvent.shiftKey && !keyboardEvent.isComposing) {

      keyboardEvent.preventDefault();

      this.sendMessage();

    }

  }

}
