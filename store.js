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

  async listStrategies() { need(); return must(await sb.from('strategies').select('*').order('updated_at', { ascending: false })); },
  async saveStrategy(id, name, spec) {
    need();
    const q = id ? sb.from('strategies').update({ name, spec }).eq('id', id) : sb.from('strategies').insert({ name, spec });
    return must(await q.select('*').single());
  },
  async deleteStrategy(id) { need(); must(await sb.from('strategies').delete().eq('id', id)); },

  async listDatasets() { need(); return must(await sb.from('datasets').select('*').order('created_at', { ascending: false })); },
  async uploadDataset(file, meta) {
    need();
    const path = user.id + '/' + (root.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)) + '.csv';
    must(await sb.storage.from('datasets').upload(path, file, { contentType: 'text/csv', upsert: false }));
    try {
      let r = await sb.from('datasets').insert(Object.assign({}, meta, { storage_path: path })).select('*').single();
      if (r.error && 'source' in meta && /source/.test(r.error.message || '')) {   // database not updated yet: save without it
        const m = Object.assign({}, meta); delete m.source;
        r = await sb.from('datasets').insert(Object.assign(m, { storage_path: path })).select('*').single();
      }
      return must(r);
    } catch (err) {
      await sb.storage.from('datasets').remove([path]);      // don't leave an orphaned file behind
      throw err;
    }
  },
  // { used, quota } in bytes, from the database. Null if it has not been updated with the latest setup.sql.
  async storageUsage() { need(); const r = await sb.rpc('my_storage'); if (r.error) return null; return r.data; },
  async renameDataset(id, name) { need(); must(await sb.from('datasets').update({ name }).eq('id', id)); },
  async downloadDataset(row) { need(); const blob = must(await sb.storage.from('datasets').download(row.storage_path)); return await blob.text(); },
  async deleteDataset(row) {
    need();
    must(await sb.storage.from('datasets').remove([row.storage_path]));
    must(await sb.from('datasets').delete().eq('id', row.id));
  },

  // Folders for the home page. section is 'strategies' or 'datasets'; parent_id nests them.
  async listFolders() { need(); return must(await sb.from('folders').select('id,section,name,parent_id').order('name')); },
  async createFolder(section, name, parent_id) { need(); return must(await sb.from('folders').insert({ section, name, parent_id: parent_id || null }).select('id,section,name,parent_id').single()); },
  async updateFolder(id, patch) { need(); return must(await sb.from('folders').update(patch).eq('id', id).select('id,section,name,parent_id').single()); },
  async deleteFolder(id, section, parent_id) {
    need();
    // Whatever was inside moves up one level, then the folder goes.
    const up = parent_id || null;
    must(await sb.from('folders').update({ parent_id: up }).eq('parent_id', id));
    must(await sb.from(section).update({ folder_id: up }).eq('folder_id', id));
    must(await sb.from('folders').delete().eq('id', id));
  },
  async moveItem(section, id, folder_id) {
    need();
    if (section !== 'strategies' && section !== 'datasets') throw new Error('Unknown section.');
    must(await sb.from(section).update({ folder_id: folder_id || null }).eq('id', id));
  },
  // Small per-account preferences kept with the user (e.g. whether the built-in sample is hidden).
  async setPrefs(data) { if (sb && user) { try { await sb.auth.updateUser({ data }); } catch (e) {} } },
  async markTourSeen() { if (sb && user) { try { await sb.auth.updateUser({ data: { tour_done: true } }); } catch (e) {} } },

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
