import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface ChatRequest {
  message: string;
}

export interface ChatResponse {
  model: string;
  response: string;
}

@Injectable({
  providedIn: 'root'
})
export class ChatService {

  private readonly http = inject(HttpClient);

  // Uses same-origin /api/v1/chat in production (Cloudflare Worker)
  // and in local development via proxy.conf.js (localhost:8080).
  private readonly apiUrl = '/api/v1/chat';

  sendMessage(message: string): Observable<ChatResponse> {
    const request: ChatRequest = { message };

    return this.http.post<ChatResponse>(
      this.apiUrl,
      request
    );
  }
}
