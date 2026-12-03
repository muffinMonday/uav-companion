// Route identity (the rules live in supabase/functions/_shared/route-rules.js so the edge function applies exactly the same ones).
// A key starts with its profile ('driving-car|v1|...' or 'foot-walking|v1|...'): profileOfKey() tells which, so a cached route is never read as the other mode.
export { PROFILE, PROFILE_WALK, PROFILES, ROUTE_SCHEMA, routeKey, profileOfKey, validCoord, matchesLeg } from '../../supabase/functions/_shared/route-rules.js';
