// Owns forge error classification and the push failure types; leaves running forge calls to other files.
// What a failed command says for itself: its stderr, never its message, which repeats the arguments (a title like "bad credentials").
export const errorText = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown })?.stderr;
  return typeof stderr === "string"
    ? stderr
    : String((error as Error)?.message ?? error);
};
// What a failed forge call means for the run: a rate limit sleeps, an expired login ends it, anything else (5xx, timeout, unknown) backs off.
export const classifyForgeError = (
  error: unknown,
): "rate-limit" | "auth" | "transient" => {
  const text = errorText(error);
  if (/rate limit|HTTP 429|too many requests|abuse detection/i.test(text))
    return "rate-limit";
  if (
    /gh auth login|glab auth login|not logged in|HTTP 401|401 unauthorized|bad credentials|authentication (required|failed)|token.*(expired|invalid)/i.test(
      text,
    )
  )
    return "auth";
  return "transient";
};
// A push that failed without the forge rejecting it (network, timeout): try again later.
export class PushFailed extends Error {
  // `enable`: the push and request went through, only turning on auto-merge failed.
  enable: boolean;
  constructor(cause: unknown, enable = false) {
    super((cause as Error).message, { cause });
    this.enable = enable;
  }
}
// A forge read (the base branch) failed inside the landing lock: backed off outside it, never counted as a push failure.
export class BaseFailed extends PushFailed {}
// What a forge says when it turns a push or merge down.
export const isRejection = (message: string) =>
  /! \[(remote )?rejected\]|remote rejected|protected branch|\b403\b|\bHTTP 406\b|cannot be merged|permission denied|permission to .* denied|not allowed to push/i.test(
    message,
  );
