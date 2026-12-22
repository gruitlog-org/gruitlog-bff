export abstract class SessionStore {
  abstract get(sessionId: string): Promise<unknown | null>;
  abstract set(sessionId: string, data: unknown, ttlSeconds?: number): Promise<void>;
  abstract delete(sessionId: string): Promise<void>;
  abstract create(data: unknown, ttlSeconds?: number): Promise<string>;
}
