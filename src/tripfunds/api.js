// The Trip Funds functions of the cloud database (supabase/migrations/20261129100000 to 20261129130000, and 20261130100000 for the batch request and the member ledger), called through a Supabase client.
// Every call throws an Error carrying the database's own message ("trip not found", "the fund holds 501 and cannot pay 502", ...).
// Nothing here is cached or kept on the device: the database is the only record.

export function createTripFundsApi(client) {
  const rpc = async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  };
  return {
    /** { fund: null | { state, currency, revision, is_owner, is_manager, cash_minor, contributed_minor, spent_minor, pending_requests, manager_participant, members: [...] }, is_owner } */
    summary: (trip) => rpc('get_trip_fund_summary', { p_trip: trip }),
    /** { revision, has_more, transactions: [...], requests: [...] }; pass the last entry's created_at and id for the next page. */
    activity: (trip, limit = 30, before = null) => rpc('list_trip_fund_activity', { p_trip: trip, p_limit: limit, p_before_at: before?.created_at ?? null, p_before_id: before?.id ?? null }),
    /** The requests one page at a time, newest first: { revision, has_more, total, requests }; pass the last entry for the next page; `pendingOnly` keeps open requests (20261201110000). */
    requests: (trip, limit = 30, before = null, pendingOnly = false) => rpc('list_trip_fund_requests', { p_trip: trip, p_limit: limit, p_before_at: before?.created_at ?? null, p_before_id: before?.id ?? null, p_pending_only: !!pendingOnly }),
    reconciliation: (trip) => rpc('get_trip_fund_reconciliation', { p_trip: trip }),
    enable: (trip, currency, memberId) => rpc('enable_trip_fund', { p_trip: trip, p_currency: currency, p_manager: memberId }),
    setManager: (trip, memberId) => rpc('set_trip_fund_manager', { p_trip: trip, p_manager: memberId }),
    close: (trip, confirmSettled) => rpc('close_trip_fund', { p_trip: trip, p_confirm_settled: !!confirmSettled }),
    request: (trip, targetParticipant, amountMinor, note, key) => rpc('create_fund_request', { p_trip: trip, p_target: targetParticipant ?? null, p_amount_minor: amountMinor, p_note: note || null, p_key: key }),
    /** The manager asks every joined member for the same amount EACH (one atomic call; `key` makes a retry return the same requests). Result: { created, replayed, skipped: [{ participant_id, name, reason }], amount_minor, requests }. */
    requestBatch: (trip, amountMinor, note, includeManager, key) => rpc('create_fund_requests_batch', { p_trip: trip, p_amount_minor: amountMinor, p_note: note || null, p_include_manager: !!includeManager, p_key: key }),
    /** One member's ledger, newest first: { member: { balance_minor, contributed_minor, allocated_minor, ... }, entries, has_more, entry_count }; pass the last entry for the next page. */
    memberLedger: (trip, participant, limit = 30, before = null) => rpc('get_trip_fund_member_ledger', { p_trip: trip, p_participant: participant, p_limit: limit, p_before_at: before?.created_at ?? null, p_before_id: before?.id ?? null }),
    acknowledge: (requestId) => rpc('acknowledge_fund_request', { p_request: requestId }),
    resolve: (requestId, action, key) => rpc('resolve_fund_request', { p_request: requestId, p_action: action, p_key: key }),
    expense: (trip, amountMinor, description, date, mode, allocations, key) => rpc('record_trip_fund_expense', { p_trip: trip, p_amount_minor: amountMinor, p_description: description, p_date: date || null, p_mode: mode, p_allocations: allocations, p_key: key }),
    reverse: (transactionId, reason, key) => rpc('reverse_trip_fund_transaction', { p_transaction: transactionId, p_reason: reason, p_key: key }),
    /** The trip's party members: [{ member_id, display_name, role, status, is_me, since }] (the existing shared-trip function; member_id is what enable and setManager take). */
    members: (trip) => rpc('list_trip_members', { p_trip: trip }),
  };
}
