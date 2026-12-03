// Pure rules for Party management: role labels, authorized contextual actions, 5-member pagination, and horizontal swipe detection.
// Authorization here is strictly for UI presentation; all permissions are enforced server-side by Supabase RPCs.

export const PARTY_PAGE_SIZE = 5;

/** Display label for a joined member's role, or null for pending invitations (which display "Invited"). */
export function memberRoleLabel(member) {
  if (!member || member.status !== 'joined') return null;
  if (member.role === 'owner') return 'Owner';
  if (member.role === 'assistant') return 'Assistant';
  return 'Member';
}

/** Whether a member with `role` may invite friends to the shared trip. */
export function canInviteMembers(role) {
  return role === 'owner' || role === 'assistant';
}

/**
 * Authorized contextual management actions for `target` when viewed by `viewerRole`.
 * Returns an empty array when the viewer has no management actions for `target`.
 */
export function memberActionsFor(viewerRole, target) {
  if (!target || target.is_me || target.role === 'owner') return [];
  if (viewerRole === 'owner') {
    if (target.status === 'invited') {
      return [{ id: 'cancel_invite', label: 'Cancel Invite', danger: true }];
    }
    return [
      target.role === 'assistant'
        ? { id: 'revoke_assistant', label: 'Remove Assistant' }
        : { id: 'assign_assistant', label: 'Assign Assistant' },
      { id: 'transfer_ownership', label: 'Transfer Ownership' },
      { id: 'remove_member', label: 'Remove Member', danger: true },
    ];
  }
  if (viewerRole === 'assistant' && target.role === 'editor') {
    return [
      target.status === 'invited'
        ? { id: 'cancel_invite', label: 'Cancel Invite', danger: true }
        : { id: 'remove_member', label: 'Remove Member', danger: true },
    ];
  }
  return [];
}

/**
 * Slices `list` into pages of at most `pageSize` members (default 5), automatically clamping
 * `requestedPage` when members join, leave, or are removed.
 */
export function paginateMembers(list, requestedPage = 0, pageSize = PARTY_PAGE_SIZE) {
  const arr = Array.isArray(list) ? list : [];
  const size = Math.max(1, Number(pageSize) || PARTY_PAGE_SIZE);
  const total = arr.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const raw = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 0;
  const page = Math.max(0, Math.min(raw, totalPages - 1));
  const start = page * size;
  return {
    items: arr.slice(start, start + size),
    page,
    totalPages,
    total,
    hasPrev: page > 0,
    hasNext: page < totalPages - 1,
  };
}

/**
 * Classifies a touch pointer delta into a page step:
 *  +1 = swipe left (next page), -1 = swipe right (previous page), 0 = ignore (tap or vertical scroll).
 */
export function swipeDirection(dx, dy) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return 0;
  if (Math.abs(dx) < 48 || Math.abs(dy) >= 40) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.4) return 0;
  return dx < 0 ? 1 : -1;
}
