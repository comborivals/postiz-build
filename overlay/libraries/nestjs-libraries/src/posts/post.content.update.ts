// Combo Rival addition (comborivals/postiz-build): the content side of
// PostsService.updatePostContent, kept free of Nest and Prisma so it can be
// unit tested. Only the main post's text changes; comments, media, delays,
// settings and the publish date stay as they are.

export class PostContentError extends Error {}

// The largest content the tool accepts, well above every provider's own
// limit (the service's validation applies the provider limit after this).
export const MAX_CONTENT_LENGTH = 100_000;

// checkContent returns content as given, or throws PostContentError when it
// is not a non-empty string within MAX_CONTENT_LENGTH.
export function checkContent(content: unknown): string {
  if (typeof content !== 'string') {
    throw new PostContentError('content must be a string');
  }
  if (content.trim() === '') {
    throw new PostContentError('content must not be empty');
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    throw new PostContentError(
      `content must be at most ${MAX_CONTENT_LENGTH} characters`
    );
  }
  return content;
}

// withRootContent is value with the main post's (rootId) content replaced by
// content; undefined leaves every entry as it is. Entries are copied, never
// mutated.
export function withRootContent<T extends { id: string; content: string }>(
  value: T[],
  rootId: string,
  content?: string
): T[] {
  return value.map((p) =>
    p.id === rootId && content !== undefined ? { ...p, content } : { ...p }
  );
}
