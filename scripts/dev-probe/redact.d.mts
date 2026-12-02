export function collectSecretsFromWiz(
  wizRaw: unknown,
  resolvedWiz?: unknown,
): string[];
export function redactString(text: string, extraSecrets?: string[]): string;
export function redactUrl(rawUrl: string, extraSecrets?: string[]): string;
export function redactHeaders<T>(headers: T, extraSecrets?: string[]): T;
export function redactObject<T>(value: T, extraSecrets?: string[]): T;
