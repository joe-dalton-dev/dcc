// Admin delete (spec F3-AC16): deletes one party with no public HTTP route. scripts/admin-delete-party.sh sets the
// secret ADMIN_DELETE_PARTY to the party id; the next cron run (wrangler config `triggers.crons`, every minute)
// asks that party's object to delete itself, exactly as a GM DELETE does (every socket closed 4004, all storage
// deleted). The script then deletes the secret. The action name it uses is never produced by an HTTP route.
const PARTY_ID = /^[0-9a-f]{64}$/;

export async function adminDelete(env) {
  const partyId = env.ADMIN_DELETE_PARTY;
  if (!env.PARTY || !PARTY_ID.test(partyId || '')) return;
  let id;
  try {
    id = env.PARTY.idFromString(partyId);
  } catch {
    console.log('admin delete: not a party id of this namespace');
    return;
  }
  const res = await env.PARTY.get(id).fetch('https://party/admin-delete', { method: 'POST' });
  if (res.status === 204) console.log('admin delete: party deleted');
  else console.log('admin delete: no such party');
}
