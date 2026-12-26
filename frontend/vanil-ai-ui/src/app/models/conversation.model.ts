
import { ChatMessage } from './chat-message.model';

export interface ChatConversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt: number;
}
