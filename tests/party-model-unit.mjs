// Unit tests for src/party-model.js: role labels, contextual action permissions, 5-member pagination, and swipe detection.
import { PARTY_PAGE_SIZE, memberRoleLabel, canInviteMembers, memberActionsFor, paginateMembers, swipeDirection } from '../src/party-model.js';
const ok = (c, m) => console.log((c ? 'PASS' : 'FAIL') + '  ' + m);

// Role labels
ok(PARTY_PAGE_SIZE === 5, 'page size is 5');
ok(memberRoleLabel({ role: 'owner', status: 'joined' }) === 'Owner', 'owner role label');
ok(memberRoleLabel({ role: 'assistant', status: 'joined' }) === 'Assistant', 'assistant role label');
ok(memberRoleLabel({ role: 'editor', status: 'joined' }) === 'Member', 'ordinary member role label');
ok(memberRoleLabel({ role: 'editor', status: 'invited' }) === null, 'invited member has no role label');

// Invite authorization helper
ok(canInviteMembers('owner') && canInviteMembers('assistant') && !canInviteMembers('editor') && !canInviteMembers(null), 'owner and assistant can invite; ordinary member cannot');

// Contextual menu authorization matrix
const mkM = (role, status = 'joined', is_me = false) => ({ member_id: 'm-' + role, display_name: role, role, status, is_me });
const ids = (arr) => arr.map((a) => a.id).join(',');

ok(ids(memberActionsFor('owner', mkM('editor'))) === 'assign_assistant,transfer_ownership,remove_member', 'owner viewing ordinary joined member gets Assign Assistant, Transfer Ownership, Remove Member');
ok(ids(memberActionsFor('owner', mkM('assistant'))) === 'revoke_assistant,transfer_ownership,remove_member', 'owner viewing assistant gets Remove Assistant, Transfer Ownership, Remove Member');
ok(ids(memberActionsFor('owner', mkM('editor', 'invited'))) === 'cancel_invite', 'owner viewing invited member gets Cancel Invite');
ok(ids(memberActionsFor('owner', mkM('owner', 'joined', true))) === '', 'owner gets no management menu on self');

ok(ids(memberActionsFor('assistant', mkM('editor'))) === 'remove_member', 'assistant viewing ordinary joined member gets Remove Member only');
ok(ids(memberActionsFor('assistant', mkM('editor', 'invited'))) === 'cancel_invite', 'assistant viewing invited ordinary member gets Cancel Invite');
ok(ids(memberActionsFor('assistant', mkM('owner'))) === '', 'assistant gets no menu on owner');
ok(ids(memberActionsFor('assistant', mkM('assistant'))) === '', 'assistant gets no menu on another assistant');
ok(ids(memberActionsFor('assistant', mkM('assistant', 'joined', true))) === '', 'assistant gets no menu on self');

ok(ids(memberActionsFor('editor', mkM('editor'))) === '' && ids(memberActionsFor('editor', mkM('assistant'))) === '' && ids(memberActionsFor('editor', mkM('owner'))) === '', 'ordinary member gets no management menus');

// 5-member pagination
const makeList = (n) => Array.from({ length: n }, (_, i) => ({ member_id: 'm' + i }));
const pEmpty = paginateMembers([], 0);
ok(pEmpty.items.length === 0 && pEmpty.page === 0 && pEmpty.totalPages === 1 && !pEmpty.hasPrev && !pEmpty.hasNext, 'empty list has 1 page and no navigation');

const pFive = paginateMembers(makeList(5), 0);
ok(pFive.items.length === 5 && pFive.totalPages === 1 && !pFive.hasNext, 'exactly 5 members fits on 1 page');

const pSeven0 = paginateMembers(makeList(7), 0);
const pSeven1 = paginateMembers(makeList(7), 1);
ok(pSeven0.items.length === 5 && pSeven0.totalPages === 2 && !pSeven0.hasPrev && pSeven0.hasNext, '7 members page 0 has 5 items and Next');
ok(pSeven1.items.length === 2 && pSeven1.page === 1 && pSeven1.hasPrev && !pSeven1.hasNext, '7 members page 1 handles partial final page of 2');

const pClamped = paginateMembers(makeList(5), 2);
ok(pClamped.page === 0 && pClamped.items.length === 5 && pClamped.totalPages === 1, 'shrinking member list auto-clamps page index');

const pNeg = paginateMembers(makeList(12), -3);
ok(pNeg.page === 0 && pNeg.totalPages === 3, 'negative page index clamps to 0');

// Touch swipe detection
ok(swipeDirection(-60, 5) === 1, 'left swipe turns to next page');
ok(swipeDirection(60, -10) === -1, 'right swipe turns to previous page');
ok(swipeDirection(20, 5) === 0, 'short tap/drag ignored');
ok(swipeDirection(-60, 45) === 0, 'vertical scroll gesture ignored');
ok(swipeDirection(-50, 38) === 0, 'diagonal scroll gesture ignored');
