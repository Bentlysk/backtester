(function (root) {
'use strict';
// Thin layer over Supabase: accounts, strategies, uploaded CSVs and saved results.
// Every call runs as the signed-in user; the database rules limit it to their own rows.

let sb = null, user = null;
const cfg = () => root.BT_CONFIG || {};
const available = () => !!(root.supabase && root.supabase.createClient && cfg().url && cfg().key);
const must = r => { if (r && r.error) throw new Error(r.error.message || String(r.error)); return r ? r.data : null; };
const here = () => location.origin + location.pathname;
const need = () => { if (!sb) throw new Error('Accounts are not available here.'); if (!user) throw new Error('Sign in first.'); };

async function init(onChange) {
  if (!available()) return null;
  sb = root.supabase.createClient(cfg().url, cfg().key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  sb.auth.onAuthStateChange((event, session) => { user = session ? session.user : null; setTimeout(() => onChange(event, user), 0); });
  const { data } = await sb.auth.getSession();
  user = data && data.session ? data.session.user : null;
  return user;
}

const Store = {
  available, init,
  user: () => user,

  async signUp(email, password) {
    const d = must(await sb.auth.signUp({ email, password, options: { emailRedirectTo: here() } }));
    return { needsConfirm: !d.session };
  },
  async signIn(email, password) { must(await sb.auth.signInWithPassword({ email, password })); },
  async signOut() { must(await sb.auth.signOut()); },
  async resetPassword(email) { must(await sb.auth.resetPasswordForEmail(email, { redirectTo: here() })); },
  async updatePassword(password) { must(await sb.auth.updateUser({ password })); },

  async listStrategies() { need(); return must(await sb.from('strategies').select('id,name,spec,updated_at').order('updated_at', { ascending: false })); },
  async saveStrategy(id, name, spec) {
    need();
    const q = id ? sb.from('strategies').update({ name, spec }).eq('id', id) : sb.from('strategies').insert({ name, spec });
    return must(await q.select('id,name,spec,updated_at').single());
  },
  async deleteStrategy(id) { need(); must(await sb.from('strategies').delete().eq('id', id)); },

  async listDatasets() { need(); return must(await sb.from('datasets').select('*').order('created_at', { ascending: false })); },
  async uploadDataset(file, meta) {
    need();
    const path = user.id + '/' + (root.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)) + '.csv';
    must(await sb.storage.from('datasets').upload(path, file, { contentType: 'text/csv', upsert: false }));
    try {
      return must(await sb.from('datasets').insert(Object.assign({}, meta, { storage_path: path })).select('*').single());
    } catch (err) {
      await sb.storage.from('datasets').remove([path]);      // don't leave an orphaned file behind
      throw err;
    }
  },
  async downloadDataset(row) { need(); const blob = must(await sb.storage.from('datasets').download(row.storage_path)); return await blob.text(); },
  async deleteDataset(row) {
    need();
    must(await sb.storage.from('datasets').remove([row.storage_path]));
    must(await sb.from('datasets').delete().eq('id', row.id));
  },

  async deleteAccount(password) {
    need();
    // confirm it is really them, then remove every stored file before the account itself
    must(await sb.auth.signInWithPassword({ email: user.email, password }));
    const folder = user.id;
    const listed = must(await sb.storage.from('datasets').list(folder, { limit: 1000 })) || [];
    const paths = listed.map(f => folder + '/' + f.name);
    if (paths.length) must(await sb.storage.from('datasets').remove(paths));
    must(await sb.rpc('delete_my_account'));
    await sb.auth.signOut({ scope: 'local' });
  },

  async listRuns() { need(); return must(await sb.from('runs').select('*').order('created_at', { ascending: false }).limit(200)); },
  async saveRun(run) { need(); return must(await sb.from('runs').insert(run).select('*').single()); },
  async deleteRun(id) { need(); must(await sb.from('runs').delete().eq('id', id)); }
};

root.Store = Store;
})(typeof self !== 'undefined' ? self : this);
