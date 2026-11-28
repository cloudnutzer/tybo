/** Schmale Verträge zwischen den Gesprächsrouten; keine eigene Fachlogik. */
import type { ApiMessage, ChatHub } from "./chat";
import type { RouteRequest } from "./route-http";

export type MessageTarget = Pick<ChatHub, "available" | "send" | "sendCommand">;
export type ConversationHub = MessageTarget & Pick<ChatHub,
  "status" | "stop" | "subscribe" | "exclusive" | "closeConversation">;

export interface ConversationRequest extends RouteRequest {
  id: string;
  action?: string;
}

export type DecorateMessages = (conversationId: string, messages: ApiMessage[]) => Promise<ApiMessage[]>;
