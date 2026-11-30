/**
 * A profile address is either a username or `user-<id>` for people who have not
 * picked a username yet. Usernames can't contain "-", so the two never collide.
 */
export function profileWhere(handle: string): { id: number } | { username: string } {
  const value = handle.trim().toLowerCase();
  const match = /^user-(\d{1,10})$/.exec(value);
  return match ? { id: Number(match[1]) } : { username: value };
}

/** The address to link to for a user. */
export function profileHandle(user: { id: number; username: string | null }): string {
  return user.username ?? `user-${user.id}`;
}
